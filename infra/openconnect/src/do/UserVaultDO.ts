import type {
  OpenConnectOAuthProvider,
  OpenConnectPasskeySummary,
  OpenConnectUserProfile,
} from "@t3tools/contracts/openconnect";
import type {
  RelayAgentActivityAggregateRow,
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
  RelayHostRequest,
  RelayHostRequestReported,
  RelayHostRequestStatus,
  RelayPushDismissalRecord,
  RelaySealedPushEnvelope,
} from "@t3tools/contracts/relay";

import { getEnvEdgeStub, indexDbPrimary, type OpenConnectEnv } from "../types.ts";

export interface VaultSqlStorage {
  exec(
    query: string,
    ...bindings: unknown[]
  ): {
    toArray(): ReadonlyArray<Record<string, unknown>>;
  };
}

export interface VaultStateLike {
  readonly storage: {
    readonly sql: VaultSqlStorage;
    getAlarm(): Promise<number | null>;
    setAlarm(scheduledTime: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
}

export interface StoredPasskeyRow {
  readonly credentialId: string;
  readonly publicKeyJson: string;
  readonly counter: number;
  readonly backupEligible?: boolean | null;
  readonly transportsJson: string;
  readonly aaguid: string | null;
  readonly label: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface VaultEnvironmentLinkRow {
  readonly environmentId: string;
  readonly label: string;
  readonly environmentPublicKey: string;
  readonly endpointKey: string;
  readonly endpointHttpBaseUrl: string;
  readonly endpointWsBaseUrl: string;
  readonly endpointProviderKind: "manual" | "cloudflare_tunnel" | "t3_relay";
  readonly e2eeSupported: boolean;
  readonly notificationsEnabled: boolean;
  readonly liveActivitiesEnabled: boolean;
  readonly managedTunnelsEnabled: boolean;
  readonly holdWebhooksWhileOffline: boolean;
  readonly lanHints: ReadonlyArray<string>;
  readonly linkedAt: string;
  readonly updatedAt: string;
}

const VAULT_SCHEMA_VERSION = 4;
const DPOP_PRUNE_ALARM_DELAY_MS = 10 * 60 * 1_000;
const DELETION_RETRY_DELAY_MS = 60 * 1_000;
const DISMISSAL_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_CACHED_DPOP_JTIS = 2_048;

const PHASE_PRIORITY: Readonly<Record<string, number>> = {
  waiting_for_approval: 0,
  waiting_for_input: 1,
  failed: 2,
  starting: 3,
  running: 4,
  completed: 5,
  stale: 6,
};

const PHASE_STATUS_LABELS: Readonly<Record<string, string>> = {
  waiting_for_approval: "Approval needed",
  waiting_for_input: "Input needed",
  failed: "Failed",
  starting: "Starting",
  running: "Working",
  completed: "Completed",
  stale: "Stale",
};

interface VaultPushDeviceRow {
  readonly deviceId: string;
  readonly platform: "ios" | "android";
  readonly bundleId: string | null;
  readonly apsEnvironment: "sandbox" | "production" | null;
  readonly pushToken: string | null;
  readonly liveActivityTokens: ReadonlyArray<string>;
  readonly notificationsEnabled: boolean;
  readonly notifyOnApproval: boolean;
  readonly notifyOnInput: boolean;
  readonly notifyOnCompletion: boolean;
  readonly notifyOnFailure: boolean;
  readonly liveActivitiesEnabled: boolean;
}

const MAX_PENDING_HOST_REQUESTS = 20;
const TERMINAL_HOST_REQUEST_STATUSES = new Set<RelayHostRequestStatus>([
  "linked",
  "rejected",
  "cancelled",
  "expired",
]);

/**
 * Per-user SQLite Durable Object (`UserVaultDO`).
 * Owns all mutable user state: links, passkeys, OIDC identities, rotating refresh token families,
 * persisted DPoP replay markers (surviving DO eviction), mobile devices, and deletion outbox.
 */
export class UserVaultStore {
  private readonly sql: VaultSqlStorage;
  private readonly state: VaultStateLike;
  private readonly env: OpenConnectEnv;
  private cachedAnyDeleted: boolean | null = null;
  private cachedAlarmAtMs: number | null | undefined = undefined;
  private cachedActiveLinks: ReadonlyArray<VaultEnvironmentLinkRow> | null = null;
  private cachedProfile: {
    readonly userId: string;
    readonly profile: OpenConnectUserProfile | null;
  } | null = null;
  private readonly seenDpopJtis = new Map<string, number>();
  private linkOperations = Promise.resolve();

  constructor(state: VaultStateLike, env: OpenConnectEnv) {
    this.state = state;
    this.sql = state.storage.sql;
    this.env = env;
    this.migrate();
  }

  private migrate(): void {
    let currentVersion = 0;
    try {
      const row = this.sql.exec(`SELECT version FROM schema_meta WHERE id = 1`).toArray()[0];
      currentVersion = Number(row?.version ?? 0);
    } catch {
      currentVersion = 0;
    }
    if (currentVersion >= VAULT_SCHEMA_VERSION) {
      return;
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_profile (
        user_id TEXT PRIMARY KEY,
        email TEXT,
        display_name TEXT,
        avatar_url TEXT,
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS passkey_credentials (
        credential_id TEXT PRIMARY KEY,
        public_key_json TEXT NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        backup_eligible INTEGER,
        transports_json TEXT NOT NULL DEFAULT '[]',
        aaguid TEXT,
        label TEXT NOT NULL DEFAULT 'Passkey',
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );

      CREATE TABLE IF NOT EXISTS oauth_identities (
        provider TEXT NOT NULL,
        subject TEXT NOT NULL,
        email TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (provider, subject)
      );

      CREATE TABLE IF NOT EXISTS recovery_codes (
        code_hash TEXT PRIMARY KEY,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS refresh_sessions (
        token_hash TEXT PRIMARY KEY,
        family_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        dpop_jkt TEXT,
        scope TEXT NOT NULL,
        revoked_at TEXT,
        replaced_by_hash TEXT,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_sessions(family_id);
      CREATE INDEX IF NOT EXISTS idx_refresh_client ON refresh_sessions(client_id);

      CREATE TABLE IF NOT EXISTS environment_links (
        environment_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        environment_public_key TEXT NOT NULL,
        endpoint_key TEXT NOT NULL,
        endpoint_http_base_url TEXT NOT NULL,
        endpoint_ws_base_url TEXT NOT NULL,
        endpoint_provider_kind TEXT NOT NULL,
        e2ee_supported INTEGER NOT NULL DEFAULT 1,
        notifications_enabled INTEGER NOT NULL DEFAULT 1,
        live_activities_enabled INTEGER NOT NULL DEFAULT 1,
        managed_tunnels_enabled INTEGER NOT NULL DEFAULT 0,
        hold_webhooks_while_offline INTEGER NOT NULL DEFAULT 0,
        lan_hints_json TEXT NOT NULL DEFAULT '[]',
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_env_links_active
        ON environment_links(created_at DESC)
        WHERE revoked_at IS NULL;

      CREATE TABLE IF NOT EXISTS mobile_devices (
        device_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        platform TEXT NOT NULL,
        ios_major_version INTEGER,
        android_api_level INTEGER,
        app_version TEXT,
        bundle_id TEXT,
        aps_environment TEXT,
        push_token TEXT,
        push_to_start_token TEXT,
        preferences_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS live_activity_tokens (
        device_id TEXT NOT NULL,
        activity_push_token TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (device_id, activity_push_token)
      );

      CREATE TABLE IF NOT EXISTS webauthn_challenges (
        challenge TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        expected_uv TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires
        ON webauthn_challenges(expires_at);

      CREATE TABLE IF NOT EXISTS dpop_replay_markers (
        thumbprint TEXT NOT NULL,
        jti TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (thumbprint, jti)
      );
      CREATE INDEX IF NOT EXISTS idx_dpop_replay_expires
        ON dpop_replay_markers(expires_at);

      CREATE TABLE IF NOT EXISTS link_revisions (
        environment_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deletion_outbox (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_deletion_outbox_pending
        ON deletion_outbox(created_at)
        WHERE completed_at IS NULL;

      CREATE TABLE IF NOT EXISTS agent_activities (
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        state_json TEXT NOT NULL,
        sealed_push_json TEXT,
        phase TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        notification_epoch INTEGER NOT NULL DEFAULT 1,
        notification_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (environment_id, thread_id)
      );

      CREATE TABLE IF NOT EXISTS push_dismissed_events (
        environment_id TEXT NOT NULL,
        notification_epoch INTEGER NOT NULL,
        notification_id TEXT NOT NULL,
        notification_seq INTEGER NOT NULL,
        dismissed_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        PRIMARY KEY (environment_id, notification_epoch, notification_id)
      );
      CREATE INDEX IF NOT EXISTS idx_push_dismissed_expires
        ON push_dismissed_events(expires_at_ms);

      CREATE TABLE IF NOT EXISTS host_requests (
        request_id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        environment_public_key TEXT NOT NULL,
        host_key_thumbprint TEXT NOT NULL,
        managed_tunnels_enabled INTEGER NOT NULL,
        reported_json TEXT NOT NULL,
        observed_json TEXT,
        status TEXT NOT NULL,
        challenge_jwt TEXT,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_host_requests_exp
        ON host_requests(expires_at);

      CREATE TABLE IF NOT EXISTS env_preferences (
        environment_id TEXT PRIMARY KEY,
        hold_webhooks_while_offline INTEGER NOT NULL DEFAULT 0,
        live_activities_enabled INTEGER NOT NULL DEFAULT 1,
        mint_key_readiness_json TEXT,
        updated_at TEXT NOT NULL
      );
    `);
    const passkeyColumns = this.sql.exec(`PRAGMA table_info(passkey_credentials)`).toArray();
    if (!passkeyColumns.some((col) => col.name === "backup_eligible")) {
      this.sql.exec(`ALTER TABLE passkey_credentials ADD COLUMN backup_eligible INTEGER`);
    }
    this.sql.exec(
      `INSERT INTO schema_meta (id, version) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET version = excluded.version`,
      VAULT_SCHEMA_VERSION,
    );
  }

  private async scheduleAlarmAt(atMs: number): Promise<void> {
    // Always called outside SQLite transactions (Cloudflare SQLite DO invariant).
    if (this.cachedAlarmAtMs === undefined) {
      this.cachedAlarmAtMs = await this.state.storage.getAlarm();
    }
    if (this.cachedAlarmAtMs === null || this.cachedAlarmAtMs > atMs) {
      await this.state.storage.setAlarm(atMs);
      this.cachedAlarmAtMs = atMs;
    }
  }

  ensureProfile(input: {
    readonly userId: string;
    readonly email: string | null;
    readonly displayName: string | null;
    readonly avatarUrl: string | null;
    readonly nowIso: string;
  }): OpenConnectUserProfile {
    const existing = this.sql
      .exec(`SELECT * FROM user_profile WHERE user_id = ?`, input.userId)
      .toArray()[0];
    if (existing) {
      if (existing.deleted_at) {
        throw new Error("account_deleted");
      }
      this.sql.exec(
        `UPDATE user_profile
         SET email = COALESCE(?, email),
             display_name = COALESCE(?, display_name),
             avatar_url = COALESCE(?, avatar_url),
             updated_at = ?
         WHERE user_id = ?`,
        input.email,
        input.displayName,
        input.avatarUrl,
        input.nowIso,
        input.userId,
      );
    } else {
      this.sql.exec(
        `INSERT INTO user_profile (user_id, email, display_name, avatar_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        input.userId,
        input.email,
        input.displayName,
        input.avatarUrl,
        input.nowIso,
        input.nowIso,
      );
    }
    this.cachedProfile = null;
    return this.getProfile(input.userId)!;
  }

  getProfile(userId: string): OpenConnectUserProfile | null {
    if (this.cachedProfile && this.cachedProfile.userId === userId) {
      return this.cachedProfile.profile;
    }
    const row = this.sql.exec(`SELECT * FROM user_profile WHERE user_id = ?`, userId).toArray()[0];
    if (!row || row.deleted_at) {
      this.cachedProfile = { userId, profile: null };
      return null;
    }
    const passkeys = this.sql.exec(`SELECT COUNT(*) AS cnt FROM passkey_credentials`).toArray()[0];
    const providers = this.sql
      .exec(`SELECT DISTINCT provider FROM oauth_identities`)
      .toArray()
      .map((r) => r.provider as OpenConnectOAuthProvider);
    const profile: OpenConnectUserProfile = {
      id: String(row.user_id),
      email: typeof row.email === "string" ? row.email : null,
      displayName: typeof row.display_name === "string" ? row.display_name : null,
      avatarUrl: typeof row.avatar_url === "string" ? row.avatar_url : null,
      createdAt: String(row.created_at),
      passkeyCount: Number(passkeys?.cnt ?? 0),
      linkedProviders: providers,
    };
    this.cachedProfile = { userId, profile };
    return profile;
  }

  isDeleted(userId: string): boolean {
    if (this.cachedAnyDeleted === false) return false;
    const row = this.sql
      .exec(`SELECT deleted_at FROM user_profile WHERE user_id = ?`, userId)
      .toArray()[0];
    return Boolean(row?.deleted_at);
  }

  private isAnyProfileDeleted(): boolean {
    if (this.cachedAnyDeleted !== null) {
      return this.cachedAnyDeleted;
    }
    const row = this.sql
      .exec(`SELECT 1 FROM user_profile WHERE deleted_at IS NOT NULL LIMIT 1`)
      .toArray()[0];
    this.cachedAnyDeleted = Boolean(row);
    return this.cachedAnyDeleted;
  }

  private assertNotDeleted(): void {
    if (this.isAnyProfileDeleted()) {
      throw new Error("account_deleted");
    }
  }

  saveChallenge(input: {
    readonly challenge: string;
    readonly kind: "signup" | "login" | "register";
    readonly expectedUv: "preferred" | "required";
    readonly expiresAtSeconds: number;
    readonly nowIso: string;
  }): void {
    this.assertNotDeleted();
    this.sql.exec(
      `INSERT OR REPLACE INTO webauthn_challenges (challenge, kind, expected_uv, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      input.challenge,
      input.kind,
      input.expectedUv,
      input.expiresAtSeconds,
      input.nowIso,
    );
  }

  consumeChallenge(
    challenge: string,
    expectedKind: "signup" | "login" | "register",
    nowSeconds: number,
  ): { readonly expectedUv: "preferred" | "required" } | null {
    const row = this.sql
      .exec(
        `SELECT kind, expected_uv, expires_at FROM webauthn_challenges WHERE challenge = ?`,
        challenge,
      )
      .toArray()[0];
    if (!row) return null;
    this.sql.exec(`DELETE FROM webauthn_challenges WHERE challenge = ?`, challenge);
    if (row.kind !== expectedKind || Number(row.expires_at) <= nowSeconds) {
      return null;
    }
    return {
      expectedUv: row.expected_uv === "required" ? "required" : "preferred",
    };
  }

  addPasskey(input: StoredPasskeyRow): void {
    this.assertNotDeleted();
    const backupEligibleDb =
      input.backupEligible === true ? 1 : input.backupEligible === false ? 0 : null;
    this.sql.exec(
      `INSERT INTO passkey_credentials
       (credential_id, public_key_json, counter, backup_eligible, transports_json, aaguid, label, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.credentialId,
      input.publicKeyJson,
      input.counter,
      backupEligibleDb,
      input.transportsJson,
      input.aaguid,
      input.label,
      input.createdAt,
      input.lastUsedAt,
    );
    this.cachedProfile = null;
  }

  getPasskey(credentialId: string): StoredPasskeyRow | null {
    const row = this.sql
      .exec(`SELECT * FROM passkey_credentials WHERE credential_id = ?`, credentialId)
      .toArray()[0];
    if (!row) return null;
    return {
      credentialId: String(row.credential_id),
      publicKeyJson: String(row.public_key_json),
      counter: Number(row.counter),
      backupEligible:
        row.backup_eligible === null || row.backup_eligible === undefined
          ? null
          : Number(row.backup_eligible) === 1,
      transportsJson: String(row.transports_json),
      aaguid: typeof row.aaguid === "string" ? row.aaguid : null,
      label: String(row.label),
      createdAt: String(row.created_at),
      lastUsedAt: typeof row.last_used_at === "string" ? row.last_used_at : null,
    };
  }

  updatePasskeyCounter(credentialId: string, counter: number, nowIso: string): boolean {
    this.assertNotDeleted();
    const existing = this.getPasskey(credentialId);
    if (!existing) return false;
    const allowNonMonotonic = existing.backupEligible === true;
    if (
      !allowNonMonotonic &&
      (counter > 0 || existing.counter > 0) &&
      counter <= existing.counter
    ) {
      return false;
    }
    const nextCounter = Math.max(counter, existing.counter);
    this.sql.exec(
      `UPDATE passkey_credentials SET counter = ?, last_used_at = ? WHERE credential_id = ?`,
      nextCounter,
      nowIso,
      credentialId,
    );
    return true;
  }

  listPasskeys(): ReadonlyArray<OpenConnectPasskeySummary> {
    return this.sql
      .exec(
        `SELECT credential_id, label, aaguid, created_at, last_used_at FROM passkey_credentials ORDER BY created_at ASC`,
      )
      .toArray()
      .map((row) => ({
        credentialId: String(row.credential_id),
        label: String(row.label),
        aaguid: typeof row.aaguid === "string" ? row.aaguid : null,
        createdAt: String(row.created_at),
        lastUsedAt: typeof row.last_used_at === "string" ? row.last_used_at : null,
      }));
  }

  listPasskeyDescriptors(): ReadonlyArray<{
    readonly credentialId: string;
    readonly transports: ReadonlyArray<string>;
  }> {
    return this.sql
      .exec(
        `SELECT credential_id, transports_json FROM passkey_credentials ORDER BY created_at ASC`,
      )
      .toArray()
      .map((row) => {
        let transports: ReadonlyArray<string> = [];
        try {
          const parsed = JSON.parse(String(row.transports_json ?? "[]"));
          if (Array.isArray(parsed)) {
            transports = parsed.filter((t): t is string => typeof t === "string" && t.length > 0);
          }
        } catch {
          transports = [];
        }
        return {
          credentialId: String(row.credential_id),
          transports,
        };
      });
  }

  deletePasskey(credentialId: string): boolean {
    const existing = this.getPasskey(credentialId);
    if (!existing) return false;
    this.sql.exec(`DELETE FROM passkey_credentials WHERE credential_id = ?`, credentialId);
    this.cachedProfile = null;
    return true;
  }

  linkOAuthIdentity(input: {
    readonly provider: OpenConnectOAuthProvider;
    readonly subject: string;
    readonly email: string | null;
    readonly nowIso: string;
  }): void {
    this.assertNotDeleted();
    this.sql.exec(
      `INSERT OR REPLACE INTO oauth_identities (provider, subject, email, created_at)
       VALUES (?, ?, ?, ?)`,
      input.provider,
      input.subject,
      input.email,
      input.nowIso,
    );
    this.cachedProfile = null;
  }

  storeRecoveryCodeHashes(hashes: ReadonlyArray<string>, nowIso: string): void {
    this.assertNotDeleted();
    for (const hash of hashes) {
      this.sql.exec(
        `INSERT OR IGNORE INTO recovery_codes (code_hash, created_at) VALUES (?, ?)`,
        hash,
        nowIso,
      );
    }
  }

  consumeRecoveryCode(codeHash: string, nowIso: string): boolean {
    this.assertNotDeleted();
    const row = this.sql
      .exec(
        `SELECT code_hash FROM recovery_codes WHERE code_hash = ? AND used_at IS NULL`,
        codeHash,
      )
      .toArray()[0];
    if (!row) return false;
    this.sql.exec(`UPDATE recovery_codes SET used_at = ? WHERE code_hash = ?`, nowIso, codeHash);
    return true;
  }

  createRefreshSession(input: {
    readonly tokenHash: string;
    readonly familyId: string;
    readonly clientId: string;
    readonly dpopJkt: string | null;
    readonly scope: string;
    readonly expiresAtSeconds: number;
    readonly nowIso: string;
  }): void {
    this.assertNotDeleted();
    this.sql.exec(
      `INSERT INTO refresh_sessions
       (token_hash, family_id, client_id, dpop_jkt, scope, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      input.tokenHash,
      input.familyId,
      input.clientId,
      input.dpopJkt,
      input.scope,
      input.expiresAtSeconds,
      input.nowIso,
    );
  }

  /**
   * Rotating refresh token exchange with reuse-detection: presenting an already-rotated token
   * revokes the entire token family immediately.
   */
  rotateRefreshSession(input: {
    readonly oldTokenHash: string;
    readonly newTokenHash: string;
    readonly clientId?: string | null;
    readonly dpopJkt?: string | null;
    readonly newExpiresAtSeconds: number;
    readonly nowSeconds: number;
    readonly nowIso: string;
  }):
    | {
        readonly ok: true;
        readonly familyId: string;
        readonly clientId: string;
        readonly dpopJkt: string | null;
        readonly scope: string;
      }
    | {
        readonly ok: false;
        readonly reason:
          | "not_found"
          | "expired"
          | "revoked"
          | "reused_family_revoked"
          | "client_mismatch"
          | "dpop_mismatch";
      } {
    this.assertNotDeleted();
    const row = this.sql
      .exec(`SELECT * FROM refresh_sessions WHERE token_hash = ?`, input.oldTokenHash)
      .toArray()[0];
    if (!row) return { ok: false, reason: "not_found" };
    const familyId = String(row.family_id);
    if (row.replaced_by_hash) {
      this.sql.exec(
        `UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?`,
        input.nowIso,
        familyId,
      );
      return { ok: false, reason: "reused_family_revoked" };
    }
    if (row.revoked_at) return { ok: false, reason: "revoked" };
    if (Number(row.expires_at) <= input.nowSeconds) return { ok: false, reason: "expired" };
    const storedClientId = String(row.client_id);
    if (input.clientId && storedClientId !== input.clientId) {
      return { ok: false, reason: "client_mismatch" };
    }
    const storedDpopJkt = typeof row.dpop_jkt === "string" ? row.dpop_jkt : null;
    if (storedDpopJkt && input.dpopJkt !== storedDpopJkt) {
      return { ok: false, reason: "dpop_mismatch" };
    }

    this.sql.exec(
      `UPDATE refresh_sessions SET replaced_by_hash = ?, revoked_at = ? WHERE token_hash = ?`,
      input.newTokenHash,
      input.nowIso,
      input.oldTokenHash,
    );
    this.sql.exec(
      `INSERT INTO refresh_sessions
       (token_hash, family_id, client_id, dpop_jkt, scope, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      input.newTokenHash,
      familyId,
      storedClientId,
      storedDpopJkt,
      String(row.scope),
      input.newExpiresAtSeconds,
      input.nowIso,
    );
    return {
      ok: true,
      familyId,
      clientId: storedClientId,
      dpopJkt: storedDpopJkt,
      scope: String(row.scope),
    };
  }

  isRefreshFamilyActive(
    familyId: string,
    nowSeconds: number,
  ): { readonly active: boolean; readonly deleted: boolean } {
    if (this.isAnyProfileDeleted()) {
      return { active: false, deleted: true };
    }
    if (!familyId) return { active: false, deleted: false };
    const row = this.sql
      .exec(
        `SELECT 1 FROM refresh_sessions
         WHERE family_id = ? AND revoked_at IS NULL AND expires_at > ?
         LIMIT 1`,
        familyId,
        nowSeconds,
      )
      .toArray()[0];
    return { active: Boolean(row), deleted: false };
  }

  revokeRefreshFamily(familyId: string, nowIso: string): void {
    this.sql.exec(
      `UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?`,
      nowIso,
      familyId,
    );
  }

  revokeRefreshByTokenHash(tokenHash: string, nowIso: string): boolean {
    const row = this.sql
      .exec(`SELECT family_id FROM refresh_sessions WHERE token_hash = ?`, tokenHash)
      .toArray()[0];
    if (!row) return false;
    this.revokeRefreshFamily(String(row.family_id), nowIso);
    return true;
  }

  revokeRefreshByClient(clientId: string | null, nowIso: string): void {
    if (clientId) {
      this.sql.exec(
        `UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE client_id = ?`,
        nowIso,
        clientId,
      );
      return;
    }
    this.sql.exec(`UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, ?)`, nowIso);
  }

  /**
   * Persisted DPoP replay check surviving DO hibernation and eviction.
   */
  async consumeDpopJti(input: {
    readonly thumbprint: string;
    readonly jti: string;
    readonly expiresAtSeconds: number;
    readonly nowMs: number;
  }): Promise<boolean> {
    this.assertNotDeleted();
    const cacheKey = `${input.thumbprint}\0${input.jti}`;
    const nowSeconds = Math.floor(input.nowMs / 1_000);
    const cachedExp = this.seenDpopJtis.get(cacheKey);
    if (cachedExp !== undefined && cachedExp > nowSeconds) {
      return false;
    }
    const existing = this.sql
      .exec(
        `SELECT jti FROM dpop_replay_markers WHERE thumbprint = ? AND jti = ?`,
        input.thumbprint,
        input.jti,
      )
      .toArray()[0];
    if (existing) {
      if (this.seenDpopJtis.size >= MAX_CACHED_DPOP_JTIS) {
        this.seenDpopJtis.clear();
      }
      this.seenDpopJtis.set(cacheKey, input.expiresAtSeconds);
      return false;
    }
    this.sql.exec(
      `INSERT INTO dpop_replay_markers (thumbprint, jti, expires_at) VALUES (?, ?, ?)`,
      input.thumbprint,
      input.jti,
      input.expiresAtSeconds,
    );
    if (this.seenDpopJtis.size >= MAX_CACHED_DPOP_JTIS) {
      this.seenDpopJtis.clear();
    }
    this.seenDpopJtis.set(cacheKey, input.expiresAtSeconds);
    await this.scheduleAlarmAt(input.nowMs + DPOP_PRUNE_ALARM_DELAY_MS);
    return true;
  }

  runLinkOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.linkOperations.then(operation);
    this.linkOperations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private nextLinkRevision(environmentId: string): number {
    this.sql.exec(
      "INSERT INTO link_revisions (environment_id, revision) VALUES (?, 1) " +
        "ON CONFLICT(environment_id) DO UPDATE SET revision = revision + 1",
      environmentId,
    );
    const row = this.sql
      .exec("SELECT revision FROM link_revisions WHERE environment_id = ?", environmentId)
      .toArray()[0];
    if (!row) throw new Error("link_revision_unavailable");
    return Number(row.revision);
  }

  private enqueueUnlink(userId: string, link: VaultEnvironmentLinkRow, nowIso: string): void {
    if (link.endpointProviderKind !== "t3_relay" || !link.endpointKey) return;
    const revision = this.nextLinkRevision(link.environmentId);
    this.sql.exec(
      "INSERT INTO deletion_outbox (id, kind, payload_json, created_at) VALUES (?, 'unlink_env', ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, completed_at = NULL, " +
        "attempts = 0, created_at = excluded.created_at",
      `unlink:${link.environmentId}`,
      JSON.stringify({
        userId,
        environmentId: link.environmentId,
        environmentPublicKey: link.environmentPublicKey,
        endpointKey: link.endpointKey,
        revision,
      }),
      nowIso,
    );
  }

  private advanceIndexRevision(
    db: ReturnType<typeof indexDbPrimary>,
    environmentId: string,
    userId: string,
    revision: number,
  ) {
    return db
      .prepare(
        "INSERT INTO environment_link_revisions (environment_id, user_id, revision) VALUES (?, ?, ?) " +
          "ON CONFLICT(environment_id, user_id) DO UPDATE SET revision = excluded.revision " +
          "WHERE excluded.revision > environment_link_revisions.revision",
      )
      .bind(environmentId, userId, revision);
  }

  async unlinkEnvironment(
    userId: string,
    environmentId: string,
    nowIso: string,
    nowMs: number,
    expectedLinkedAt?: string,
  ): Promise<Response> {
    const previous = this.getActiveEnvironmentLink(environmentId);
    if (previous && expectedLinkedAt && previous.linkedAt !== expectedLinkedAt) {
      return Response.json({ ok: false });
    }
    if (previous) {
      this.enqueueUnlink(userId, previous, nowIso);
      this.revokeEnvironmentLink(environmentId, nowIso);
    }
    const id = `unlink:${environmentId}`;
    if (
      !this.sql
        .exec("SELECT 1 FROM deletion_outbox WHERE id = ? AND completed_at IS NULL", id)
        .toArray()[0]
    ) {
      return Response.json({ ok: true });
    }
    await this.scheduleAlarmAt(nowMs + DELETION_RETRY_DELAY_MS);
    const { pending } = await this.processDeletionOutbox(nowIso, nowMs, id);
    return pending === 0
      ? Response.json({ ok: true })
      : Response.json({ code: "environment_unlink_pending" }, { status: 502 });
  }

  async provisionEnvironment(
    input: VaultEnvironmentLinkRow & {
      readonly userId: string;
      readonly hostname: string;
      readonly rawCredential: string;
      readonly renewOnly?: boolean;
    },
    nowMs: number,
  ): Promise<Response> {
    this.assertNotDeleted();
    const { environmentId, environmentPublicKey, endpointKey, userId } = input;
    const nowIso = input.updatedAt;
    const previous = this.getActiveEnvironmentLink(environmentId);
    if (input.renewOnly === true && !previous) {
      return Response.json(
        {
          _tag: "RelayEnvironmentLinkProofInvalidError",
          code: "environment_link_proof_invalid",
          reason: "link_removed",
          traceId: "openconnect",
        },
        { status: 400 },
      );
    }
    const nextInput =
      input.renewOnly === true && previous ? { ...input, linkedAt: previous.linkedAt } : input;
    if (previous?.endpointProviderKind === "t3_relay" && !nextInput.managedTunnelsEnabled) {
      const unlinked = await this.unlinkEnvironment(userId, environmentId, nowIso, nowMs);
      if (!unlinked.ok) {
        if (input.renewOnly === true) this.upsertEnvironmentLink(previous);
        return unlinked;
      }
    } else {
      const { pending } = await this.processDeletionOutbox(
        nowIso,
        nowMs,
        `unlink:${environmentId}`,
      );
      if (pending > 0) {
        return Response.json({ code: "environment_unlink_pending" }, { status: 502 });
      }
    }
    this.upsertEnvironmentLink(nextInput);
    if (!nextInput.managedTunnelsEnabled) return Response.json({ ok: true });

    const revision = this.nextLinkRevision(environmentId);
    try {
      const edge = getEnvEdgeStub(this.env, environmentId);
      const registration = await edge.fetch("https://edge.internal/internal/register", {
        method: "POST",
        headers: { "content-type": "application/json", "x-openconnect-internal": "1" },
        body: JSON.stringify({
          userId,
          environmentId,
          environmentPublicKey,
          endpointKey,
          revision,
          rawCredential: input.rawCredential,
          holdWebhooksWhileOffline: input.holdWebhooksWhileOffline,
        }),
      });
      if (registration.status === 409) {
        const { error } = (await registration.json()) as { readonly error?: string };
        if (error === "environment_key_mismatch") {
          if (previous) this.upsertEnvironmentLink(previous);
          else this.revokeEnvironmentLink(environmentId, nowIso);
          return Response.json(
            { code: "environment_link_proof_invalid", reason: "environment_key_mismatch" },
            { status: 409 },
          );
        }
      }
      if (!registration.ok) throw new Error("edge_registration_failed");
      const db = indexDbPrimary(this.env);
      const [, indexed] = await db.batch([
        this.advanceIndexRevision(db, environmentId, userId, revision),
        db
          .prepare(
            "INSERT INTO endpoints_by_key " +
              "(endpoint_key, environment_id, user_id, provider_kind, hostname, environment_public_key, updated_at) " +
              "SELECT ?, ?, ?, 't3_relay', ?, ?, ? " +
              "WHERE EXISTS (SELECT 1 FROM environment_link_revisions WHERE environment_id = ? AND user_id = ? AND revision = ?) " +
              "ON CONFLICT(endpoint_key) DO UPDATE SET hostname = excluded.hostname, " +
              "environment_public_key = excluded.environment_public_key, updated_at = excluded.updated_at " +
              "WHERE endpoints_by_key.user_id = excluded.user_id AND endpoints_by_key.environment_id = excluded.environment_id",
          )
          .bind(
            endpointKey,
            environmentId,
            userId,
            input.hostname,
            environmentPublicKey,
            nowIso,
            environmentId,
            userId,
            revision,
          ),
      ]);
      if (indexed?.meta?.changes !== 1) throw new Error("endpoint_registration_failed");
      return Response.json({ ok: true });
    } catch {
      // An unanswered registration may still complete; enqueue fenced unlink.
      await this.unlinkEnvironment(userId, environmentId, nowIso, nowMs);
      // Keep the vault link active on renewal failures so the next retry does not see link_removed.
      if (input.renewOnly === true && previous) {
        this.upsertEnvironmentLink(previous);
      }
      return Response.json({ code: "environment_link_failed" }, { status: 502 });
    }
  }

  upsertEnvironmentLink(input: VaultEnvironmentLinkRow): void {
    this.assertNotDeleted();
    this.cachedActiveLinks = null;
    this.sql.exec(
      `INSERT INTO environment_links (
        environment_id, label, environment_public_key, endpoint_key,
        endpoint_http_base_url, endpoint_ws_base_url, endpoint_provider_kind,
        e2ee_supported, notifications_enabled, live_activities_enabled,
        managed_tunnels_enabled, hold_webhooks_while_offline, lan_hints_json,
        revoked_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(environment_id) DO UPDATE SET
        label = excluded.label,
        environment_public_key = excluded.environment_public_key,
        endpoint_key = excluded.endpoint_key,
        endpoint_http_base_url = excluded.endpoint_http_base_url,
        endpoint_ws_base_url = excluded.endpoint_ws_base_url,
        endpoint_provider_kind = excluded.endpoint_provider_kind,
        e2ee_supported = excluded.e2ee_supported,
        notifications_enabled = excluded.notifications_enabled,
        live_activities_enabled = excluded.live_activities_enabled,
        managed_tunnels_enabled = excluded.managed_tunnels_enabled,
        hold_webhooks_while_offline = excluded.hold_webhooks_while_offline,
        lan_hints_json = excluded.lan_hints_json,
        revoked_at = NULL,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at`,
      input.environmentId,
      input.label,
      input.environmentPublicKey,
      input.endpointKey,
      input.endpointHttpBaseUrl,
      input.endpointWsBaseUrl,
      input.endpointProviderKind,
      input.e2eeSupported ? 1 : 0,
      input.notificationsEnabled ? 1 : 0,
      input.liveActivitiesEnabled ? 1 : 0,
      input.managedTunnelsEnabled ? 1 : 0,
      input.holdWebhooksWhileOffline ? 1 : 0,
      JSON.stringify(input.lanHints),
      input.linkedAt,
      input.updatedAt,
    );
  }

  getActiveEnvironmentLink(environmentId: string): VaultEnvironmentLinkRow | null {
    return (
      this.listActiveEnvironmentLinks().find((link) => link.environmentId === environmentId) ?? null
    );
  }

  listActiveEnvironmentLinks(): ReadonlyArray<VaultEnvironmentLinkRow> {
    if (this.cachedActiveLinks !== null) {
      return this.cachedActiveLinks;
    }
    const rows = this.sql
      .exec(`SELECT * FROM environment_links WHERE revoked_at IS NULL ORDER BY created_at DESC`)
      .toArray()
      .map((row) => this.mapLinkRow(row));
    this.cachedActiveLinks = rows;
    return rows;
  }

  revokeEnvironmentLink(environmentId: string, nowIso: string): VaultEnvironmentLinkRow | null {
    const link = this.getActiveEnvironmentLink(environmentId);
    if (!link) return null;
    this.cachedActiveLinks = null;
    this.sql.exec(
      `UPDATE environment_links SET revoked_at = ?, updated_at = ? WHERE environment_id = ?`,
      nowIso,
      nowIso,
      environmentId,
    );
    return link;
  }

  upsertMobileDevice(input: {
    readonly deviceId: string;
    readonly label: string;
    readonly platform: "ios" | "android";
    readonly iosMajorVersion: number | null;
    readonly androidApiLevel: number | null;
    readonly appVersion: string | null;
    readonly bundleId: string | null;
    readonly apsEnvironment: "sandbox" | "production" | null;
    readonly pushToken: string | null;
    readonly pushToStartToken: string | null;
    readonly preferencesJson: string;
    readonly nowIso: string;
  }): void {
    this.assertNotDeleted();
    this.sql.exec(
      `INSERT INTO mobile_devices (
        device_id, label, platform, ios_major_version, android_api_level, app_version,
        bundle_id, aps_environment, push_token, push_to_start_token, preferences_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        label = excluded.label,
        platform = excluded.platform,
        ios_major_version = excluded.ios_major_version,
        android_api_level = excluded.android_api_level,
        app_version = excluded.app_version,
        bundle_id = excluded.bundle_id,
        aps_environment = excluded.aps_environment,
        push_token = excluded.push_token,
        push_to_start_token = excluded.push_to_start_token,
        preferences_json = excluded.preferences_json,
        updated_at = excluded.updated_at`,
      input.deviceId,
      input.label,
      input.platform,
      input.iosMajorVersion,
      input.androidApiLevel,
      input.appVersion,
      input.bundleId,
      input.apsEnvironment,
      input.pushToken,
      input.pushToStartToken,
      input.preferencesJson,
      input.nowIso,
      input.nowIso,
    );
  }

  registerLiveActivity(input: {
    readonly deviceId: string;
    readonly activityPushToken: string;
    readonly nowIso: string;
  }): void {
    this.assertNotDeleted();
    this.sql.exec(
      `INSERT INTO live_activity_tokens (device_id, activity_push_token, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(device_id, activity_push_token) DO UPDATE SET updated_at = excluded.updated_at`,
      input.deviceId,
      input.activityPushToken,
      input.nowIso,
    );
  }

  listMobileDevices(): ReadonlyArray<RelayClientDeviceRecord> {
    return this.sql
      .exec(`SELECT * FROM mobile_devices ORDER BY updated_at DESC`)
      .toArray()
      .map((row) => {
        const prefs = JSON.parse(String(row.preferences_json)) as {
          readonly notificationsEnabled: boolean;
          readonly notifyOnApproval: boolean;
          readonly notifyOnInput: boolean;
          readonly notifyOnCompletion: boolean;
          readonly notifyOnFailure: boolean;
          readonly liveActivitiesEnabled: boolean;
        };
        return {
          deviceId: String(row.device_id),
          label: String(row.label),
          platform: row.platform === "android" ? "android" : "ios",
          iosMajorVersion: typeof row.ios_major_version === "number" ? row.ios_major_version : null,
          androidApiLevel: typeof row.android_api_level === "number" ? row.android_api_level : null,
          appVersion: typeof row.app_version === "string" ? row.app_version : null,
          notifications: {
            enabled: prefs.notificationsEnabled,
            notifyOnApproval: prefs.notifyOnApproval,
            notifyOnInput: prefs.notifyOnInput,
            notifyOnCompletion: prefs.notifyOnCompletion,
            notifyOnFailure: prefs.notifyOnFailure,
          },
          liveActivities: {
            enabled: prefs.liveActivitiesEnabled,
          },
          updatedAt: String(row.updated_at),
        };
      });
  }

  deleteMobileDevice(deviceId: string): void {
    this.assertNotDeleted();
    this.sql.exec(`DELETE FROM live_activity_tokens WHERE device_id = ?`, deviceId);
    this.sql.exec(`DELETE FROM mobile_devices WHERE device_id = ?`, deviceId);
  }

  prunePushToken(input: {
    readonly deviceId: string;
    readonly token: string;
    readonly tokenKind: "push" | "live_activity";
  }): void {
    if (input.tokenKind === "live_activity") {
      this.sql.exec(
        `DELETE FROM live_activity_tokens WHERE device_id = ? AND activity_push_token = ?`,
        input.deviceId,
        input.token,
      );
      return;
    }
    this.sql.exec(
      `UPDATE mobile_devices SET push_token = NULL WHERE device_id = ? AND push_token = ?`,
      input.deviceId,
      input.token,
    );
  }

  private listPushTargets(): ReadonlyArray<VaultPushDeviceRow> {
    const tokenRows = this.sql
      .exec(`SELECT device_id, activity_push_token FROM live_activity_tokens`)
      .toArray();
    const tokensByDevice = new Map<string, Array<string>>();
    for (const row of tokenRows) {
      const id = String(row.device_id);
      const list = tokensByDevice.get(id) ?? [];
      list.push(String(row.activity_push_token));
      tokensByDevice.set(id, list);
    }
    return this.sql
      .exec(`SELECT * FROM mobile_devices`)
      .toArray()
      .map((row) => {
        const deviceId = String(row.device_id);
        const prefs = JSON.parse(String(row.preferences_json)) as {
          readonly notificationsEnabled?: boolean;
          readonly notifyOnApproval?: boolean;
          readonly notifyOnInput?: boolean;
          readonly notifyOnCompletion?: boolean;
          readonly notifyOnFailure?: boolean;
          readonly liveActivitiesEnabled?: boolean;
        };
        return {
          deviceId,
          platform: row.platform === "android" ? "android" : "ios",
          bundleId: typeof row.bundle_id === "string" ? row.bundle_id : null,
          apsEnvironment:
            row.aps_environment === "sandbox" || row.aps_environment === "production"
              ? row.aps_environment
              : null,
          pushToken: typeof row.push_token === "string" ? row.push_token : null,
          liveActivityTokens: tokensByDevice.get(deviceId) ?? [],
          notificationsEnabled: prefs.notificationsEnabled !== false,
          notifyOnApproval: prefs.notifyOnApproval !== false,
          notifyOnInput: prefs.notifyOnInput !== false,
          notifyOnCompletion: prefs.notifyOnCompletion !== false,
          notifyOnFailure: prefs.notifyOnFailure !== false,
          liveActivitiesEnabled: prefs.liveActivitiesEnabled === true,
        };
      });
  }

  private pruneExpiredDismissals(nowMs: number): void {
    this.sql.exec(`DELETE FROM push_dismissed_events WHERE expires_at_ms <= ?`, nowMs);
  }

  private isDismissedByWatermark(
    environmentId: string,
    notificationEpoch: number,
    notificationId: string,
    notificationSeq: number,
    nowMs: number,
  ): boolean {
    this.pruneExpiredDismissals(nowMs);
    const row = this.sql
      .exec(
        `SELECT notification_seq FROM push_dismissed_events
         WHERE environment_id = ? AND notification_epoch = ? AND notification_id = ?
         LIMIT 1`,
        environmentId,
        notificationEpoch,
        notificationId,
      )
      .toArray()[0];
    return row !== undefined && notificationSeq <= Number(row.notification_seq);
  }

  recordPushDismissal(input: {
    readonly environmentId: string;
    readonly notificationEpoch: number;
    readonly notificationId: string;
    readonly notificationSeq: number;
    readonly senderDeviceId?: string;
    readonly nowMs: number;
  }): { readonly siblingDevices: ReadonlyArray<VaultPushDeviceRow> } {
    this.assertNotDeleted();
    this.pruneExpiredDismissals(input.nowMs);
    const expiresAtMs = input.nowMs + DISMISSAL_TTL_MS;
    this.sql.exec(
      `INSERT INTO push_dismissed_events (
        environment_id, notification_epoch, notification_id, notification_seq, dismissed_at_ms, expires_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(environment_id, notification_epoch, notification_id) DO UPDATE SET
        notification_seq = MAX(push_dismissed_events.notification_seq, excluded.notification_seq),
        dismissed_at_ms = excluded.dismissed_at_ms,
        expires_at_ms = excluded.expires_at_ms`,
      input.environmentId,
      input.notificationEpoch,
      input.notificationId,
      input.notificationSeq,
      input.nowMs,
      expiresAtMs,
    );
    const siblingDevices = this.listPushTargets().filter(
      (d) => d.pushToken !== null && d.deviceId !== input.senderDeviceId,
    );
    return { siblingDevices };
  }

  listPushDismissals(nowMs: number): ReadonlyArray<RelayPushDismissalRecord> {
    this.pruneExpiredDismissals(nowMs);
    return this.sql
      .exec(`SELECT * FROM push_dismissed_events ORDER BY dismissed_at_ms DESC`)
      .toArray()
      .map((row) => ({
        environmentId: String(row.environment_id) as RelayPushDismissalRecord["environmentId"],
        notificationEpoch: Number(row.notification_epoch),
        notificationId: String(row.notification_id),
        notificationSeq: Number(row.notification_seq),
        dismissedAt: new Date(Number(row.dismissed_at_ms)).toISOString(),
      }));
  }

  buildActivityAggregate(nowIso: string): RelayAgentActivityAggregateState | null {
    const rows = this.sql.exec(`SELECT state_json FROM agent_activities`).toArray();
    if (rows.length === 0) return null;
    const states = rows.map((row) => JSON.parse(String(row.state_json)) as RelayAgentActivityState);
    states.sort((a, b) => {
      const pa = PHASE_PRIORITY[a.phase] ?? 99;
      const pb = PHASE_PRIORITY[b.phase] ?? 99;
      if (pa !== pb) return pa - pb;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    const activities: ReadonlyArray<RelayAgentActivityAggregateRow> = states.map((s) => ({
      environmentId: s.environmentId,
      threadId: s.threadId,
      projectTitle: s.projectTitle,
      threadTitle: s.threadTitle,
      modelTitle: s.modelTitle,
      phase: s.phase,
      status: PHASE_STATUS_LABELS[s.phase] ?? s.phase,
      updatedAt: s.updatedAt,
      deepLink: s.deepLink,
      ...(s.botId !== undefined ? { botId: s.botId } : {}),
      ...(s.botHandle !== undefined ? { botHandle: s.botHandle } : {}),
      ...(s.botAvatarUrl !== undefined ? { botAvatarUrl: s.botAvatarUrl } : {}),
      ...(s.notificationEpoch !== undefined ? { notificationEpoch: s.notificationEpoch } : {}),
      ...(s.notificationSeq !== undefined ? { notificationSeq: s.notificationSeq } : {}),
    }));
    const activeCount = states.filter(
      (s) =>
        s.phase === "starting" ||
        s.phase === "running" ||
        s.phase === "waiting_for_approval" ||
        s.phase === "waiting_for_input",
    ).length;
    const lead = states[0]!;
    return {
      title: lead.threadTitle,
      subtitle: lead.headline,
      activeCount,
      updatedAt: nowIso,
      activities,
    };
  }

  publishAgentActivity(input: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly state: RelayAgentActivityState | null;
    readonly sealedPush: RelaySealedPushEnvelope | null;
    readonly nowIso: string;
    readonly nowMs: number;
  }): {
    readonly aggregate: RelayAgentActivityAggregateState | null;
    readonly devices: ReadonlyArray<VaultPushDeviceRow>;
    readonly shouldNotify: boolean;
    readonly notificationEpoch: number;
    readonly notificationSeq: number;
  } {
    this.assertNotDeleted();
    const prev = this.sql
      .exec(
        `SELECT phase, updated_at, notification_epoch, notification_seq FROM agent_activities
         WHERE environment_id = ? AND thread_id = ? LIMIT 1`,
        input.environmentId,
        input.threadId,
      )
      .toArray()[0];

    const link = this.getActiveEnvironmentLink(input.environmentId);
    const envPref = this.sql
      .exec(
        `SELECT live_activities_enabled FROM env_preferences WHERE environment_id = ? LIMIT 1`,
        input.environmentId,
      )
      .toArray()[0];
    const envLiveActivitiesEnabled =
      envPref !== undefined
        ? Number(envPref.live_activities_enabled) === 1
        : (link?.liveActivitiesEnabled ?? true);

    if (input.state === null) {
      this.sql.exec(
        `DELETE FROM agent_activities WHERE environment_id = ? AND thread_id = ?`,
        input.environmentId,
        input.threadId,
      );
      const aggregate = this.buildActivityAggregate(input.nowIso);
      const devices = this.listPushTargets().map((d) => ({
        ...d,
        liveActivitiesEnabled: d.liveActivitiesEnabled && envLiveActivitiesEnabled,
      }));
      return {
        aggregate,
        devices,
        shouldNotify: false,
        notificationEpoch: Number(prev?.notification_epoch ?? 1),
        notificationSeq: Number(prev?.notification_seq ?? 0),
      };
    }

    const epoch = input.state.notificationEpoch ?? Number(prev?.notification_epoch ?? 1);
    const seq =
      input.state.notificationSeq !== undefined
        ? input.state.notificationSeq
        : Number(prev?.notification_seq ?? 0) + 1;

    this.sql.exec(
      `INSERT INTO agent_activities (
        environment_id, thread_id, state_json, sealed_push_json, phase, updated_at, notification_epoch, notification_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(environment_id, thread_id) DO UPDATE SET
        state_json = excluded.state_json,
        sealed_push_json = excluded.sealed_push_json,
        phase = excluded.phase,
        updated_at = excluded.updated_at,
        notification_epoch = excluded.notification_epoch,
        notification_seq = excluded.notification_seq`,
      input.environmentId,
      input.threadId,
      JSON.stringify({ ...input.state, notificationEpoch: epoch, notificationSeq: seq }),
      input.sealedPush ? JSON.stringify(input.sealedPush) : null,
      input.state.phase,
      input.state.updatedAt,
      epoch,
      seq,
    );

    const actionPhase =
      input.state.phase === "waiting_for_approval" ||
      input.state.phase === "waiting_for_input" ||
      input.state.phase === "failed" ||
      input.state.phase === "completed";
    const changed =
      prev === undefined ||
      String(prev.phase) !== input.state.phase ||
      String(prev.updated_at) !== input.state.updatedAt;
    const dismissed = this.isDismissedByWatermark(
      input.environmentId,
      epoch,
      input.threadId,
      seq,
      input.nowMs,
    );
    const shouldNotify =
      actionPhase && changed && !dismissed && (link?.notificationsEnabled ?? true);
    const aggregate = this.buildActivityAggregate(input.nowIso);
    const devices = this.listPushTargets().map((d) => ({
      ...d,
      liveActivitiesEnabled: d.liveActivitiesEnabled && envLiveActivitiesEnabled,
    }));
    return { aggregate, devices, shouldNotify, notificationEpoch: epoch, notificationSeq: seq };
  }

  updateEnvPreferences(input: {
    readonly environmentId: string;
    readonly holdWebhooksWhileOffline?: boolean;
    readonly liveActivitiesEnabled?: boolean;
    readonly mintKeyReadinessJson?: string;
    readonly nowIso: string;
  }): { readonly holdWebhooksWhileOffline: boolean } {
    this.assertNotDeleted();
    const existing = this.sql
      .exec(`SELECT * FROM env_preferences WHERE environment_id = ? LIMIT 1`, input.environmentId)
      .toArray()[0];
    const hold =
      input.holdWebhooksWhileOffline !== undefined
        ? input.holdWebhooksWhileOffline
        : existing !== undefined
          ? Number(existing.hold_webhooks_while_offline) === 1
          : false;
    const live =
      input.liveActivitiesEnabled !== undefined
        ? input.liveActivitiesEnabled
        : existing !== undefined
          ? Number(existing.live_activities_enabled) === 1
          : true;
    const readiness =
      input.mintKeyReadinessJson !== undefined
        ? input.mintKeyReadinessJson
        : typeof existing?.mint_key_readiness_json === "string"
          ? existing.mint_key_readiness_json
          : null;
    this.sql.exec(
      `INSERT INTO env_preferences (
        environment_id, hold_webhooks_while_offline, live_activities_enabled, mint_key_readiness_json, updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(environment_id) DO UPDATE SET
        hold_webhooks_while_offline = excluded.hold_webhooks_while_offline,
        live_activities_enabled = excluded.live_activities_enabled,
        mint_key_readiness_json = excluded.mint_key_readiness_json,
        updated_at = excluded.updated_at`,
      input.environmentId,
      hold ? 1 : 0,
      live ? 1 : 0,
      readiness,
      input.nowIso,
    );
    if (input.holdWebhooksWhileOffline !== undefined) {
      this.sql.exec(
        `UPDATE environment_links SET hold_webhooks_while_offline = ?, updated_at = ? WHERE environment_id = ?`,
        hold ? 1 : 0,
        input.nowIso,
        input.environmentId,
      );
      this.cachedActiveLinks = null;
    }
    if (input.liveActivitiesEnabled !== undefined) {
      this.sql.exec(
        `UPDATE environment_links SET live_activities_enabled = ?, updated_at = ? WHERE environment_id = ?`,
        live ? 1 : 0,
        input.nowIso,
        input.environmentId,
      );
      this.cachedActiveLinks = null;
    }
    return { holdWebhooksWhileOffline: hold };
  }

  private mapHostRequestRow(row: Record<string, unknown>, nowIso: string): RelayHostRequest {
    const expiresAt = String(row.expires_at);
    const storedStatus = String(row.status) as RelayHostRequestStatus;
    const status: RelayHostRequestStatus =
      !TERMINAL_HOST_REQUEST_STATUSES.has(storedStatus) && expiresAt <= nowIso
        ? "expired"
        : storedStatus;
    return {
      requestId: String(row.request_id) as RelayHostRequest["requestId"],
      status,
      environmentId: String(row.environment_id) as RelayHostRequest["environmentId"],
      environmentPublicKey: String(row.environment_public_key),
      hostKeyThumbprint: String(row.host_key_thumbprint),
      managedTunnelsEnabled: Number(row.managed_tunnels_enabled) === 1,
      reported: JSON.parse(String(row.reported_json)) as RelayHostRequestReported,
      observed:
        typeof row.observed_json === "string"
          ? (JSON.parse(row.observed_json) as RelayHostRequest["observed"])
          : null,
      createdAt: String(row.created_at),
      lastSeenAt: String(row.last_seen_at),
      expiresAt,
      decidedAt: typeof row.decided_at === "string" ? row.decided_at : null,
    };
  }

  createHostRequest(input: {
    readonly requestId: string;
    readonly environmentId: string;
    readonly environmentPublicKey: string;
    readonly hostKeyThumbprint: string;
    readonly managedTunnelsEnabled: boolean;
    readonly reported: RelayHostRequestReported;
    readonly observed: RelayHostRequest["observed"];
    readonly expiresAt: string;
    readonly nowIso: string;
  }): RelayHostRequest | null {
    this.assertNotDeleted();
    this.sql.exec(`DELETE FROM host_requests WHERE expires_at <= ?`, input.nowIso);
    const pendingRow = this.sql
      .exec(
        `SELECT COUNT(*) AS cnt FROM host_requests WHERE status = 'pending' AND expires_at > ?`,
        input.nowIso,
      )
      .toArray()[0];
    if (Number(pendingRow?.cnt ?? 0) >= MAX_PENDING_HOST_REQUESTS) {
      return null;
    }
    this.sql.exec(
      `INSERT INTO host_requests (
        request_id, environment_id, environment_public_key, host_key_thumbprint,
        managed_tunnels_enabled, reported_json, observed_json, status, challenge_jwt,
        created_at, last_seen_at, expires_at, decided_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?, NULL)`,
      input.requestId,
      input.environmentId,
      input.environmentPublicKey,
      input.hostKeyThumbprint,
      input.managedTunnelsEnabled ? 1 : 0,
      JSON.stringify(input.reported),
      input.observed ? JSON.stringify(input.observed) : null,
      input.nowIso,
      input.nowIso,
      input.expiresAt,
    );
    return this.getHostRequest(input.requestId, input.nowIso)!;
  }

  private getHostRequest(requestId: string, nowIso: string): RelayHostRequest | null {
    const row = this.sql
      .exec(`SELECT * FROM host_requests WHERE request_id = ? LIMIT 1`, requestId)
      .toArray()[0];
    return row ? this.mapHostRequestRow(row, nowIso) : null;
  }

  listHostRequests(nowIso: string): ReadonlyArray<RelayHostRequest> {
    return this.sql
      .exec(`SELECT * FROM host_requests ORDER BY created_at DESC LIMIT 50`)
      .toArray()
      .map((row) => this.mapHostRequestRow(row, nowIso))
      .filter((r) => r.status === "pending" || r.status === "approved");
  }

  pollHostRequest(input: {
    readonly requestId: string;
    readonly environmentId: string;
    readonly environmentPublicKey: string;
    readonly nowIso: string;
  }):
    | { readonly ok: true; readonly request: RelayHostRequest; readonly challenge: string | null }
    | { readonly ok: false; readonly reason: "not_found" | "key_mismatch" } {
    const row = this.sql
      .exec(`SELECT * FROM host_requests WHERE request_id = ? LIMIT 1`, input.requestId)
      .toArray()[0];
    if (!row) return { ok: false, reason: "not_found" };
    if (
      String(row.environment_id) !== input.environmentId ||
      String(row.environment_public_key) !== input.environmentPublicKey
    ) {
      return { ok: false, reason: "key_mismatch" };
    }
    this.sql.exec(
      `UPDATE host_requests SET last_seen_at = ? WHERE request_id = ?`,
      input.nowIso,
      input.requestId,
    );
    const req = this.mapHostRequestRow(row, input.nowIso);
    const challenge =
      req.status === "approved" && typeof row.challenge_jwt === "string" ? row.challenge_jwt : null;
    return { ok: true, request: req, challenge };
  }

  approveHostRequest(input: {
    readonly requestId: string;
    readonly hostKeyThumbprint: string;
    readonly challengeJwt: string;
    readonly nowIso: string;
  }):
    | { readonly ok: true; readonly request: RelayHostRequest }
    | {
        readonly ok: false;
        readonly reason: "not_found" | "key_mismatch" | "conflict";
        readonly status?: RelayHostRequestStatus;
      } {
    this.assertNotDeleted();
    const existing = this.getHostRequest(input.requestId, input.nowIso);
    if (!existing) return { ok: false, reason: "not_found" };
    if (existing.status !== "pending") {
      return { ok: false, reason: "conflict", status: existing.status };
    }
    if (existing.hostKeyThumbprint !== input.hostKeyThumbprint) {
      return { ok: false, reason: "key_mismatch" };
    }
    this.sql.exec(
      `UPDATE host_requests SET status = 'approved', challenge_jwt = ?, decided_at = ?
       WHERE request_id = ? AND status = 'pending'`,
      input.challengeJwt,
      input.nowIso,
      input.requestId,
    );
    return { ok: true, request: this.getHostRequest(input.requestId, input.nowIso)! };
  }

  decideHostRequestTerminal(input: {
    readonly requestId: string;
    readonly nextStatus: "rejected" | "cancelled" | "linked";
    readonly environmentId?: string;
    readonly environmentPublicKey?: string;
    readonly nowIso: string;
  }):
    | { readonly ok: true; readonly request: RelayHostRequest }
    | {
        readonly ok: false;
        readonly reason: "not_found" | "key_mismatch" | "conflict";
        readonly status?: RelayHostRequestStatus;
      } {
    this.assertNotDeleted();
    const existing = this.getHostRequest(input.requestId, input.nowIso);
    if (!existing) return { ok: false, reason: "not_found" };
    if (
      input.environmentId !== undefined &&
      (existing.environmentId !== input.environmentId ||
        existing.environmentPublicKey !== input.environmentPublicKey)
    ) {
      return { ok: false, reason: "key_mismatch" };
    }
    const allowed =
      input.nextStatus === "linked"
        ? existing.status === "approved"
        : existing.status === "pending" ||
          (input.nextStatus === "cancelled" && existing.status === "approved");
    if (!allowed) {
      return { ok: false, reason: "conflict", status: existing.status };
    }
    this.sql.exec(
      `UPDATE host_requests SET status = ?, challenge_jwt = NULL, decided_at = COALESCE(decided_at, ?)
       WHERE request_id = ?`,
      input.nextStatus,
      input.nowIso,
      input.requestId,
    );
    return { ok: true, request: this.getHostRequest(input.requestId, input.nowIso)! };
  }

  /**
   * Authoritative tombstone + durable outbox for cross-DO/D1 account deletion.
   * Preserves `(environmentId, environmentPublicKey)` last-link checks inside each EnvironmentEdgeDO.
   */
  async requestAccountDeletion(userId: string, nowIso: string, nowMs: number): Promise<void> {
    this.cachedAnyDeleted = true;
    this.cachedActiveLinks = null;
    this.cachedProfile = null;
    this.sql.exec(
      `UPDATE user_profile SET deleted_at = COALESCE(deleted_at, ?), updated_at = ? WHERE user_id = ?`,
      nowIso,
      nowIso,
      userId,
    );
    this.sql.exec(`UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, ?)`, nowIso);
    const links = this.listActiveEnvironmentLinks();
    this.cachedActiveLinks = [];
    for (const link of links) {
      this.enqueueUnlink(userId, link, nowIso);
      this.sql.exec(
        `UPDATE environment_links SET revoked_at = ?, updated_at = ? WHERE environment_id = ?`,
        nowIso,
        nowIso,
        link.environmentId,
      );
    }
    this.sql.exec(
      `INSERT OR IGNORE INTO deletion_outbox (id, kind, payload_json, created_at)
       VALUES (?, 'purge_d1_user', ?, ?)`,
      `purge_d1:${userId}`,
      JSON.stringify({ userId }),
      nowIso,
    );
    this.sql.exec(`DELETE FROM passkey_credentials`);
    this.sql.exec(`DELETE FROM oauth_identities`);
    this.sql.exec(`DELETE FROM recovery_codes`);
    this.sql.exec(`DELETE FROM live_activity_tokens`);
    this.sql.exec(`DELETE FROM mobile_devices`);

    // Schedule retry alarm before external cleanup calls so isolate eviction cannot strand outbox items.
    await this.scheduleAlarmAt(nowMs + DELETION_RETRY_DELAY_MS);
    await this.runLinkOperation(() => this.processDeletionOutbox(nowIso, nowMs));
  }

  async processDeletionOutbox(
    nowIso: string,
    nowMs: number,
    onlyId?: string,
  ): Promise<{ readonly pending: number }> {
    const items = this.sql
      .exec(
        `SELECT * FROM deletion_outbox WHERE completed_at IS NULL AND (? IS NULL OR id = ?) ORDER BY created_at ASC`,
        onlyId ?? null,
        onlyId ?? null,
      )
      .toArray();
    let pending = 0;
    for (const item of items) {
      const id = String(item.id);
      const kind = String(item.kind);
      const rawPayload = String(item.payload_json);
      const payload = JSON.parse(rawPayload) as Record<string, string>;
      try {
        if (kind === "unlink_env") {
          const revision = Number(payload.revision ?? 0);
          const environmentId = payload.environmentId!;
          const userId = payload.userId!;
          const db = indexDbPrimary(this.env);
          await db.batch([
            this.advanceIndexRevision(db, environmentId, userId, revision),
            db
              .prepare(
                `DELETE FROM endpoints_by_key WHERE endpoint_key = ? AND user_id = ?
                 AND environment_id = ? AND EXISTS (SELECT 1 FROM environment_link_revisions
                   WHERE environment_id = ? AND user_id = ? AND revision = ?)`,
              )
              .bind(payload.endpointKey, userId, environmentId, environmentId, userId, revision),
          ]);
          const edgeStub = getEnvEdgeStub(this.env, environmentId);
          const res = await edgeStub.fetch("https://edge.internal/internal/unlink-account", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openconnect-internal": "1",
            },
            body: JSON.stringify({
              userId,
              environmentPublicKey: payload.environmentPublicKey,
              revision,
            }),
          });
          if (!res.ok) throw new Error(`edge unlink failed: ${res.status}`);
        } else if (kind === "purge_d1_user") {
          const db = indexDbPrimary(this.env);
          await db.batch([
            db.prepare(`DELETE FROM users_by_email WHERE user_id = ?`).bind(payload.userId),
            db.prepare(`DELETE FROM users_by_oidc WHERE user_id = ?`).bind(payload.userId),
            db.prepare(`DELETE FROM passkeys_by_cred_id WHERE user_id = ?`).bind(payload.userId),
            db.prepare(`DELETE FROM endpoints_by_key WHERE user_id = ?`).bind(payload.userId),
            db.prepare(`DELETE FROM oauth_auth_codes WHERE user_id = ?`).bind(payload.userId),
            db.prepare(`DELETE FROM oauth_device_codes WHERE user_id = ?`).bind(payload.userId),
          ]);
        }
        this.sql.exec(
          `UPDATE deletion_outbox SET completed_at = ? WHERE id = ? AND payload_json = ?`,
          nowIso,
          id,
          rawPayload,
        );
      } catch {
        pending += 1;
        this.sql.exec(
          `UPDATE deletion_outbox SET attempts = attempts + 1 WHERE id = ? AND payload_json = ?`,
          id,
          rawPayload,
        );
      }
    }
    if (pending > 0) {
      await this.scheduleAlarmAt(nowMs + DELETION_RETRY_DELAY_MS);
    }
    return { pending };
  }

  async runAlarm(nowMs: number): Promise<void> {
    const nowSeconds = Math.floor(nowMs / 1_000);
    const nowIso = new Date(nowMs).toISOString();
    this.cachedAlarmAtMs = null;
    for (const [key, exp] of this.seenDpopJtis) {
      if (exp <= nowSeconds) {
        this.seenDpopJtis.delete(key);
      }
    }
    this.sql.exec(`DELETE FROM dpop_replay_markers WHERE expires_at <= ?`, nowSeconds);
    this.sql.exec(`DELETE FROM webauthn_challenges WHERE expires_at <= ?`, nowSeconds);
    const { pending } = await this.runLinkOperation(() =>
      this.processDeletionOutbox(nowIso, nowMs),
    );
    if (pending === 0) {
      const remainingMarkers = this.sql
        .exec(`SELECT MIN(expires_at) AS next_exp FROM dpop_replay_markers`)
        .toArray()[0];
      const nextExp =
        typeof remainingMarkers?.next_exp === "number" ? remainingMarkers.next_exp : null;
      if (nextExp !== null) {
        await this.scheduleAlarmAt(Math.max(nowMs + 60_000, nextExp * 1_000 + 5_000));
      }
    }
  }

  toClientEnvironmentRecords(): ReadonlyArray<RelayClientEnvironmentRecord> {
    return this.listActiveEnvironmentLinks().map((link) => ({
      environmentId: link.environmentId as RelayClientEnvironmentRecord["environmentId"],
      label: link.label,
      endpoint: {
        httpBaseUrl: link.endpointHttpBaseUrl,
        wsBaseUrl: link.endpointWsBaseUrl,
        providerKind: link.endpointProviderKind,
      },
      linkedAt: link.linkedAt,
      environmentPublicKey: link.environmentPublicKey,
      e2eeSupported: link.e2eeSupported,
      ...(link.lanHints.length > 0 ? { lanHints: [...link.lanHints] } : {}),
    }));
  }

  private mapLinkRow(row: Record<string, unknown>): VaultEnvironmentLinkRow {
    let lanHints: ReadonlyArray<string> = [];
    try {
      const parsed = JSON.parse(String(row.lan_hints_json ?? "[]"));
      if (Array.isArray(parsed)) {
        lanHints = parsed.filter((v): v is string => typeof v === "string");
      }
    } catch {
      lanHints = [];
    }
    const kind = row.endpoint_provider_kind;
    return {
      environmentId: String(row.environment_id),
      label: String(row.label),
      environmentPublicKey: String(row.environment_public_key),
      endpointKey: String(row.endpoint_key),
      endpointHttpBaseUrl: String(row.endpoint_http_base_url),
      endpointWsBaseUrl: String(row.endpoint_ws_base_url),
      endpointProviderKind: kind === "cloudflare_tunnel" || kind === "manual" ? kind : "t3_relay",
      e2eeSupported: Number(row.e2ee_supported) === 1,
      notificationsEnabled: Number(row.notifications_enabled) === 1,
      liveActivitiesEnabled: Number(row.live_activities_enabled) === 1,
      managedTunnelsEnabled: Number(row.managed_tunnels_enabled) === 1,
      holdWebhooksWhileOffline: Number(row.hold_webhooks_while_offline) === 1,
      lanHints,
      linkedAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}

export class UserVaultDO implements DurableObject {
  private readonly store: UserVaultStore;

  constructor(state: DurableObjectState, env: OpenConnectEnv) {
    this.store = new UserVaultStore(state as unknown as VaultStateLike, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body =
      request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {};
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nowSeconds = Math.floor(nowMs / 1_000);

    try {
      switch (url.pathname) {
        case "/internal/profile/ensure":
          return Response.json(
            this.store.ensureProfile({
              userId: String(body.userId),
              email: typeof body.email === "string" ? body.email : null,
              displayName: typeof body.displayName === "string" ? body.displayName : null,
              avatarUrl: typeof body.avatarUrl === "string" ? body.avatarUrl : null,
              nowIso,
            }),
          );
        case "/internal/profile/get": {
          const userId = String(url.searchParams.get("userId") ?? "");
          if (url.searchParams.get("deletedOnly") === "1") {
            return Response.json({
              profile: null,
              deleted: this.store.isDeleted(userId),
            });
          }
          const profile = this.store.getProfile(userId);
          return Response.json({
            profile,
            deleted: profile ? false : this.store.isDeleted(userId),
          });
        }
        case "/internal/challenge/save":
          this.store.saveChallenge({
            challenge: String(body.challenge),
            kind: body.kind as "signup" | "login" | "register",
            expectedUv: body.expectedUv === "required" ? "required" : "preferred",
            expiresAtSeconds: Number(body.expiresAtSeconds),
            nowIso,
          });
          return Response.json({ ok: true });
        case "/internal/challenge/consume":
          return Response.json({
            challenge: this.store.consumeChallenge(
              String(body.challenge),
              body.kind as "signup" | "login" | "register",
              nowSeconds,
            ),
          });
        case "/internal/passkeys/add":
          this.store.addPasskey({
            credentialId: String(body.credentialId),
            publicKeyJson: String(body.publicKeyJson),
            counter: Number(body.counter ?? 0),
            backupEligible: typeof body.backupEligible === "boolean" ? body.backupEligible : null,
            transportsJson: String(body.transportsJson ?? "[]"),
            aaguid: typeof body.aaguid === "string" ? body.aaguid : null,
            label: String(body.label ?? "Passkey"),
            createdAt: nowIso,
            lastUsedAt: null,
          });
          return Response.json({ ok: true });
        case "/internal/passkeys/get":
          return Response.json({
            passkey: this.store.getPasskey(String(url.searchParams.get("credentialId") ?? "")),
          });
        case "/internal/passkeys/counter": {
          const ok = this.store.updatePasskeyCounter(
            String(body.credentialId),
            Number(body.counter),
            nowIso,
          );
          return Response.json({ ok }, { status: ok ? 200 : 409 });
        }
        case "/internal/passkeys/list":
          if (url.searchParams.get("includeTransports") === "1") {
            return Response.json({
              passkeys: this.store.listPasskeys(),
              descriptors: this.store.listPasskeyDescriptors(),
            });
          }
          return Response.json({ passkeys: this.store.listPasskeys() });
        case "/internal/passkeys/delete":
          return Response.json({ deleted: this.store.deletePasskey(String(body.credentialId)) });
        case "/internal/oauth/link":
          this.store.linkOAuthIdentity({
            provider: body.provider as OpenConnectOAuthProvider,
            subject: String(body.subject),
            email: typeof body.email === "string" ? body.email : null,
            nowIso,
          });
          return Response.json({ ok: true });
        case "/internal/recovery/store":
          this.store.storeRecoveryCodeHashes(body.hashes as ReadonlyArray<string>, nowIso);
          return Response.json({ ok: true });
        case "/internal/recovery/consume":
          return Response.json({
            ok: this.store.consumeRecoveryCode(String(body.codeHash), nowIso),
          });
        case "/internal/refresh/create":
          this.store.createRefreshSession({
            tokenHash: String(body.tokenHash),
            familyId: String(body.familyId),
            clientId: String(body.clientId),
            dpopJkt: typeof body.dpopJkt === "string" ? body.dpopJkt : null,
            scope: String(body.scope),
            expiresAtSeconds: Number(body.expiresAtSeconds),
            nowIso,
          });
          return Response.json({ ok: true });
        case "/internal/refresh/rotate":
          return Response.json(
            this.store.rotateRefreshSession({
              oldTokenHash: String(body.oldTokenHash),
              newTokenHash: String(body.newTokenHash),
              clientId: typeof body.clientId === "string" ? body.clientId : null,
              dpopJkt: typeof body.dpopJkt === "string" ? body.dpopJkt : null,
              newExpiresAtSeconds: Number(body.newExpiresAtSeconds),
              nowSeconds,
              nowIso,
            }),
          );
        case "/internal/refresh/check-family":
          return Response.json(
            this.store.isRefreshFamilyActive(
              String(url.searchParams.get("familyId") ?? ""),
              nowSeconds,
            ),
          );
        case "/internal/refresh/revoke-family":
          this.store.revokeRefreshFamily(String(body.familyId), nowIso);
          return Response.json({ ok: true });
        case "/internal/refresh/revoke-by-token":
          return Response.json({
            revoked: this.store.revokeRefreshByTokenHash(String(body.tokenHash), nowIso),
          });
        case "/internal/refresh/revoke-client":
          this.store.revokeRefreshByClient(
            typeof body.clientId === "string" ? body.clientId : null,
            nowIso,
          );
          return Response.json({ ok: true });
        case "/internal/dpop/consume":
          return Response.json({
            consumed: await this.store.consumeDpopJti({
              thumbprint: String(body.thumbprint),
              jti: String(body.jti),
              expiresAtSeconds: Number(body.expiresAtSeconds),
              nowMs,
            }),
          });
        case "/internal/links/provision":
          return await this.store.runLinkOperation(() =>
            this.store.provisionEnvironment(
              {
                ...(body as unknown as Parameters<UserVaultStore["provisionEnvironment"]>[0]),
                linkedAt: nowIso,
                updatedAt: nowIso,
              },
              nowMs,
            ),
          );
        case "/internal/links/upsert":
          this.store.upsertEnvironmentLink({
            ...(body as unknown as VaultEnvironmentLinkRow),
            linkedAt: typeof body.linkedAt === "string" ? body.linkedAt : nowIso,
            updatedAt: nowIso,
          });
          return Response.json({ ok: true });
        case "/internal/links/list":
          return Response.json({ environments: this.store.toClientEnvironmentRecords() });
        case "/internal/links/get":
          return Response.json({
            link: this.store.getActiveEnvironmentLink(
              String(url.searchParams.get("environmentId") ?? ""),
            ),
          });
        case "/internal/links/revoke":
          return await this.store.runLinkOperation(() =>
            this.store.unlinkEnvironment(
              String(body.userId),
              String(body.environmentId),
              nowIso,
              nowMs,
              typeof body.expectedLinkedAt === "string" && body.expectedLinkedAt.length > 0
                ? body.expectedLinkedAt
                : undefined,
            ),
          );
        case "/internal/devices/upsert":
          this.store.upsertMobileDevice({
            ...(body as unknown as Parameters<UserVaultStore["upsertMobileDevice"]>[0]),
            nowIso,
          });
          return Response.json({ ok: true });
        case "/internal/devices/live-activity":
          this.store.registerLiveActivity({
            deviceId: String(body.deviceId),
            activityPushToken: String(body.activityPushToken),
            nowIso,
          });
          return Response.json({ ok: true });
        case "/internal/devices/list":
          return Response.json({ devices: this.store.listMobileDevices() });
        case "/internal/devices/delete":
          this.store.deleteMobileDevice(String(body.deviceId));
          return Response.json({ ok: true });
        case "/internal/devices/prune-token":
          this.store.prunePushToken({
            deviceId: String(body.deviceId),
            token: String(body.token),
            tokenKind: body.tokenKind === "live_activity" ? "live_activity" : "push",
          });
          return Response.json({ ok: true });
        case "/internal/activity/publish":
          return Response.json(
            this.store.publishAgentActivity({
              environmentId: String(body.environmentId),
              threadId: String(body.threadId),
              state: (body.state ?? null) as RelayAgentActivityState | null,
              sealedPush: (body.sealedPush ?? null) as RelaySealedPushEnvelope | null,
              nowIso,
              nowMs,
            }),
          );
        case "/internal/activity/snapshot":
          return Response.json({ aggregate: this.store.buildActivityAggregate(nowIso) });
        case "/internal/notifications/dismiss":
          return Response.json(
            this.store.recordPushDismissal({
              environmentId: String(body.environmentId),
              notificationEpoch: Number(body.notificationEpoch ?? 1),
              notificationId: String(body.notificationId),
              notificationSeq: Number(body.notificationSeq ?? 0),
              ...(typeof body.senderDeviceId === "string"
                ? { senderDeviceId: body.senderDeviceId }
                : {}),
              nowMs,
            }),
          );
        case "/internal/notifications/dismissals":
          return Response.json({ dismissals: this.store.listPushDismissals(nowMs) });
        case "/internal/env-preferences/update":
          return Response.json(
            this.store.updateEnvPreferences({
              environmentId: String(body.environmentId),
              ...(typeof body.holdWebhooksWhileOffline === "boolean"
                ? { holdWebhooksWhileOffline: body.holdWebhooksWhileOffline }
                : {}),
              ...(typeof body.liveActivitiesEnabled === "boolean"
                ? { liveActivitiesEnabled: body.liveActivitiesEnabled }
                : {}),
              ...(typeof body.mintKeyReadinessJson === "string"
                ? { mintKeyReadinessJson: body.mintKeyReadinessJson }
                : {}),
              nowIso,
            }),
          );
        case "/internal/host-requests/create": {
          const created = this.store.createHostRequest({
            requestId: String(body.requestId),
            environmentId: String(body.environmentId),
            environmentPublicKey: String(body.environmentPublicKey),
            hostKeyThumbprint: String(body.hostKeyThumbprint),
            managedTunnelsEnabled: Boolean(body.managedTunnelsEnabled),
            reported: body.reported as RelayHostRequestReported,
            observed: (body.observed ?? null) as RelayHostRequest["observed"],
            expiresAt: String(body.expiresAt),
            nowIso,
          });
          if (created === null) {
            return Response.json({ error: "too_many_host_requests" }, { status: 429 });
          }
          return Response.json(created);
        }
        case "/internal/host-requests/list":
          return Response.json({ requests: this.store.listHostRequests(nowIso) });
        case "/internal/host-requests/poll": {
          const polled = this.store.pollHostRequest({
            requestId: String(body.requestId),
            environmentId: String(body.environmentId),
            environmentPublicKey: String(body.environmentPublicKey),
            nowIso,
          });
          if (!polled.ok) {
            return Response.json(
              { reason: polled.reason },
              { status: polled.reason === "not_found" ? 404 : 400 },
            );
          }
          return Response.json(polled);
        }
        case "/internal/host-requests/approve": {
          const approved = this.store.approveHostRequest({
            requestId: String(body.requestId),
            hostKeyThumbprint: String(body.hostKeyThumbprint),
            challengeJwt: String(body.challengeJwt),
            nowIso,
          });
          if (!approved.ok) {
            return Response.json(approved, {
              status:
                approved.reason === "not_found" ? 404 : approved.reason === "conflict" ? 409 : 400,
            });
          }
          return Response.json(approved.request);
        }
        case "/internal/host-requests/decide": {
          const decided = this.store.decideHostRequestTerminal({
            requestId: String(body.requestId),
            nextStatus: body.nextStatus as "rejected" | "cancelled" | "linked",
            ...(typeof body.environmentId === "string"
              ? { environmentId: body.environmentId }
              : {}),
            ...(typeof body.environmentPublicKey === "string"
              ? { environmentPublicKey: body.environmentPublicKey }
              : {}),
            nowIso,
          });
          if (!decided.ok) {
            return Response.json(decided, {
              status:
                decided.reason === "not_found" ? 404 : decided.reason === "conflict" ? 409 : 400,
            });
          }
          return Response.json(decided.request);
        }
        case "/internal/account/delete":
          await this.store.requestAccountDeletion(String(body.userId), nowIso, nowMs);
          return Response.json({ ok: true });
        default:
          return new Response("Not Found", { status: 404 });
      }
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : "vault_error" },
        { status: error instanceof Error && error.message === "account_deleted" ? 403 : 500 },
      );
    }
  }

  async alarm(): Promise<void> {
    await this.store.runAlarm(Date.now());
  }
}
