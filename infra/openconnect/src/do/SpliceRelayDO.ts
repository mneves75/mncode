import { sha256Hex, timingSafeEqual } from "../crypto.ts";
import type { OpenConnectEnv } from "../types.ts";
import type { VaultSqlStorage } from "./UserVaultDO.ts";

const INTERNAL_HEADER = "x-openconnect-internal";
const SPLICE_TTL_MS = 60_000;

export interface SpliceAllocation {
  readonly spliceId: string;
  readonly hostTokenHash: string;
  readonly clientTokenHash: string;
  readonly expiresAtMs: number;
}

export interface SpliceAttachment {
  readonly spliceId: string;
  readonly role: "host" | "client";
}

export interface SpliceStateLike {
  readonly storage?: {
    readonly sql?: VaultSqlStorage;
  };
  acceptWebSocket?(ws: WebSocket, tags?: string[]): void;
  getWebSockets?(tag?: string): WebSocket[];
  setWebSocketAutoResponse?(pair: WebSocketRequestResponsePair): void;
}

/**
 * Pooled data-plane relay pairing one host socket and one client socket by ephemeral splice ID.
 * Forwards opaque binary/text frames verbatim without inspecting payloads.
 */
export class SpliceRelayCore {
  private readonly state: SpliceStateLike;
  private readonly sql: VaultSqlStorage | null;
  private readonly allocations = new Map<string, SpliceAllocation>();
  private readonly sockets = new Map<string, { host?: WebSocket; client?: WebSocket }>();
  private readonly attachments = new WeakMap<WebSocket, SpliceAttachment>();

  constructor(state: SpliceStateLike) {
    this.state = state;
    this.sql = state.storage?.sql ?? null;
    if (this.sql !== null) {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS splice_allocations (
          splice_id TEXT PRIMARY KEY,
          host_token_hash TEXT NOT NULL,
          client_token_hash TEXT NOT NULL,
          expires_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_splice_allocations_expires
          ON splice_allocations(expires_at_ms);
      `);
    }
    if (
      typeof this.state.setWebSocketAutoResponse === "function" &&
      typeof WebSocketRequestResponsePair !== "undefined"
    ) {
      this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  private readAttachment(ws: WebSocket): SpliceAttachment | null {
    const cached = this.attachments.get(ws);
    if (cached) return cached;
    const fn = (ws as unknown as { deserializeAttachment?: () => unknown }).deserializeAttachment;
    if (typeof fn !== "function") return null;
    const raw = fn.call(ws);
    if (!raw || typeof raw !== "object") return null;
    const candidate = raw as { readonly spliceId?: unknown; readonly role?: unknown };
    if (
      typeof candidate.spliceId !== "string" ||
      (candidate.role !== "host" && candidate.role !== "client")
    ) {
      return null;
    }
    const attachment: SpliceAttachment = {
      spliceId: candidate.spliceId,
      role: candidate.role,
    };
    this.attachments.set(ws, attachment);
    return attachment;
  }

  private writeAttachment(ws: WebSocket, attachment: SpliceAttachment): void {
    this.attachments.set(ws, attachment);
    const fn = (ws as unknown as { serializeAttachment?: (v: unknown) => void })
      .serializeAttachment;
    if (typeof fn === "function") fn.call(ws, attachment);
  }

  private getOrRecoverPair(spliceId: string): { host?: WebSocket; client?: WebSocket } | null {
    const existing = this.sockets.get(spliceId);
    if (existing) return existing;
    if (typeof this.state.getWebSockets !== "function") return null;
    const recovered: { host?: WebSocket; client?: WebSocket } = {};
    let found = false;
    for (const ws of this.state.getWebSockets(`splice:${spliceId}`)) {
      if (ws.readyState === 2 || ws.readyState === 3) continue;
      const att = this.readAttachment(ws);
      if (att && att.spliceId === spliceId) {
        recovered[att.role] = ws;
        found = true;
      }
    }
    if (!found) return null;
    this.sockets.set(spliceId, recovered);
    return recovered;
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, alloc] of this.allocations) {
      if (alloc.expiresAtMs <= nowMs) {
        this.allocations.delete(id);
      }
    }
    if (this.sql !== null) {
      this.sql.exec(`DELETE FROM splice_allocations WHERE expires_at_ms <= ?`, nowMs);
    }
  }

  private getAllocation(spliceId: string, nowMs: number): SpliceAllocation | null {
    const cached = this.allocations.get(spliceId);
    if (cached) {
      if (cached.expiresAtMs <= nowMs) {
        this.allocations.delete(spliceId);
        return null;
      }
      return cached;
    }
    if (this.sql === null) return null;
    const row = this.sql
      .exec(
        `SELECT splice_id, host_token_hash, client_token_hash, expires_at_ms
         FROM splice_allocations
         WHERE splice_id = ? AND expires_at_ms > ?
         LIMIT 1`,
        spliceId,
        nowMs,
      )
      .toArray()[0];
    if (!row) return null;
    const loaded: SpliceAllocation = {
      spliceId: String(row.splice_id),
      hostTokenHash: String(row.host_token_hash),
      clientTokenHash: String(row.client_token_hash),
      expiresAtMs: Number(row.expires_at_ms),
    };
    this.allocations.set(spliceId, loaded);
    return loaded;
  }

  private deleteAllocation(spliceId: string): void {
    this.allocations.delete(spliceId);
    if (this.sql !== null) {
      this.sql.exec(`DELETE FROM splice_allocations WHERE splice_id = ?`, spliceId);
    }
  }

  allocate(input: {
    readonly spliceId: string;
    readonly hostTokenHash: string;
    readonly clientTokenHash: string;
    readonly nowMs: number;
    readonly ttlMs?: number;
  }): SpliceAllocation {
    this.pruneExpired(input.nowMs);
    const allocation: SpliceAllocation = {
      spliceId: input.spliceId,
      hostTokenHash: input.hostTokenHash,
      clientTokenHash: input.clientTokenHash,
      expiresAtMs: input.nowMs + Math.max(1_000, input.ttlMs ?? SPLICE_TTL_MS),
    };
    this.allocations.set(input.spliceId, allocation);
    if (this.sql !== null) {
      this.sql.exec(
        `INSERT OR REPLACE INTO splice_allocations
         (splice_id, host_token_hash, client_token_hash, expires_at_ms)
         VALUES (?, ?, ?, ?)`,
        allocation.spliceId,
        allocation.hostTokenHash,
        allocation.clientTokenHash,
        allocation.expiresAtMs,
      );
    }
    return allocation;
  }

  async verifyAndAttach(input: {
    readonly spliceId: string;
    readonly role: "host" | "client";
    readonly token: string;
    readonly serverWs: WebSocket;
    readonly nowMs: number;
  }): Promise<
    { readonly ok: true } | { readonly ok: false; readonly status: number; readonly error: string }
  > {
    this.pruneExpired(input.nowMs);
    const allocation = this.getAllocation(input.spliceId, input.nowMs);
    if (!allocation) {
      return { ok: false, status: 404, error: "splice_not_found" };
    }
    const presentedHash = await sha256Hex(input.token);
    const expectedHash =
      input.role === "host" ? allocation.hostTokenHash : allocation.clientTokenHash;
    if (!timingSafeEqual(presentedHash, expectedHash)) {
      return { ok: false, status: 401, error: "invalid_splice_token" };
    }

    const pair = this.getOrRecoverPair(input.spliceId) ?? {};
    const existing = pair[input.role];
    if (existing !== undefined && existing !== input.serverWs) {
      try {
        existing.close(1000, "replaced");
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    pair[input.role] = input.serverWs;
    this.sockets.set(input.spliceId, pair);

    const attachment: SpliceAttachment = { spliceId: input.spliceId, role: input.role };
    if (typeof this.state.acceptWebSocket === "function") {
      this.state.acceptWebSocket(input.serverWs, [`splice:${input.spliceId}`, input.role]);
    }
    this.writeAttachment(input.serverWs, attachment);
    if (pair.host !== undefined && pair.client !== undefined) {
      // Both sides paired; consume the one-time allocation immediately.
      this.deleteAllocation(input.spliceId);
    }
    return { ok: true };
  }

  handleMessage(ws: WebSocket, message: string | ArrayBuffer): boolean {
    const attachment = this.readAttachment(ws);
    if (!attachment) return false;
    const pair = this.getOrRecoverPair(attachment.spliceId);
    if (!pair) return false;
    if (pair[attachment.role] !== ws) return false;
    const peer = attachment.role === "host" ? pair.client : pair.host;
    if (!peer || peer.readyState === 2 || peer.readyState === 3) return false;
    peer.send(message);
    return true;
  }

  handleClose(ws: WebSocket): void {
    const attachment = this.readAttachment(ws);
    if (!attachment) return;
    this.attachments.delete(ws);
    const pair = this.getOrRecoverPair(attachment.spliceId);
    if (!pair) return;
    const current = pair[attachment.role];
    // Ignore delayed close only when another live socket has already replaced this role.
    // After hibernation, `ws` may already be closed when `getOrRecoverPair` runs, leaving `current` undefined.
    if (current !== undefined && current !== ws) return;
    const peer = attachment.role === "host" ? pair.client : pair.host;
    this.sockets.delete(attachment.spliceId);
    this.deleteAllocation(attachment.spliceId);
    if (peer) {
      try {
        peer.close(1000, "peer_closed");
      } catch {
        // Ignore peer close errors.
      }
    }
  }
}

export class SpliceRelayDO implements DurableObject {
  private readonly core: SpliceRelayCore;

  constructor(state: DurableObjectState, _env: OpenConnectEnv) {
    this.core = new SpliceRelayCore(state as unknown as SpliceStateLike);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const nowMs = Date.now();
    const isInternal =
      url.hostname === "splice.internal" && request.headers.get(INTERNAL_HEADER) === "1";

    if (url.pathname === "/internal/allocate") {
      if (!isInternal || request.method !== "POST") {
        return new Response("Not Found", { status: 404 });
      }
      const body = (await request.json()) as {
        readonly spliceId: string;
        readonly hostTokenHash: string;
        readonly clientTokenHash: string;
        readonly ttlMs?: number;
      };
      const allocation = this.core.allocate({ ...body, nowMs });
      return Response.json({ ok: true, expiresAtMs: allocation.expiresAtMs });
    }

    const match = /^\/splice\/([^/]+)$/u.exec(url.pathname);
    if (match && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const spliceId = decodeURIComponent(match[1]!);
      const role = url.searchParams.get("role");
      const token = url.searchParams.get("token") ?? "";
      if ((role !== "host" && role !== "client") || token.length === 0) {
        return Response.json({ error: "invalid_splice_request" }, { status: 400 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      const attached = await this.core.verifyAndAttach({
        spliceId,
        role,
        token,
        serverWs: server,
        nowMs,
      });
      if (!attached.ok) {
        try {
          server.close(1008, attached.error);
        } catch {
          // Ignore close errors.
        }
        return Response.json({ error: attached.error }, { status: attached.status });
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    this.core.handleMessage(ws, message);
  }

  webSocketClose(ws: WebSocket): void {
    this.core.handleClose(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.core.handleClose(ws);
  }
}
