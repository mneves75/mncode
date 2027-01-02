import * as NodeBuffer from "node:buffer";

import { verifyDpopProofWebCrypto } from "@t3tools/shared/dpopWebCrypto";
import { hostKeyThumbprint } from "@t3tools/shared/hostRequest";
import { isAllowedOrigin } from "@t3tools/shared/originValidation";
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayHostRequest,
  RelayHostRequestReported,
  RelaySealedPushEnvelope,
} from "@t3tools/contracts/relay";

import { emitSecurityAuditEvent } from "./auditLog.ts";
import {
  decodeJwtUnverifiedPayload,
  randomBase64Url,
  sha256Hex,
  signEd25519Jwt,
  verifyEd25519Jwt,
} from "./crypto.ts";
import { checkRateLimit, clientIpFromRequest, rateLimitExceededResponse } from "./rateLimit.ts";
import { ConnectorHostDO } from "./do/ConnectorHostDO.ts";
import { EnvironmentEdgeDO } from "./do/EnvironmentEdgeDO.ts";
import { SpliceRelayDO } from "./do/SpliceRelayDO.ts";
import { UserVaultDO, type VaultEnvironmentLinkRow } from "./do/UserVaultDO.ts";
import {
  deliverPushJob,
  dispatchPushJobs,
  pruneInvalidPushToken,
  type OpenConnectPushJob,
} from "./push/pushDelivery.ts";
import {
  AuthCore,
  MOBILE_CLIENT_IDS,
  parseAuthorizationHeader,
  REGISTERED_PUBLIC_CLIENT_IDS,
  verifyBoundRequest,
  type WebAuthnVerifier,
} from "./identity/AuthCore.ts";
import {
  getConnectorHostStub,
  getEnvEdgeStub,
  getSpliceRelayStub,
  getUserVaultStub,
  indexDbPrimary,
  indexDbRead,
  resolveDoLocationHint,
  type OpenConnectEnv,
} from "./types.ts";

export {
  ConnectorHostDO,
  EnvironmentEdgeDO,
  EnvironmentEdgeDO as HostRelayDO,
  SpliceRelayDO,
  UserVaultDO,
};

const PRESENCE_READ_TIMEOUT_MS = 350;

const ENDPOINT_KEY_REGEX = /^[0-9a-f]{16}$/u;
const ENVIRONMENT_ID_REGEX = /^[A-Za-z0-9._:-]{1,128}$/u;
const MAX_WEBHOOK_BODY_BYTES = 1_048_576;
const INTERNAL_HEADER = "x-openconnect-internal";
const HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains";

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded || decoded.includes("\0")) return null;
    return decoded;
  } catch {
    return null;
  }
}

function canonicalizeJson(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = canonicalizeJson(entry);
  }
  return out;
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonicalizeJson(a)) === JSON.stringify(canonicalizeJson(b));
}
// Keep in sync with packages/shared/src/relayJwt.ts (omitted import to keep Worker bundle free of jose).
const RELAY_ACTIVITY_PUBLISH_TYP = "t3-env-activity+jwt";
const RELAY_HOST_REQUEST_TYP = "t3-env-host-request+jwt";
const HOST_REQUEST_TTL_SEC = 15 * 60;
const DEFAULT_RELEASE_VERSION = "0.1.15-pr.16076.56";
// RFC 9116: a scanner ignores the file after `Expires`, so renew the date before it passes.
const SECURITY_TXT = `Contact: https://github.com/mneves75/mncode/security/advisories/new
Expires: 2027-12-01T00:00:00.000Z
Preferred-Languages: en, pt
Policy: https://github.com/mneves75/mncode/security/policy
`;

const DEFAULT_APPLE_APP_IDS: ReadonlyArray<string> = [];
const DPOP_EXCHANGE_SCOPES = new Set([
  "environment:connect",
  "environment:status",
  "mobile:registration",
]);

function acceptsHtml(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  for (const rawRange of acceptHeader.split(",")) {
    const parts = rawRange.trim().split(";");
    const mediaType = (parts[0] ?? "").trim().toLowerCase();
    if (mediaType !== "text/html") continue;
    let q = 1;
    let validQ = true;
    for (let i = 1; i < parts.length; i++) {
      const param = parts[i]!.trim();
      const eq = param.indexOf("=");
      if (eq === -1) continue;
      if (param.slice(0, eq).trim().toLowerCase() === "q") {
        const parsed = Number(param.slice(eq + 1).trim());
        if (Number.isNaN(parsed) || parsed < 0 || parsed > 1) {
          validQ = false;
          break;
        }
        q = parsed;
      }
    }
    if (validQ && q > 0) return true;
  }
  return false;
}

function parseEnvSubdomain(hostname: string, envDomain: string): string | null {
  const normalizedHost = hostname.trim().toLowerCase().replace(/\.$/u, "");
  const normalizedBase = envDomain
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/gu, "");
  const suffix = `.${normalizedBase}`;
  if (!normalizedHost.endsWith(suffix)) return null;
  const label = normalizedHost.slice(0, -suffix.length);
  return ENDPOINT_KEY_REGEX.test(label) ? label : null;
}

function buildCorsHeaders(
  request: Request,
  allowedOrigins: ReadonlyArray<string>,
): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || !isAllowedOrigin(origin, allowedOrigins)) {
    return {};
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, dpop, traceparent, x-d1-bookmark",
    "access-control-expose-headers": "www-authenticate, traceparent, x-d1-bookmark",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

function applyHeaders(
  response: Response,
  extra: Record<string, string>,
  isHttps: boolean,
): Response {
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) {
    headers.set(k, v);
  }
  if (!headers.has("x-content-type-options")) {
    headers.set("x-content-type-options", "nosniff");
  }
  if (isHttps && !headers.has("strict-transport-security")) {
    headers.set("strict-transport-security", HSTS_HEADER_VALUE);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
    ...(response.webSocket ? { webSocket: response.webSocket } : {}),
  });
}

function resolveAllowedAppOrigins(env: OpenConnectEnv): ReadonlyArray<string> {
  const issuer = env.OPENCONNECT_RELAY_ORIGIN.replace(/\/+$/u, "");
  const configured = (env.OPENCONNECT_APP_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [issuer, ...configured];
}

export function createOpenConnectFetchHandler(options?: {
  readonly webAuthn?: WebAuthnVerifier;
  readonly fetchImpl?: typeof fetch;
}) {
  return async function handleFetch(
    request: Request,
    env: OpenConnectEnv,
    ctx?: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    // 1. Per-Environment Wildcard Subdomain Origin (`https://<endpointKey>.<envDomain>/*`)
    // Preserves root paths for `/ws`, `/mcp`, `/.well-known/*`, `/guest`, `/api/guest/*`, `/api/assets/*`, `/api/preview/tunnel`.
    const endpointKey = parseEnvSubdomain(url.hostname, env.OPENCONNECT_ENV_DOMAIN);
    if (endpointKey === null) {
      const normalizedEnvDomain = env.OPENCONNECT_ENV_DOMAIN.trim()
        .toLowerCase()
        .replace(/^\.+|\.+$/gu, "");
      if (
        normalizedEnvDomain.length > 0 &&
        url.hostname.toLowerCase().endsWith(`.${normalizedEnvDomain}`)
      ) {
        // Non-16-hex subdomains on the wildcard zone (e.g. standalone apps/tunnels) pass through untouched.
        return (options?.fetchImpl ?? fetch)(request);
      }
    }
    if (endpointKey !== null) {
      if (url.pathname.startsWith("/internal/")) {
        return new Response("Not Found", { status: 404 });
      }
      // Browser CSWSH guard: if a WebSocket upgrade carries a browser `Origin` header,
      // allow only the environment's own origin or configured app origins; native clients omit `Origin`.
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const reqOrigin = request.headers.get("origin");
        if (
          reqOrigin &&
          !isAllowedOrigin(reqOrigin, [url.origin, ...resolveAllowedAppOrigins(env)])
        ) {
          return new Response("Forbidden origin", { status: 403 });
        }
      }
      // Primary D1 lookup so link/unlink transitions are immediately linearizable.
      const db = indexDbPrimary(env);
      const row = await db
        .prepare(`SELECT environment_id FROM endpoints_by_key WHERE endpoint_key = ?`)
        .bind(endpointKey)
        .first<{ environment_id: string }>();
      if (!row) {
        return Response.json({ error: "environment_not_found" }, { status: 404 });
      }
      const edgeStub = getEnvEdgeStub(env, row.environment_id, resolveDoLocationHint(request.cf));
      let forwardedRequest = request;
      if (request.headers.has(INTERNAL_HEADER)) {
        const cleanHeaders = new Headers(request.headers);
        cleanHeaders.delete(INTERNAL_HEADER);
        forwardedRequest = new Request(request, { headers: cleanHeaders });
      }
      return edgeStub.fetch(forwardedRequest);
    }

    const isHttps = url.protocol === "https:";
    const auth = new AuthCore(env, options);
    const cors = buildCorsHeaders(request, auth.allowedAppOrigins);
    const withHeaders = (res: Response, extra: Record<string, string> = cors, https = isHttps) =>
      applyHeaders(res, extra, https);
    const wrap = (res: Response, extra: Record<string, string> = cors) =>
      applyHeaders(res, extra, isHttps);
    const hint = resolveDoLocationHint(request.cf);

    // 2. Control & Identity Origin (`https://relay.<domain>/*`)
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    // Health + security.txt headers
    if (request.method === "GET" && url.pathname === "/health") {
      return wrap(
        Response.json({
          ok: true,
          service: "relay",
          engine: "openconnect-cf",
          version: env.OPENCONNECT_RELEASE_VERSION ?? DEFAULT_RELEASE_VERSION,
          colo: typeof request.cf?.colo === "string" ? request.cf.colo : "local",
        }),
      );
    }

    if (request.method === "GET" && url.pathname === "/.well-known/security.txt") {
      return wrap(
        new Response(SECURITY_TXT, {
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
        {},
      );
    }

    if (request.method === "GET" && url.pathname === "/.well-known/apple-app-site-association") {
      const configuredApps = (env.OPENCONNECT_APPLE_APP_IDS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const apps = configuredApps.length > 0 ? configuredApps : DEFAULT_APPLE_APP_IDS;
      return withHeaders(
        Response.json(
          { webcredentials: { apps } },
          { headers: { "cache-control": "public, max-age=300" } },
        ),
        cors,
      );
    }

    // Identity Plane routes (`/.well-known/*`, `/oauth/*`, `/v1/auth/*`)
    const authResponse = await auth.handleRequest(request);
    if (authResponse !== null) {
      return wrap(authResponse);
    }

    // Environment Uplink WS (`wss://relay.<domain>/v2/uplink/:environmentId`)
    if (url.pathname.startsWith("/v2/uplink/")) {
      const environmentId = safeDecodeSegment(url.pathname.slice("/v2/uplink/".length));
      if (!environmentId || !ENVIRONMENT_ID_REGEX.test(environmentId)) {
        return wrap(new Response("Bad Request", { status: 400 }));
      }
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return wrap(new Response("Upgrade Required", { status: 426 }));
      }
      const rl = checkRateLimit({
        key: `uplink:${clientIpFromRequest(request)}`,
        limit: 30,
        windowMs: 60_000,
      });
      if (!rl.allowed) {
        emitSecurityAuditEvent({
          action: "uplink.connect",
          outcome: "deny",
          status: 429,
          environmentId,
          route: "/v2/uplink",
          reason: "rate_limited",
        });
        return wrap(rateLimitExceededResponse(rl.retryAfterSeconds));
      }
      const edgeStub = getEnvEdgeStub(env, environmentId, hint);
      const forwarded = new Request("https://edge.internal/internal/uplink", request);
      forwarded.headers.set(INTERNAL_HEADER, "1");
      return edgeStub.fetch(forwarded);
    }

    // Content-free Connector Host Uplink WS (`wss://relay.<domain>/v1/connector/uplink?environmentId=...`)
    if (
      url.pathname === "/v1/connector/uplink" &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket"
    ) {
      const environmentId = url.searchParams.get("environmentId")?.trim() ?? "";
      const hostBearer = parseAuthorizationHeader(request);
      if (!environmentId || !hostBearer) {
        return wrap(Response.json({ error: "unauthorized" }, { status: 401 }));
      }
      if (!ENVIRONMENT_ID_REGEX.test(environmentId)) {
        return wrap(new Response("Bad Request", { status: 400 }));
      }
      const rl = checkRateLimit({
        key: `connector_uplink:${clientIpFromRequest(request)}`,
        limit: 30,
        windowMs: 60_000,
      });
      if (!rl.allowed) {
        emitSecurityAuditEvent({
          action: "connector.uplink",
          outcome: "deny",
          status: 429,
          environmentId,
          route: "/v1/connector/uplink",
          reason: "rate_limited",
        });
        return wrap(rateLimitExceededResponse(rl.retryAfterSeconds));
      }
      const edgeStub = getEnvEdgeStub(env, environmentId, hint);
      const verifyRes = await edgeStub.fetch(
        "https://edge.internal/internal/env-credential/verify",
        {
          method: "POST",
          headers: { "content-type": "application/json", [INTERNAL_HEADER]: "1" },
          body: JSON.stringify({ token: hostBearer.token }),
        },
      );
      if (!verifyRes.ok) {
        return wrap(Response.json({ error: "unauthorized" }, { status: 401 }));
      }
      const connectorStub = getConnectorHostStub(env, environmentId, hint);
      if (!connectorStub) {
        return wrap(Response.json({ error: "connector_unavailable" }, { status: 503 }));
      }
      const forwarded = new Request("https://connector.internal/internal/uplink", request);
      forwarded.headers.set(INTERNAL_HEADER, "1");
      return connectorStub.fetch(forwarded);
    }

    // Pooled Data-Plane Splice WS (`wss://relay.<domain>/v1/splice/:spliceId`)
    const spliceMatch = /^\/v1\/splice\/([^/]+)$/u.exec(url.pathname);
    if (spliceMatch && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const spliceId = safeDecodeSegment(spliceMatch[1]!);
      if (!spliceId || !ENVIRONMENT_ID_REGEX.test(spliceId)) {
        return wrap(new Response("Bad Request", { status: 400 }));
      }
      const spliceStub = getSpliceRelayStub(env, spliceId, hint);
      if (!spliceStub) {
        return wrap(Response.json({ error: "splice_unavailable" }, { status: 503 }));
      }
      const target = new URL(`https://splice.internal/splice/${encodeURIComponent(spliceId)}`);
      target.search = url.search;
      const cleanHeaders = new Headers(request.headers);
      cleanHeaders.delete(INTERNAL_HEADER);
      return spliceStub.fetch(
        new Request(target.toString(), {
          method: request.method,
          headers: cleanHeaders,
        }),
      );
    }

    // Automation Webhooks (`/v1/hooks/:endpointKey/:hookId/:token`)
    if (url.pathname.startsWith("/v1/hooks/")) {
      return handleRelayHookForward(request, env, hint);
    }

    // Host-enrollment routes authenticated only by a JWT signed with the host's own Ed25519 key.
    if (url.pathname === "/v1/host-requests" || url.pathname.startsWith("/v1/host-requests/")) {
      const res = await handleHostEnrollmentRequest(request, env, auth, hint);
      return wrap(res);
    }

    // Environment-authenticated routes (agent-activity, hooks/wake, preferences, mint-key-readiness).
    const envServerMatch =
      /^\/v1\/environments\/([^/]+)\/(?:threads\/([^/]+)\/(agent-activity)|(hooks\/wake|link-preferences|live-activity-preference|mint-key-readiness))$/u.exec(
        url.pathname,
      );
    if (request.method === "POST" && envServerMatch) {
      const envId = safeDecodeSegment(envServerMatch[1]!);
      const threadId = envServerMatch[2] ? safeDecodeSegment(envServerMatch[2]) : null;
      if (!envId || !ENVIRONMENT_ID_REGEX.test(envId) || (envServerMatch[2] && !threadId)) {
        return wrap(new Response("Bad Request", { status: 400 }));
      }
      const res = await handleEnvironmentServerRoute(
        request,
        env,
        auth,
        hint,
        envId,
        threadId,
        (envServerMatch[3] ?? envServerMatch[4])!,
        options?.fetchImpl,
      );
      return wrap(res);
    }

    // Protected Resource metadata
    if (request.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource") {
      return withHeaders(
        Response.json(
          {
            resource: auth.issuer,
            authorization_servers: [auth.issuer],
            scopes_supported: ["environment:connect", "environment:status", "mobile:registration"],
            dpop_bound_access_tokens_required: true,
            dpop_signing_alg_values_supported: ["ES256"],
          },
          { headers: { "cache-control": "public, max-age=300" } },
        ),
        cors,
      );
    }

    // Legacy DPoP Token Exchange (`POST /v1/client/dpop-token`) for clients not yet using direct DPoP tokens
    if (request.method === "POST" && url.pathname === "/v1/client/dpop-token") {
      const text = await request.text();
      const params = new URLSearchParams(text);
      const subjectToken = params.get("subject_token") ?? "";
      const clientId = params.has("client_id") ? (params.get("client_id") ?? "") : "t3-web";
      const rawScope = params.get("scope") ?? "environment:connect environment:status";
      const principal = await auth.verifyAccessToken(subjectToken);
      if (!principal || principal.mode !== "openconnect_bearer") {
        return withHeaders(
          Response.json({ code: "auth_invalid", reason: "invalid_bearer" }, { status: 401 }),
          cors,
        );
      }
      if (!REGISTERED_PUBLIC_CLIENT_IDS.has(clientId)) {
        return withHeaders(Response.json({ error: "invalid_client" }, { status: 400 }), cors);
      }
      const requestedScopes = [...new Set(rawScope.split(/\s+/u).filter(Boolean))];
      const principalScopes = new Set(principal.scope);
      const hasInteractiveOpenId = principalScopes.has("openid");
      const hasValidScopes =
        requestedScopes.length > 0 &&
        requestedScopes.every((s) => {
          if (!DPOP_EXCHANGE_SCOPES.has(s)) return false;
          if (s === "mobile:registration") {
            return MOBILE_CLIENT_IDS.has(clientId) && principalScopes.has(s);
          }
          return principalScopes.has(s) || hasInteractiveOpenId;
        });
      if (!hasValidScopes) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const dpopCheck = await verifyDpopAndConsumeReplay(request, env, principal.userId, hint);
      if (!dpopCheck.ok) {
        if (dpopCheck.status === 403) {
          return withHeaders(Response.json({ error: "account_deleted" }, { status: 403 }), cors);
        }
        return withHeaders(
          Response.json(
            { code: "auth_invalid", reason: "invalid_dpop", dpopFailureReason: dpopCheck.code },
            { status: 401 },
          ),
          cors,
        );
      }
      const minted = await auth.mintAccessToken({
        userId: principal.userId,
        clientId,
        scopes: requestedScopes,
        dpopThumbprint: dpopCheck.thumbprint,
      });
      return withHeaders(
        Response.json(
          {
            access_token: minted.token,
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "DPoP",
            expires_in: minted.expiresIn,
            scope: requestedScopes.join(" "),
          },
          { headers: { "cache-control": "no-store" } },
        ),
        cors,
      );
    }

    // Authenticated Relay Client API (`/v1/environments`, `/v1/client/*`, `/v2/client/*`, `/v1/mobile/*`)
    if (
      request.method === "GET" &&
      url.pathname === "/" &&
      !request.headers.has("authorization") &&
      acceptsHtml(request.headers.get("accept"))
    ) {
      return Response.redirect(new URL("/auth/login", url.origin).toString(), 302);
    }

    const bearer = parseAuthorizationHeader(request);
    if (!bearer) {
      return withHeaders(
        Response.json({ code: "auth_invalid", reason: "invalid_bearer" }, { status: 401 }),
        cors,
      );
    }
    const principal = await auth.verifyAccessToken(bearer.token);
    if (!principal) {
      return withHeaders(
        Response.json({ code: "auth_invalid", reason: "invalid_bearer" }, { status: 401 }),
        cors,
      );
    }
    const vault = getUserVaultStub(env, principal.userId, hint);
    const bound = await verifyBoundRequest(request, principal, vault);
    if (!bound.ok) {
      if (bound.status === 403) {
        return withHeaders(Response.json({ error: "account_deleted" }, { status: 403 }), cors);
      }
      return withHeaders(
        Response.json(
          {
            code: bound.code,
            reason: bound.reason,
            ...(bound.dpopFailureReason ? { dpopFailureReason: bound.dpopFailureReason } : {}),
          },
          {
            status: bound.status,
            ...(bound.reason === "invalid_dpop" ? { headers: { "www-authenticate": "DPoP" } } : {}),
          },
        ),
        cors,
      );
    }

    const hasAccountManagementScope = principal.scope.includes("openid");

    // 1-RTT Environment Listing + Optional Live Presence (`GET /v1/environments?includeStatus=1`)
    if (request.method === "GET" && url.pathname === "/v1/environments") {
      if (!hasAccountManagementScope) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const listRes = await vault.fetch("https://vault.internal/internal/links/list");
      const { environments } = (await listRes.json()) as {
        readonly environments: Array<Record<string, unknown>>;
      };
      if (url.searchParams.get("includeStatus") === "1") {
        const nowIso = new Date().toISOString();
        const primaryDb = indexDbPrimary(env);
        const presenceCacheWrites: Array<D1PreparedStatement> = [];
        const enriched = await Promise.all(
          environments.map(async (envRec) => {
            const endpoint = envRec.endpoint as { readonly providerKind?: string } | undefined;
            if (endpoint?.providerKind !== "t3_relay") {
              return envRec;
            }
            const environmentId = String(envRec.environmentId);
            const edgeStub = getEnvEdgeStub(env, environmentId, hint);
            const controller = new AbortController();
            let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
            try {
              const presence = await Promise.race([
                edgeStub
                  .fetch("https://edge.internal/internal/presence", {
                    headers: { [INTERNAL_HEADER]: "1" },
                    signal: controller.signal,
                  })
                  .then(
                    (res) =>
                      res.json() as Promise<{
                        readonly status: "online" | "offline";
                        readonly checkedAt: string;
                        readonly descriptor: Record<string, unknown> | null;
                        readonly lanHints: ReadonlyArray<string>;
                        readonly e2eeSupported?: boolean;
                      }>,
                  ),
                new Promise<never>((_, reject) => {
                  // oxlint-disable-next-line effecttsgo/global-timers -- Worker presence read deadline guard.
                  timeoutHandle = setTimeout(() => {
                    controller.abort();
                    reject(new Error("presence_timeout"));
                  }, PRESENCE_READ_TIMEOUT_MS);
                }),
              ]);
              presenceCacheWrites.push(
                primaryDb
                  .prepare(
                    `INSERT INTO environment_presence_cache (
                      environment_id, status, checked_at, e2ee_supported, lan_hints_json, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(environment_id) DO UPDATE SET
                      status = excluded.status,
                      checked_at = excluded.checked_at,
                      e2ee_supported = excluded.e2ee_supported,
                      lan_hints_json = excluded.lan_hints_json,
                      updated_at = excluded.updated_at
                    WHERE excluded.checked_at >= environment_presence_cache.checked_at`,
                  )
                  .bind(
                    environmentId,
                    presence.status,
                    presence.checkedAt,
                    presence.e2eeSupported ? 1 : 0,
                    JSON.stringify(presence.lanHints ?? []),
                    nowIso,
                  ),
              );
              return {
                ...envRec,
                e2eeSupported: Boolean(envRec.e2eeSupported) || presence.e2eeSupported === true,
                ...(presence.lanHints.length > 0 ? { lanHints: presence.lanHints } : {}),
                liveStatus: {
                  status: presence.status,
                  checkedAt: presence.checkedAt,
                  ...(presence.descriptor ? { descriptor: presence.descriptor } : {}),
                },
              };
            } catch {
              const cached = await indexDbRead(env)
                .prepare(
                  `SELECT status, checked_at, e2ee_supported, lan_hints_json
                   FROM environment_presence_cache
                   WHERE environment_id = ?`,
                )
                .bind(environmentId)
                .first<{
                  readonly status?: string;
                  readonly checked_at?: string;
                  readonly e2ee_supported?: number;
                  readonly lan_hints_json?: string;
                }>()
                .catch(() => null);
              let cachedHints: Array<string> = [];
              if (cached?.lan_hints_json) {
                try {
                  const parsed: unknown = JSON.parse(cached.lan_hints_json);
                  if (Array.isArray(parsed)) {
                    cachedHints = parsed.filter((h): h is string => typeof h === "string");
                  }
                } catch {
                  cachedHints = [];
                }
              }
              return {
                ...envRec,
                e2eeSupported:
                  Boolean(envRec.e2eeSupported) || Number(cached?.e2ee_supported ?? 0) === 1,
                ...(cachedHints.length > 0 ? { lanHints: cachedHints } : {}),
                liveStatus: {
                  status: cached?.status === "online" ? "online" : "offline",
                  checkedAt: cached?.checked_at ?? nowIso,
                  stale: true,
                },
              };
            } finally {
              if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
            }
          }),
        );
        if (presenceCacheWrites.length > 0) {
          const writePromise = primaryDb.batch(presenceCacheWrites).catch(() => undefined);
          if (ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(writePromise);
          } else {
            await writePromise;
          }
        }
        return withHeaders(Response.json({ environments: enriched }), cors);
      }
      return withHeaders(Response.json({ environments }), cors);
    }

    // Create Environment Link Challenge (`POST /v1/client/environment-link-challenges`)
    if (request.method === "POST" && url.pathname === "/v1/client/environment-link-challenges") {
      if (!hasAccountManagementScope) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const body = (await request.json()) as {
        readonly notificationsEnabled: boolean;
        readonly liveActivitiesEnabled: boolean;
        readonly managedTunnelsEnabled: boolean;
      };
      const nowSec = Math.floor(Date.now() / 1_000);
      const exp = nowSec + 5 * 60;
      const challenge = await signEd25519Jwt({
        privateKeyPem: env.OPENCONNECT_SIGNING_PRIVATE_KEY_PEM,
        typ: "t3-link-challenge+jwt",
        payload: {
          kind: "environment_link_challenge",
          iss: auth.issuer,
          aud: auth.issuer,
          sub: principal.userId,
          jti: randomBase64Url(16),
          iat: nowSec,
          exp,
          notificationsEnabled: Boolean(body.notificationsEnabled),
          liveActivitiesEnabled: Boolean(body.liveActivitiesEnabled),
          managedTunnelsEnabled: Boolean(body.managedTunnelsEnabled),
        },
      });
      return withHeaders(
        Response.json(
          { challenge, expiresAt: new Date(exp * 1_000).toISOString() },
          { headers: { "cache-control": "no-store" } },
        ),
        cors,
      );
    }

    // Link Environment (`POST /v1/client/environment-links`) -> Zero Tunnel API Calls, Per-Env Subdomain Origin!
    if (request.method === "POST" && url.pathname === "/v1/client/environment-links") {
      if (!hasAccountManagementScope) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const body = (await request.json()) as {
        readonly proof: string;
        readonly notificationsEnabled: boolean;
        readonly liveActivitiesEnabled: boolean;
        readonly managedTunnelsEnabled: boolean;
        readonly holdWebhooksWhileOffline?: boolean;
        readonly renewOnly?: boolean;
      };
      const unverified = decodeJwtUnverifiedPayload<{
        readonly environmentId?: string;
        readonly environmentPublicKey?: string;
        readonly challenge?: string;
        readonly descriptor?: { readonly label?: string; readonly environmentId?: string };
      }>(body.proof);
      if (!unverified?.environmentId || !unverified.environmentPublicKey || !unverified.challenge) {
        return withHeaders(
          Response.json(
            { code: "environment_link_proof_invalid", reason: "invalid_signature_or_scope" },
            { status: 400 },
          ),
          cors,
        );
      }
      const verifiedProof = await verifyEd25519Jwt<{
        readonly sub?: string;
        readonly environmentId: string;
        readonly environmentPublicKey: string;
        readonly challenge: string;
        readonly scopes?: ReadonlyArray<string>;
        readonly descriptor: { readonly label: string; readonly environmentId: string };
        readonly endpoint?: {
          readonly httpBaseUrl?: string;
          readonly wsBaseUrl?: string;
        };
        readonly origin?: {
          readonly localHttpHost?: string;
          readonly localHttpPort?: number;
        };
      }>({
        publicKeyPem: unverified.environmentPublicKey,
        token: body.proof,
        expectedTyp: "t3-env-link+jwt",
        expectedIssuer: `t3-env:${unverified.environmentId}`,
        expectedAudience: auth.issuer,
      });
      if (
        !verifiedProof ||
        verifiedProof.sub !== verifiedProof.environmentId ||
        !Array.isArray(verifiedProof.scopes) ||
        !verifiedProof.scopes.every((s) => typeof s === "string") ||
        verifiedProof.descriptor.environmentId !== verifiedProof.environmentId
      ) {
        return withHeaders(
          Response.json(
            { code: "environment_link_proof_invalid", reason: "invalid_signature_or_scope" },
            { status: 400 },
          ),
          cors,
        );
      }
      const verifiedChallenge = await verifyEd25519Jwt<{
        readonly kind?: string;
        readonly sub: string;
        readonly notificationsEnabled?: boolean;
        readonly liveActivitiesEnabled?: boolean;
        readonly managedTunnelsEnabled?: boolean;
      }>({
        publicKeyPem: env.OPENCONNECT_SIGNING_PUBLIC_KEY_PEM,
        token: verifiedProof.challenge,
        expectedTyp: "t3-link-challenge+jwt",
        expectedIssuer: auth.issuer,
        expectedAudience: auth.issuer,
      });
      if (
        !verifiedChallenge ||
        verifiedChallenge.kind !== "environment_link_challenge" ||
        verifiedChallenge.sub !== principal.userId
      ) {
        return withHeaders(
          Response.json(
            { code: "environment_link_proof_invalid", reason: "challenge_invalid" },
            { status: 400 },
          ),
          cors,
        );
      }

      const requestedManaged = Boolean(body.managedTunnelsEnabled);
      const requestedNotifications = Boolean(body.notificationsEnabled);
      const requestedLiveActivities = Boolean(body.liveActivitiesEnabled);
      const proofScopes = new Set(verifiedProof.scopes);
      if (
        (requestedManaged &&
          (verifiedChallenge.managedTunnelsEnabled !== true ||
            !proofScopes.has("managed_tunnels"))) ||
        (requestedNotifications && verifiedChallenge.notificationsEnabled !== true) ||
        (requestedLiveActivities && verifiedChallenge.liveActivitiesEnabled !== true) ||
        ((requestedNotifications || requestedLiveActivities) &&
          !proofScopes.has("agent_activity_notifications"))
      ) {
        return withHeaders(
          Response.json(
            { code: "environment_link_proof_invalid", reason: "invalid_signature_or_scope" },
            { status: 400 },
          ),
          cors,
        );
      }

      const managedTunnelsEnabled = requestedManaged;
      const holdWebhooksWhileOffline = Boolean(body.holdWebhooksWhileOffline);
      const environmentCredential = `oc_env_${randomBase64Url(32)}`;
      const endpointKey = managedTunnelsEnabled
        ? (await sha256Hex(`openconnect:${principal.userId}:${verifiedProof.environmentId}`)).slice(
            0,
            16,
          )
        : "";
      const hostname = managedTunnelsEnabled
        ? `${endpointKey}.${env.OPENCONNECT_ENV_DOMAIN.trim().toLowerCase()}`
        : "";
      const manualHttpBase =
        verifiedProof.endpoint?.httpBaseUrl ??
        (verifiedProof.origin?.localHttpHost && verifiedProof.origin?.localHttpPort
          ? `http://${verifiedProof.origin.localHttpHost}:${verifiedProof.origin.localHttpPort}/`
          : "https://manual.invalid/");
      const manualWsBase =
        verifiedProof.endpoint?.wsBaseUrl ??
        (verifiedProof.origin?.localHttpHost && verifiedProof.origin?.localHttpPort
          ? `ws://${verifiedProof.origin.localHttpHost}:${verifiedProof.origin.localHttpPort}/ws`
          : "wss://manual.invalid/ws");
      const endpoint = managedTunnelsEnabled
        ? {
            httpBaseUrl: `https://${hostname}/`,
            wsBaseUrl: `wss://${hostname}/ws`,
            providerKind: "t3_relay" as const,
          }
        : {
            httpBaseUrl: manualHttpBase,
            wsBaseUrl: manualWsBase,
            providerKind: "manual" as const,
          };
      const uplinkUrl = managedTunnelsEnabled
        ? `${auth.issuer.replace(/^https:/u, "wss:")}/v2/uplink/${encodeURIComponent(verifiedProof.environmentId)}`
        : null;

      // Serialize link/unlink and fence revisions inside UserVaultDO.
      const linkRes = await vault.fetch("https://vault.internal/internal/links/provision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          userId: principal.userId,
          environmentId: verifiedProof.environmentId,
          label: verifiedProof.descriptor.label || "mncode Environment",
          environmentPublicKey: verifiedProof.environmentPublicKey,
          endpointKey,
          hostname,
          rawCredential: environmentCredential,
          endpointHttpBaseUrl: endpoint.httpBaseUrl,
          endpointWsBaseUrl: endpoint.wsBaseUrl,
          endpointProviderKind: endpoint.providerKind,
          e2eeSupported: managedTunnelsEnabled,
          notificationsEnabled: body.notificationsEnabled,
          liveActivitiesEnabled: body.liveActivitiesEnabled,
          managedTunnelsEnabled,
          holdWebhooksWhileOffline,
          renewOnly: body.renewOnly === true,
          lanHints: [],
        }),
      });
      if (!linkRes.ok) {
        if (linkRes.status >= 500 && linkRes.status !== 502) {
          return withHeaders(
            Response.json({ error: "environment_link_failed" }, { status: 500 }),
            cors,
            isHttps,
          );
        }
        return withHeaders(linkRes, cors, isHttps);
      }

      emitSecurityAuditEvent({
        action: "environment.link",
        outcome: "allow",
        status: 200,
        userId: principal.userId,
        environmentId: verifiedProof.environmentId,
      });
      return withHeaders(
        Response.json(
          {
            ok: true,
            cloudUserId: principal.userId,
            environmentId: verifiedProof.environmentId,
            endpoint,
            endpointRuntime: managedTunnelsEnabled
              ? {
                  providerKind: "t3_relay",
                  tunnelName: hostname,
                  connectorToken: environmentCredential,
                  uplinkUrl,
                  e2eeSupported: managedTunnelsEnabled,
                }
              : null,
            relayIssuer: auth.issuer,
            environmentCredential,
            cloudMintPublicKey: env.OPENCONNECT_SIGNING_PUBLIC_KEY_PEM,
          },
          { headers: { "cache-control": "no-store" } },
        ),
        cors,
      );
    }

    // Unlink Environment (`DELETE /v1/client/environment-links/:environmentId`)
    if (request.method === "DELETE" && url.pathname.startsWith("/v1/client/environment-links/")) {
      if (!hasAccountManagementScope) {
        return wrap(Response.json({ error: "invalid_scope" }, { status: 403 }));
      }
      const environmentId = safeDecodeSegment(
        url.pathname.slice("/v1/client/environment-links/".length).replace(/\/tunnel$/u, ""),
      );
      if (!environmentId) {
        return wrap(Response.json({ error: "invalid_environment_id" }, { status: 400 }));
      }
      let expectedLinkedAt: string | undefined;
      if (url.searchParams.has("linkedAt")) {
        const trimmed = url.searchParams.get("linkedAt")?.trim() ?? "";
        if (!trimmed) {
          return wrap(Response.json({ error: "invalid_linked_at" }, { status: 400 }));
        }
        expectedLinkedAt = trimmed;
      }
      const revRes = await vault.fetch("https://vault.internal/internal/links/revoke", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          userId: principal.userId,
          environmentId,
          ...(expectedLinkedAt ? { expectedLinkedAt } : {}),
        }),
      });
      if (!revRes.ok && revRes.status >= 500 && revRes.status !== 502) {
        return wrap(Response.json({ error: "environment_unlink_failed" }, { status: 500 }));
      }
      const revBody =
        expectedLinkedAt !== undefined && revRes.ok
          ? ((await revRes
              .clone()
              .json()
              .catch(() => null)) as { readonly ok?: boolean } | null)
          : null;
      emitSecurityAuditEvent({
        action: "environment.unlink",
        outcome: revRes.ok && revBody?.ok !== false ? "allow" : "deny",
        status: revRes.status,
        userId: principal.userId,
        environmentId,
      });
      return wrap(revRes);
    }

    // Host requests management (`GET /v1/client/host-requests`, `POST .../approve|reject`)
    if (request.method === "GET" && url.pathname === "/v1/client/host-requests") {
      if (!hasAccountManagementScope) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const listRes = await vault.fetch("https://vault.internal/internal/host-requests/list");
      return withHeaders(listRes, cors);
    }

    const clientHostReqMatch = /^\/v1\/client\/host-requests\/([^/]+)\/(approve|reject)$/u.exec(
      url.pathname,
    );
    if (request.method === "POST" && clientHostReqMatch) {
      if (!hasAccountManagementScope) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const requestId = safeDecodeSegment(clientHostReqMatch[1]!);
      if (!requestId) {
        return wrap(Response.json({ code: "host_request_invalid" }, { status: 400 }));
      }
      const action = clientHostReqMatch[2] as "approve" | "reject";
      if (action === "reject") {
        const res = await vault.fetch("https://vault.internal/internal/host-requests/decide", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId, nextStatus: "rejected" }),
        });
        emitSecurityAuditEvent({
          action: "host_request.reject",
          outcome: res.ok ? "allow" : "deny",
          status: res.status,
          userId: principal.userId,
        });
        return wrap(await mapHostRequestVaultError(res));
      }
      const body = (await request.json().catch(() => null)) as {
        readonly hostKeyThumbprint?: string;
      } | null;
      const thumbprint =
        typeof body?.hostKeyThumbprint === "string" ? body.hostKeyThumbprint.trim() : "";
      if (!thumbprint) {
        return withHeaders(
          Response.json({ code: "host_request_invalid", reason: "key_mismatch" }, { status: 400 }),
          cors,
        );
      }
      const nowSec = Math.floor(Date.now() / 1_000);
      const challengeJwt = await signEd25519Jwt({
        privateKeyPem: env.OPENCONNECT_SIGNING_PRIVATE_KEY_PEM,
        typ: "t3-link-challenge+jwt",
        payload: {
          kind: "environment_link_challenge",
          iss: auth.issuer,
          aud: auth.issuer,
          sub: principal.userId,
          jti: randomBase64Url(16),
          iat: nowSec,
          exp: nowSec + 5 * 60,
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: true,
        },
      });
      const res = await vault.fetch("https://vault.internal/internal/host-requests/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId, hostKeyThumbprint: thumbprint, challengeJwt }),
      });
      emitSecurityAuditEvent({
        action: "host_request.approve",
        outcome: res.ok ? "allow" : "deny",
        status: res.status,
        userId: principal.userId,
      });
      return wrap(await mapHostRequestVaultError(res));
    }

    // Mobile Devices List (`GET /v2/client/devices` or `GET /v1/client/devices`)
    if (
      request.method === "GET" &&
      (url.pathname === "/v2/client/devices" || url.pathname === "/v1/client/devices")
    ) {
      if (!hasAccountManagementScope) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const listRes = await vault.fetch("https://vault.internal/internal/devices/list");
      if (!listRes.ok && listRes.status >= 500 && listRes.status !== 502) {
        return withHeaders(Response.json({ error: "devices_list_failed" }, { status: 500 }), cors);
      }
      return withHeaders(listRes, cors);
    }

    // DPoP-protected Mobile Registration (`/v1/mobile/devices`, `/v1/mobile/devices/:deviceId`, `/v1/mobile/live-activities`)
    if (url.pathname.startsWith("/v1/mobile/")) {
      if (principal.mode !== "openconnect_dpop" || !principal.proofKeyThumbprint) {
        return withHeaders(
          Response.json(
            { code: "auth_invalid", reason: "invalid_dpop" },
            { status: 401, headers: { "www-authenticate": "DPoP" } },
          ),
          cors,
        );
      }
      if (!principal.scope.includes("mobile:registration")) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }
      const mobileDeviceMatch = /^\/v1\/mobile\/devices\/([^/]+)$/u.exec(url.pathname);
      if (
        (request.method === "PUT" && mobileDeviceMatch) ||
        (request.method === "POST" && url.pathname === "/v1/mobile/devices")
      ) {
        const body = (await request.json().catch(() => null)) as {
          readonly deviceId?: string;
          readonly label?: string;
          readonly platform?: string;
          readonly iosMajorVersion?: number;
          readonly androidApiLevel?: number;
          readonly appVersion?: string;
          readonly bundleId?: string;
          readonly apsEnvironment?: "sandbox" | "production";
          readonly pushToken?: string;
          readonly pushToStartToken?: string;
          readonly preferences?: Record<string, unknown>;
        } | null;
        const pathDeviceId = mobileDeviceMatch?.[1] ? safeDecodeSegment(mobileDeviceMatch[1]) : "";
        if (mobileDeviceMatch?.[1] && !pathDeviceId) {
          return wrap(Response.json({ error: "invalid_device_id" }, { status: 400 }));
        }
        const deviceId =
          pathDeviceId || (typeof body?.deviceId === "string" ? body.deviceId.trim() : "");
        if (
          !body ||
          !deviceId ||
          (pathDeviceId && body.deviceId && body.deviceId !== pathDeviceId) ||
          typeof body.label !== "string" ||
          !body.label.trim() ||
          (body.platform !== "ios" && body.platform !== "android")
        ) {
          return withHeaders(
            Response.json({ error: "invalid_device_payload" }, { status: 400 }),
            cors,
          );
        }
        const prefs = body.preferences ?? {};
        const upsertRes = await vault.fetch("https://vault.internal/internal/devices/upsert", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            deviceId,
            label: body.label.trim(),
            platform: body.platform,
            iosMajorVersion: typeof body.iosMajorVersion === "number" ? body.iosMajorVersion : null,
            androidApiLevel: typeof body.androidApiLevel === "number" ? body.androidApiLevel : null,
            appVersion: typeof body.appVersion === "string" ? body.appVersion : null,
            bundleId: typeof body.bundleId === "string" ? body.bundleId : null,
            apsEnvironment:
              body.apsEnvironment === "sandbox" || body.apsEnvironment === "production"
                ? body.apsEnvironment
                : null,
            pushToken: typeof body.pushToken === "string" ? body.pushToken : null,
            pushToStartToken:
              typeof body.pushToStartToken === "string" ? body.pushToStartToken : null,
            preferencesJson: JSON.stringify({
              notificationsEnabled: Boolean(prefs.notificationsEnabled ?? true),
              notifyOnApproval: Boolean(prefs.notifyOnApproval ?? true),
              notifyOnInput: Boolean(prefs.notifyOnInput ?? true),
              notifyOnCompletion: Boolean(prefs.notifyOnCompletion ?? true),
              notifyOnFailure: Boolean(prefs.notifyOnFailure ?? true),
              liveActivitiesEnabled: Boolean(prefs.liveActivitiesEnabled ?? false),
            }),
          }),
        });
        if (upsertRes.status === 403) {
          return withHeaders(Response.json({ error: "account_deleted" }, { status: 403 }), cors);
        }
        return withHeaders(Response.json({ ok: true }), cors);
      }

      if (request.method === "DELETE" && mobileDeviceMatch) {
        const deviceId = safeDecodeSegment(mobileDeviceMatch[1]!);
        if (!deviceId) {
          return wrap(Response.json({ error: "invalid_device_id" }, { status: 400 }));
        }
        const delRes = await vault.fetch("https://vault.internal/internal/devices/delete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceId }),
        });
        if (delRes.status === 403) {
          return withHeaders(Response.json({ error: "account_deleted" }, { status: 403 }), cors);
        }
        return withHeaders(Response.json({ ok: true }), cors);
      }

      if (
        (request.method === "PUT" || request.method === "POST") &&
        url.pathname === "/v1/mobile/live-activities"
      ) {
        const body = (await request.json().catch(() => null)) as {
          readonly deviceId?: string;
          readonly activityPushToken?: string;
        } | null;
        const deviceId = typeof body?.deviceId === "string" ? body.deviceId.trim() : "";
        const activityPushToken =
          typeof body?.activityPushToken === "string" ? body.activityPushToken.trim() : "";
        if (!deviceId || !activityPushToken) {
          return withHeaders(
            Response.json({ error: "invalid_live_activity_payload" }, { status: 400 }),
            cors,
          );
        }
        const laRes = await vault.fetch("https://vault.internal/internal/devices/live-activity", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceId, activityPushToken }),
        });
        if (laRes.status === 403) {
          return withHeaders(Response.json({ error: "account_deleted" }, { status: 403 }), cors);
        }
        return withHeaders(Response.json({ ok: true }), cors);
      }

      if (request.method === "GET" && url.pathname === "/v1/mobile/agent-activity") {
        const snapRes = await vault.fetch("https://vault.internal/internal/activity/snapshot");
        return withHeaders(snapRes, cors);
      }

      if (request.method === "GET" && url.pathname === "/v1/mobile/notifications/dismissals") {
        const listRes = await vault.fetch(
          "https://vault.internal/internal/notifications/dismissals",
        );
        return withHeaders(listRes, cors);
      }

      if (request.method === "POST" && url.pathname === "/v1/mobile/notifications/dismiss") {
        const body = (await request.json().catch(() => null)) as {
          readonly environmentId?: string;
          readonly notificationEpoch?: number;
          readonly notificationId?: string;
          readonly notificationSeq?: number;
          readonly deviceId?: string;
        } | null;
        if (
          !body ||
          typeof body.environmentId !== "string" ||
          !body.environmentId.trim() ||
          typeof body.notificationId !== "string" ||
          !body.notificationId.trim() ||
          typeof body.notificationEpoch !== "number" ||
          typeof body.notificationSeq !== "number"
        ) {
          return withHeaders(
            Response.json({ error: "invalid_dismiss_payload" }, { status: 400 }),
            cors,
          );
        }
        const dismissRes = await vault.fetch(
          "https://vault.internal/internal/notifications/dismiss",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              environmentId: body.environmentId.trim(),
              notificationEpoch: Math.trunc(body.notificationEpoch),
              notificationId: body.notificationId.trim(),
              notificationSeq: Math.trunc(body.notificationSeq),
              ...(typeof body.deviceId === "string" && body.deviceId.trim().length > 0
                ? { senderDeviceId: body.deviceId.trim() }
                : {}),
            }),
          },
        );
        if (dismissRes.status === 403) {
          return withHeaders(Response.json({ error: "account_deleted" }, { status: 403 }), cors);
        }
        const { siblingDevices } = (await dismissRes.json()) as {
          readonly siblingDevices: ReadonlyArray<{
            readonly deviceId: string;
            readonly platform: "ios" | "android";
            readonly bundleId: string | null;
            readonly apsEnvironment: "sandbox" | "production" | null;
            readonly pushToken: string | null;
          }>;
        };
        const dismissJobs: Array<OpenConnectPushJob> = siblingDevices
          .filter((d) => d.pushToken !== null)
          .map((d) => ({
            userId: principal.userId,
            deviceId: d.deviceId,
            platform: d.platform,
            kind: "dismiss" as const,
            token: d.pushToken!,
            bundleId: d.bundleId,
            apsEnvironment: d.apsEnvironment,
            environmentId: body.environmentId!.trim(),
            notificationEpoch: Math.trunc(body.notificationEpoch!),
            notificationId: body.notificationId!.trim(),
            notificationSeq: Math.trunc(body.notificationSeq!),
          }));
        await dispatchPushJobs(env, dismissJobs, options?.fetchImpl);
        return withHeaders(Response.json({ ok: true }), cors);
      }
    }

    // Content-free wake signal (`POST /v1/environments/:id/wake`)
    const wakeMatch = /^\/v1\/environments\/([^/]+)\/wake$/u.exec(url.pathname);
    if (request.method === "POST" && wakeMatch) {
      const environmentId = safeDecodeSegment(wakeMatch[1]!);
      if (!environmentId) {
        return wrap(new Response("Bad Request", { status: 400 }));
      }
      const linkRes = await vault.fetch(
        `https://vault.internal/internal/links/get?environmentId=${encodeURIComponent(environmentId)}`,
      );
      const { link } = (await linkRes.json()) as { readonly link: VaultEnvironmentLinkRow | null };
      if (!link) {
        return withHeaders(
          Response.json({ error: "environment_link_not_found" }, { status: 403 }),
          cors,
        );
      }
      const connectorStub = getConnectorHostStub(env, environmentId, hint);
      if (!connectorStub) {
        return withHeaders(
          Response.json({ error: "connector_unavailable" }, { status: 503 }),
          cors,
        );
      }
      const body = (await request.json().catch(() => ({}))) as { readonly reason?: string };
      const wakeRes = await connectorStub.fetch("https://connector.internal/internal/wake", {
        method: "POST",
        headers: { "content-type": "application/json", [INTERNAL_HEADER]: "1" },
        body: JSON.stringify({
          environmentId,
          reason:
            typeof body.reason === "string" && body.reason.trim()
              ? body.reason.trim()
              : "client_request",
          requestedAt: new Date().toISOString(),
        }),
      });
      return withHeaders(Response.json(await wakeRes.json(), { status: wakeRes.status }), cors);
    }

    // DPoP-protected Environment Status & Connect (`/v1/environments/:id/status` & `/connect`)
    const envOpMatch = /^\/v1\/environments\/([^/]+)\/(status|connect)$/u.exec(url.pathname);
    if (request.method === "POST" && envOpMatch) {
      const environmentId = safeDecodeSegment(envOpMatch[1]!);
      if (!environmentId) {
        return wrap(new Response("Bad Request", { status: 400 }));
      }
      const op = envOpMatch[2] as "status" | "connect";
      if (principal.mode !== "openconnect_dpop" || !principal.proofKeyThumbprint) {
        return withHeaders(
          Response.json(
            { code: "auth_invalid", reason: "invalid_dpop" },
            { status: 401, headers: { "www-authenticate": "DPoP" } },
          ),
          cors,
        );
      }

      const linkRes = await vault.fetch(
        `https://vault.internal/internal/links/get?environmentId=${encodeURIComponent(environmentId)}`,
      );
      const { link } = (await linkRes.json()) as { readonly link: VaultEnvironmentLinkRow | null };
      if (!link) {
        return withHeaders(
          Response.json(
            { code: "environment_connect_not_authorized", reason: "environment_link_not_found" },
            { status: 403 },
          ),
          cors,
        );
      }

      const edgeStub = getEnvEdgeStub(env, environmentId, hint);
      if (op === "status") {
        if (!principal.scope.includes("environment:status")) {
          return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
        }
        if (link.endpointProviderKind !== "t3_relay" || !link.managedTunnelsEnabled) {
          return withHeaders(
            Response.json(
              { code: "environment_status_unsupported", reason: "manual_environment_link" },
              { status: 400 },
            ),
            cors,
          );
        }
        const presenceRes = await edgeStub.fetch("https://edge.internal/internal/presence", {
          headers: { [INTERNAL_HEADER]: "1" },
        });
        const presence = (await presenceRes.json()) as {
          readonly status: "online" | "offline";
          readonly checkedAt: string;
          readonly descriptor: Record<string, unknown> | null;
        };
        return withHeaders(
          Response.json({
            environmentId,
            endpoint: {
              httpBaseUrl: link.endpointHttpBaseUrl,
              wsBaseUrl: link.endpointWsBaseUrl,
              providerKind: link.endpointProviderKind,
            },
            status: presence.status,
            checkedAt: presence.checkedAt,
            ...(presence.descriptor ? { descriptor: presence.descriptor } : {}),
          }),
          cors,
        );
      }

      if (!principal.scope.includes("environment:connect")) {
        return withHeaders(Response.json({ error: "invalid_scope" }, { status: 403 }), cors);
      }

      if (link.endpointProviderKind !== "t3_relay" || !link.endpointKey) {
        return withHeaders(
          Response.json({ code: "environment_endpoint_unavailable" }, { status: 502 }),
          cors,
        );
      }

      // `connect`: mint relay-signed request proof and forward to environment over `EnvironmentEdgeDO` uplink
      const nowSec = Math.floor(Date.now() / 1_000);
      const nonce = randomBase64Url(16);
      const reqBody = (await request.json().catch(() => ({}))) as {
        readonly deviceId?: string;
        readonly clientProofKeyThumbprint?: string;
        readonly clientKeyThumbprint?: string;
      };
      if (
        (reqBody.clientProofKeyThumbprint !== undefined &&
          reqBody.clientProofKeyThumbprint !== principal.proofKeyThumbprint) ||
        (reqBody.clientKeyThumbprint !== undefined &&
          reqBody.clientKeyThumbprint !== principal.proofKeyThumbprint)
      ) {
        return withHeaders(
          Response.json(
            {
              code: "auth_invalid",
              reason: "invalid_dpop",
              dpopFailureReason: "key_mismatch",
            },
            { status: 401, headers: { "www-authenticate": "DPoP" } },
          ),
          cors,
        );
      }
      const requestedThumbprint = principal.proofKeyThumbprint;
      const proof = await signEd25519Jwt({
        privateKeyPem: env.OPENCONNECT_SIGNING_PRIVATE_KEY_PEM,
        typ: "t3-cloud-mint+jwt",
        payload: {
          iss: auth.issuer,
          aud: `t3-env:${environmentId}`,
          sub: principal.userId,
          jti: randomBase64Url(16),
          iat: nowSec,
          exp: nowSec + 120,
          environmentId,
          clientProofKeyThumbprint: requestedThumbprint,
          cnf: { jkt: requestedThumbprint },
          ...(reqBody.deviceId ? { deviceId: reqBody.deviceId } : {}),
          nonce,
          scope: ["environment:connect"],
        },
      });
      const mintRes = await edgeStub.fetch(
        new Request(
          `https://${link.endpointKey}.${env.OPENCONNECT_ENV_DOMAIN}/api/t3-connect/mint-credential`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ proof }),
          },
        ),
      );
      if (!mintRes.ok) {
        return withHeaders(
          Response.json(
            { code: "environment_endpoint_unavailable", endpointStatus: mintRes.status },
            { status: 502 },
          ),
          cors,
        );
      }
      const minted = (await mintRes.json()) as {
        readonly credential: string;
        readonly expiresAt: string;
        readonly proof: string;
      };
      const verifiedMintResp = await verifyEd25519Jwt<{
        readonly environmentId: string;
        readonly requestNonce: string;
        readonly clientProofKeyThumbprint: string;
        readonly credential: string;
      }>({
        publicKeyPem: link.environmentPublicKey,
        token: minted.proof,
        expectedTyp: "t3-env-mint+jwt",
        expectedIssuer: `t3-env:${environmentId}`,
        expectedAudience: auth.issuer,
      });
      if (
        !verifiedMintResp ||
        verifiedMintResp.environmentId !== environmentId ||
        verifiedMintResp.requestNonce !== nonce ||
        verifiedMintResp.clientProofKeyThumbprint !== requestedThumbprint ||
        verifiedMintResp.credential !== minted.credential
      ) {
        return withHeaders(
          Response.json({ code: "environment_endpoint_unavailable" }, { status: 502 }),
          cors,
        );
      }
      return withHeaders(
        Response.json(
          {
            environmentId,
            endpoint: {
              httpBaseUrl: link.endpointHttpBaseUrl,
              wsBaseUrl: link.endpointWsBaseUrl,
              providerKind: link.endpointProviderKind,
            },
            credential: minted.credential,
            expiresAt: minted.expiresAt,
          },
          { headers: { "cache-control": "no-store" } },
        ),
        cors,
      );
    }

    return withHeaders(new Response("Not Found", { status: 404 }), cors);
  };
}

async function verifyDpopAndConsumeReplay(
  request: Request,
  env: OpenConnectEnv,
  userId: string,
  hint: ReturnType<typeof resolveDoLocationHint>,
  expectedThumbprint?: string,
  expectedAccessToken?: string,
): Promise<
  | { readonly ok: true; readonly thumbprint: string }
  | { readonly ok: false; readonly status: 401 | 403; readonly code: string }
> {
  const nowSec = Math.floor(Date.now() / 1_000);
  const verified = await verifyDpopProofWebCrypto({
    proof: request.headers.get("dpop"),
    method: request.method,
    url: request.url,
    nowEpochSeconds: nowSec,
    ...(expectedThumbprint ? { expectedThumbprint } : {}),
    ...(expectedAccessToken ? { expectedAccessToken } : {}),
  });
  if (!verified.ok) {
    return { ok: false, status: 401, code: verified.code };
  }
  const vault = getUserVaultStub(env, userId, hint);
  const consumeRes = await vault.fetch("https://vault.internal/internal/dpop/consume", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      thumbprint: verified.thumbprint,
      jti: verified.jti,
      expiresAtSeconds: verified.iat + 301,
    }),
  });
  if (consumeRes.status === 403) {
    return { ok: false, status: 403, code: "account_deleted" };
  }
  const { consumed } = (await consumeRes.json()) as { readonly consumed: boolean };
  if (!consumed) {
    return { ok: false, status: 401, code: "replay" };
  }
  return { ok: true, thumbprint: verified.thumbprint };
}

async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false }> {
  if (request.method === "GET" || request.method === "HEAD" || !request.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const parsed = Number(declared);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false };
    }
  }
  const reader = request.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

async function handleRelayHookForward(
  request: Request,
  env: OpenConnectEnv,
  hint: ReturnType<typeof resolveDoLocationHint>,
): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname.split("/");
  if (segments.length !== 6) {
    return Response.json({ error: "hook_not_found" }, { status: 404 });
  }
  const [, , , endpointKey, rawHookId, rawToken] = segments;
  if (!endpointKey || !ENDPOINT_KEY_REGEX.test(endpointKey) || !rawHookId || !rawToken) {
    return Response.json({ error: "hook_not_found" }, { status: 404 });
  }
  const boundedBody = await readBoundedBody(request, MAX_WEBHOOK_BODY_BYTES);
  if (!boundedBody.ok) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  const db = indexDbRead(env);
  const row = await db
    .prepare(`SELECT environment_id, hostname FROM endpoints_by_key WHERE endpoint_key = ?`)
    .bind(endpointKey)
    .first<{ environment_id: string; hostname: string }>();
  if (!row) {
    return Response.json({ error: "hook_not_found" }, { status: 404 });
  }

  const edgeStub = getEnvEdgeStub(env, row.environment_id, hint);
  const targetPath = `/api/hooks/${rawHookId}/${rawToken}${url.search}`;
  const bodyBytes = boundedBody.bytes;
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => {
    const lower = k.toLowerCase();
    if (
      lower !== "host" &&
      lower !== "cookie" &&
      lower !== INTERNAL_HEADER &&
      !lower.startsWith("cf-") &&
      !lower.startsWith("x-forwarded-")
    ) {
      headers[lower] = v;
    }
  });
  const deliveryId = randomBase64Url(16);
  headers["x-t3-relay-delivery-id"] = deliveryId;
  headers["x-t3-relay-received-at"] = new Date().toISOString();

  const forwarded = await edgeStub.fetch(
    new Request(`https://${row.hostname}${targetPath}`, {
      method: request.method,
      headers,
      body:
        request.method === "GET" || request.method === "HEAD"
          ? null
          : (bodyBytes.buffer.slice(
              bodyBytes.byteOffset,
              bodyBytes.byteOffset + bodyBytes.byteLength,
            ) as ArrayBuffer),
    }),
  );
  if (
    forwarded.status === 530 ||
    forwarded.status === 502 ||
    forwarded.status === 503 ||
    forwarded.status === 504
  ) {
    const holdRes = await edgeStub.fetch("https://edge.internal/internal/hooks/hold", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [INTERNAL_HEADER]: "1",
      },
      body: JSON.stringify({
        id: deliveryId,
        endpointKey,
        method: request.method,
        pathWithSearch: targetPath,
        headers,
        bodyBase64: NodeBuffer.Buffer.from(bodyBytes).toString("base64"),
      }),
    });
    const holdData = (await holdRes.json().catch(() => ({ stored: false }))) as {
      readonly stored?: boolean;
    };
    if (!holdRes.ok || !holdData.stored) {
      return Response.json(
        { ok: false, error: "environment_offline" },
        {
          status: 503,
          headers: {
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox; default-src 'none'",
          },
        },
      );
    }
    return Response.json(
      { ok: true, held: true, deliveryId },
      {
        status: 202,
        headers: {
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox; default-src 'none'",
        },
      },
    );
  }
  return new Response(forwarded.body, {
    status: forwarded.status,
    headers: {
      "content-type": forwarded.headers.get("content-type") ?? "application/json",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
    },
  });
}

async function mapHostRequestVaultError(res: Response): Promise<Response> {
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as {
    readonly reason?: string;
    readonly status?: string;
  };
  if (res.status === 404 || body.reason === "not_found") {
    return Response.json(
      { code: "host_request_not_found", traceId: "openconnect" },
      { status: 404 },
    );
  }
  if (res.status === 409 || body.reason === "conflict") {
    return Response.json(
      {
        code: "host_request_conflict",
        status: body.status ?? "expired",
        traceId: "openconnect",
      },
      { status: 409 },
    );
  }
  return Response.json(
    {
      code: "host_request_invalid",
      reason: body.reason === "key_mismatch" ? "key_mismatch" : "invalid_proof",
      traceId: "openconnect",
    },
    { status: res.status >= 400 && res.status < 500 ? res.status : 400 },
  );
}

interface VerifiedPushDevice {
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

function shouldNotifyDeviceForPhase(device: VerifiedPushDevice, phase: string): boolean {
  if (!device.notificationsEnabled || !device.pushToken) return false;
  switch (phase) {
    case "waiting_for_approval":
      return device.notifyOnApproval;
    case "waiting_for_input":
      return device.notifyOnInput;
    case "completed":
      return device.notifyOnCompletion;
    case "failed":
      return device.notifyOnFailure;
    default:
      return false;
  }
}

async function handleEnvironmentServerRoute(
  request: Request,
  env: OpenConnectEnv,
  auth: AuthCore,
  hint: ReturnType<typeof resolveDoLocationHint>,
  environmentId: string,
  threadId: string | null,
  action: string,
  fetchImpl?: typeof fetch,
): Promise<Response> {
  const bearer = parseAuthorizationHeader(request);
  if (!bearer) {
    return Response.json(
      { code: "auth_invalid", reason: "missing_bearer", traceId: "openconnect" },
      { status: 401 },
    );
  }
  const rl = checkRateLimit({
    key: `env_server:${clientIpFromRequest(request)}`,
    limit: 60,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    emitSecurityAuditEvent({
      action: "env.server_route",
      outcome: "deny",
      status: 429,
      environmentId,
      route: `/v1/environments/${action}`,
      reason: "rate_limited",
    });
    return rateLimitExceededResponse(rl.retryAfterSeconds);
  }
  const edgeStub = getEnvEdgeStub(env, environmentId, hint);
  const verifyRes = await edgeStub.fetch("https://edge.internal/internal/env-credential/verify", {
    method: "POST",
    headers: { "content-type": "application/json", [INTERNAL_HEADER]: "1" },
    body: JSON.stringify({ token: bearer.token }),
  });
  if (!verifyRes.ok) {
    return Response.json(
      { code: "auth_invalid", reason: "not_authorized", traceId: "openconnect" },
      { status: 401 },
    );
  }
  const verifiedEnv = (await verifyRes.json()) as {
    readonly environmentId: string;
    readonly environmentPublicKey: string;
    readonly userIds: ReadonlyArray<string>;
  };

  if (action === "hooks/wake") {
    const wakeRes = await edgeStub.fetch("https://edge.internal/internal/hooks/wake", {
      method: "POST",
      headers: { [INTERNAL_HEADER]: "1" },
    });
    const wakeBody = (await wakeRes.json().catch(() => ({ pending: 0 }))) as {
      readonly pending?: number | boolean;
    };
    const pending =
      typeof wakeBody.pending === "boolean" ? wakeBody.pending : Number(wakeBody.pending ?? 0) > 0;
    return Response.json({ pending });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (action === "link-preferences") {
    const holdWebhooksWhileOffline = Boolean(body.holdWebhooksWhileOffline);
    await Promise.all(
      verifiedEnv.userIds.map((userId) =>
        getUserVaultStub(env, userId, hint).fetch(
          "https://vault.internal/internal/env-preferences/update",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ environmentId, holdWebhooksWhileOffline }),
          },
        ),
      ),
    );
    return Response.json({ holdWebhooksWhileOffline });
  }

  if (action === "live-activity-preference") {
    const cloudUserId = typeof body.cloudUserId === "string" ? body.cloudUserId : "";
    const liveActivitiesEnabled = Boolean(body.liveActivitiesEnabled);
    if (!cloudUserId || !verifiedEnv.userIds.includes(cloudUserId)) {
      return Response.json(
        { code: "auth_invalid", reason: "not_authorized", traceId: "openconnect" },
        { status: 403 },
      );
    }
    await getUserVaultStub(env, cloudUserId, hint).fetch(
      "https://vault.internal/internal/env-preferences/update",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ environmentId, liveActivitiesEnabled }),
      },
    );
    return Response.json({ ok: true });
  }

  if (action === "mint-key-readiness") {
    await Promise.all(
      verifiedEnv.userIds.map((userId) =>
        getUserVaultStub(env, userId, hint).fetch(
          "https://vault.internal/internal/env-preferences/update",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              environmentId,
              mintKeyReadinessJson: JSON.stringify(body),
            }),
          },
        ),
      ),
    );
    return Response.json({ manifests: [] });
  }

  if (action === "agent-activity" && threadId !== null) {
    const proof = typeof body.proof === "string" ? body.proof.trim() : "";
    const state = (body.state ?? null) as RelayAgentActivityState | null;
    const sealedPush = (body.sealedPush ?? null) as RelaySealedPushEnvelope | null;
    if (!proof) {
      return Response.json(
        {
          code: "agent_activity_proof_invalid",
          reason: "invalid_signature_or_payload",
          traceId: "openconnect",
        },
        { status: 400 },
      );
    }
    const verifiedProof = await verifyEd25519Jwt<{
      readonly jti: string;
      readonly exp: number;
      readonly environmentId: string;
      readonly threadId: string;
      readonly state: RelayAgentActivityState | null;
      readonly sealedPush?: RelaySealedPushEnvelope;
    }>({
      publicKeyPem: verifiedEnv.environmentPublicKey,
      token: proof,
      expectedTyp: RELAY_ACTIVITY_PUBLISH_TYP,
      expectedIssuer: `t3-env:${environmentId}`,
      expectedAudience: auth.issuer,
    });
    if (
      !verifiedProof ||
      verifiedProof.environmentId !== environmentId ||
      verifiedProof.threadId !== threadId ||
      !stableJsonEqual(verifiedProof.state ?? null, state)
    ) {
      return Response.json(
        {
          code: "agent_activity_proof_invalid",
          reason: "invalid_signature_or_payload",
          traceId: "openconnect",
        },
        { status: 400 },
      );
    }
    const effectiveSealed = verifiedProof.sealedPush ?? sealedPush;
    const jobs: Array<OpenConnectPushJob> = [];
    for (const userId of verifiedEnv.userIds) {
      const vault = getUserVaultStub(env, userId, hint);
      const replayRes = await vault.fetch("https://vault.internal/internal/dpop/consume", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          thumbprint: `env-activity:${environmentId}`,
          jti: verifiedProof.jti,
          expiresAtSeconds: verifiedProof.exp + 60,
        }),
      });
      if (!replayRes.ok) continue;
      const { consumed } = (await replayRes.json()) as { readonly consumed: boolean };
      if (!consumed) {
        return Response.json(
          {
            code: "agent_activity_proof_invalid",
            reason: "replayed_nonce",
            traceId: "openconnect",
          },
          { status: 400 },
        );
      }
      const pubRes = await vault.fetch("https://vault.internal/internal/activity/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          environmentId,
          threadId,
          state,
          sealedPush: effectiveSealed,
        }),
      });
      if (!pubRes.ok) continue;
      const published = (await pubRes.json()) as {
        readonly aggregate: RelayAgentActivityAggregateState | null;
        readonly devices: ReadonlyArray<VerifiedPushDevice>;
        readonly shouldNotify: boolean;
        readonly notificationEpoch: number;
        readonly notificationSeq: number;
      };
      for (const device of published.devices) {
        if (
          published.shouldNotify &&
          state !== null &&
          shouldNotifyDeviceForPhase(device, state.phase)
        ) {
          jobs.push({
            userId,
            deviceId: device.deviceId,
            platform: device.platform,
            kind: "push_notification",
            token: device.pushToken!,
            bundleId: device.bundleId,
            apsEnvironment: device.apsEnvironment,
            environmentId,
            threadId,
            deepLink: state.deepLink,
            notificationEpoch: published.notificationEpoch,
            notificationId: threadId,
            notificationSeq: published.notificationSeq,
            title: state.threadTitle,
            body: state.detail ? `${state.headline}: ${state.detail}` : state.headline,
            ...(state.botId ? { botId: state.botId } : {}),
            ...(state.botHandle ? { botHandle: state.botHandle } : {}),
            ...(state.botAvatarUrl ? { botAvatarUrl: state.botAvatarUrl } : {}),
            sealedPush: effectiveSealed,
          });
        }
        if (device.platform === "ios" && device.liveActivitiesEnabled) {
          for (const laToken of device.liveActivityTokens) {
            jobs.push({
              userId,
              deviceId: device.deviceId,
              platform: "ios",
              kind: published.aggregate === null ? "live_activity_end" : "live_activity_update",
              token: laToken,
              bundleId: device.bundleId,
              apsEnvironment: device.apsEnvironment,
              environmentId,
              threadId,
              aggregate: published.aggregate,
            });
          }
        }
      }
    }
    const deliveries = await dispatchPushJobs(env, jobs, fetchImpl);
    return Response.json({ ok: true, deliveries });
  }

  return new Response("Not Found", { status: 404 });
}

async function handleHostEnrollmentRequest(
  request: Request,
  env: OpenConnectEnv,
  auth: AuthCore,
  hint: ReturnType<typeof resolveDoLocationHint>,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const url = new URL(request.url);
  const body = (await request.json().catch(() => null)) as { readonly proof?: string } | null;
  const proof = typeof body?.proof === "string" ? body.proof.trim() : "";
  if (!proof) {
    return Response.json(
      { code: "host_request_invalid", reason: "invalid_proof", traceId: "openconnect" },
      { status: 400 },
    );
  }
  const unverified = decodeJwtUnverifiedPayload<{
    readonly environmentId?: string;
    readonly environmentPublicKey?: string;
  }>(proof);
  if (!unverified?.environmentId || !unverified.environmentPublicKey) {
    return Response.json(
      { code: "host_request_invalid", reason: "invalid_proof", traceId: "openconnect" },
      { status: 400 },
    );
  }

  const db = indexDbPrimary(env);

  if (url.pathname === "/v1/host-requests") {
    const rl = checkRateLimit({
      key: `host_req:${clientIpFromRequest(request)}`,
      limit: 10,
      windowMs: 60_000,
    });
    if (!rl.allowed) {
      emitSecurityAuditEvent({
        action: "host_request.create",
        outcome: "deny",
        status: 429,
        route: "/v1/host-requests",
        reason: "rate_limited",
      });
      return rateLimitExceededResponse(rl.retryAfterSeconds);
    }
    const verified = await verifyEd25519Jwt<{
      readonly action?: string;
      readonly environmentId: string;
      readonly environmentPublicKey: string;
      readonly address?: string;
      readonly managedTunnelsEnabled?: boolean;
      readonly reported?: RelayHostRequestReported;
    }>({
      publicKeyPem: unverified.environmentPublicKey,
      token: proof,
      expectedTyp: RELAY_HOST_REQUEST_TYP,
      expectedIssuer: `t3-env:${unverified.environmentId}`,
      expectedAudience: auth.issuer,
    });
    if (
      !verified ||
      verified.action !== "create" ||
      typeof verified.address !== "string" ||
      !verified.address.includes("@") ||
      !verified.reported
    ) {
      return Response.json(
        { code: "host_request_invalid", reason: "invalid_proof", traceId: "openconnect" },
        { status: 400 },
      );
    }
    const emailHash = await sha256Hex(verified.address.trim().toLowerCase());
    const userRow = await db
      .prepare(`SELECT user_id FROM users_by_email WHERE email_hash = ?`)
      .bind(emailHash)
      .first<{ user_id: string }>();
    const requestId = `hr_${randomBase64Url(18)}`;
    const expiresAt = new Date(Date.now() + HOST_REQUEST_TTL_SEC * 1_000).toISOString();
    if (!userRow) {
      // Do not leak account existence; return an inert pending view that will naturally expire.
      return Response.json({ requestId, status: "pending", expiresAt, challenge: null });
    }
    const thumbprint = hostKeyThumbprint(verified.environmentPublicKey);
    if (!thumbprint) {
      return Response.json(
        { code: "host_request_invalid", reason: "invalid_proof", traceId: "openconnect" },
        { status: 400 },
      );
    }
    const cf = (request as { cf?: { country?: string; city?: string; asOrganization?: string } })
      .cf;
    const observed = cf
      ? {
          country: typeof cf.country === "string" ? cf.country : null,
          city: typeof cf.city === "string" ? cf.city : null,
          asOrganization: typeof cf.asOrganization === "string" ? cf.asOrganization : null,
        }
      : null;
    await db
      .prepare(
        `INSERT INTO host_request_routing (request_id, user_id, environment_id, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(requestId, userRow.user_id, verified.environmentId, expiresAt)
      .run();
    const vault = getUserVaultStub(env, userRow.user_id, hint);
    const createRes = await vault.fetch("https://vault.internal/internal/host-requests/create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestId,
        environmentId: verified.environmentId,
        environmentPublicKey: verified.environmentPublicKey,
        hostKeyThumbprint: thumbprint,
        managedTunnelsEnabled: verified.managedTunnelsEnabled !== false,
        reported: verified.reported,
        observed,
        expiresAt,
      }),
    });
    if (createRes.status === 429) {
      await db
        .prepare(`DELETE FROM host_request_routing WHERE request_id = ?`)
        .bind(requestId)
        .run();
      emitSecurityAuditEvent({
        action: "host_request.create",
        outcome: "deny",
        status: 429,
        userId: userRow.user_id,
        environmentId: verified.environmentId,
        reason: "per_user_cap",
      });
      // Return the same inert pending view so callers cannot distinguish capped accounts.
      return Response.json({ requestId, status: "pending", expiresAt, challenge: null });
    }
    emitSecurityAuditEvent({
      action: "host_request.create",
      outcome: "allow",
      status: 200,
      userId: userRow.user_id,
      environmentId: verified.environmentId,
    });
    return Response.json({ requestId, status: "pending", expiresAt, challenge: null });
  }

  const match = /^\/v1\/host-requests\/([^/]+)\/(poll|cancel|link)$/u.exec(url.pathname);
  if (!match) {
    return new Response("Not Found", { status: 404 });
  }
  const requestId = safeDecodeSegment(match[1]!);
  if (!requestId) {
    return Response.json(
      { code: "host_request_invalid", reason: "invalid_request_id", traceId: "openconnect" },
      { status: 400 },
    );
  }
  const op = match[2] as "poll" | "cancel" | "link";
  const routing = await db
    .prepare(`SELECT user_id, environment_id FROM host_request_routing WHERE request_id = ?`)
    .bind(requestId)
    .first<{ user_id: string; environment_id: string }>();
  if (!routing) {
    return Response.json(
      { code: "host_request_not_found", traceId: "openconnect" },
      { status: 404 },
    );
  }
  const vault = getUserVaultStub(env, routing.user_id, hint);

  if (op === "poll" || op === "cancel") {
    const verified = await verifyEd25519Jwt<{
      readonly action?: string;
      readonly requestId?: string;
      readonly environmentId: string;
      readonly environmentPublicKey: string;
    }>({
      publicKeyPem: unverified.environmentPublicKey,
      token: proof,
      expectedTyp: RELAY_HOST_REQUEST_TYP,
      expectedIssuer: `t3-env:${unverified.environmentId}`,
      expectedAudience: auth.issuer,
    });
    if (!verified || verified.action !== op || verified.requestId !== requestId) {
      return Response.json(
        { code: "host_request_invalid", reason: "invalid_proof", traceId: "openconnect" },
        { status: 400 },
      );
    }
    if (op === "poll") {
      const pollRes = await vault.fetch("https://vault.internal/internal/host-requests/poll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId,
          environmentId: verified.environmentId,
          environmentPublicKey: verified.environmentPublicKey,
        }),
      });
      if (!pollRes.ok) return mapHostRequestVaultError(pollRes);
      const polled = (await pollRes.json()) as {
        readonly request: RelayHostRequest;
        readonly challenge: string | null;
      };
      return Response.json({
        requestId: polled.request.requestId,
        status: polled.request.status,
        expiresAt: polled.request.expiresAt,
        challenge: polled.challenge,
      });
    }
    const cancelRes = await vault.fetch("https://vault.internal/internal/host-requests/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestId,
        nextStatus: "cancelled",
        environmentId: verified.environmentId,
        environmentPublicKey: verified.environmentPublicKey,
      }),
    });
    if (!cancelRes.ok) return mapHostRequestVaultError(cancelRes);
    const req = (await cancelRes.json()) as RelayHostRequest;
    return Response.json({
      requestId: req.requestId,
      status: req.status,
      expiresAt: req.expiresAt,
      challenge: null,
    });
  }

  // `link`: single-use claim of an approved host request using a standard t3-env-link+jwt proof.
  const verifiedProof = await verifyEd25519Jwt<{
    readonly environmentId: string;
    readonly environmentPublicKey: string;
    readonly challenge: string;
    readonly descriptor: { readonly label: string; readonly environmentId: string };
  }>({
    publicKeyPem: unverified.environmentPublicKey,
    token: proof,
    expectedTyp: "t3-env-link+jwt",
    expectedIssuer: `t3-env:${unverified.environmentId}`,
    expectedAudience: auth.issuer,
  });
  if (!verifiedProof || verifiedProof.descriptor.environmentId !== verifiedProof.environmentId) {
    return Response.json(
      { code: "environment_link_proof_invalid", reason: "invalid_signature_or_scope" },
      { status: 400 },
    );
  }
  const verifiedChallenge = await verifyEd25519Jwt<{
    readonly kind?: string;
    readonly sub: string;
  }>({
    publicKeyPem: env.OPENCONNECT_SIGNING_PUBLIC_KEY_PEM,
    token: verifiedProof.challenge,
    expectedTyp: "t3-link-challenge+jwt",
    expectedIssuer: auth.issuer,
    expectedAudience: auth.issuer,
  });
  if (
    !verifiedChallenge ||
    verifiedChallenge.kind !== "environment_link_challenge" ||
    verifiedChallenge.sub !== routing.user_id
  ) {
    return Response.json(
      { code: "environment_link_proof_invalid", reason: "challenge_invalid" },
      { status: 400 },
    );
  }
  const claimRes = await vault.fetch("https://vault.internal/internal/host-requests/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      requestId,
      nextStatus: "linked",
      environmentId: verifiedProof.environmentId,
      environmentPublicKey: verifiedProof.environmentPublicKey,
    }),
  });
  if (!claimRes.ok) return mapHostRequestVaultError(claimRes);

  const environmentCredential = `oc_env_${randomBase64Url(32)}`;
  const endpointKey = (
    await sha256Hex(`openconnect:${routing.user_id}:${verifiedProof.environmentId}`)
  ).slice(0, 16);
  const hostname = `${endpointKey}.${env.OPENCONNECT_ENV_DOMAIN.trim().toLowerCase()}`;
  const uplinkUrl = `${auth.issuer.replace(/^https:/u, "wss:")}/v2/uplink/${encodeURIComponent(verifiedProof.environmentId)}`;
  const linkRes = await vault.fetch("https://vault.internal/internal/links/provision", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      userId: routing.user_id,
      environmentId: verifiedProof.environmentId,
      label: verifiedProof.descriptor.label || "mncode Environment",
      environmentPublicKey: verifiedProof.environmentPublicKey,
      endpointKey,
      hostname,
      rawCredential: environmentCredential,
      endpointHttpBaseUrl: `https://${hostname}/`,
      endpointWsBaseUrl: `wss://${hostname}/ws`,
      endpointProviderKind: "t3_relay",
      e2eeSupported: true,
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      managedTunnelsEnabled: true,
      holdWebhooksWhileOffline: false,
      lanHints: [],
    }),
  });
  if (!linkRes.ok) {
    return Response.json({ error: "environment_link_failed" }, { status: 500 });
  }
  return Response.json(
    {
      ok: true,
      cloudUserId: routing.user_id,
      environmentId: verifiedProof.environmentId,
      endpoint: {
        httpBaseUrl: `https://${hostname}/`,
        wsBaseUrl: `wss://${hostname}/ws`,
        providerKind: "t3_relay",
      },
      endpointRuntime: {
        providerKind: "t3_relay",
        tunnelName: hostname,
        connectorToken: environmentCredential,
        uplinkUrl,
        e2eeSupported: true,
      },
      relayIssuer: auth.issuer,
      environmentCredential,
      cloudMintPublicKey: env.OPENCONNECT_SIGNING_PUBLIC_KEY_PEM,
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function pruneExpiredD1Transactions(
  env: OpenConnectEnv,
  nowSeconds = Math.floor(Date.now() / 1_000),
): Promise<void> {
  const db = indexDbPrimary(env);
  const nowIso = new Date(nowSeconds * 1_000).toISOString();
  await db.batch([
    db.prepare(`DELETE FROM oauth_auth_codes WHERE expires_at <= ?`).bind(nowSeconds),
    db.prepare(`DELETE FROM oauth_device_codes WHERE expires_at <= ?`).bind(nowSeconds),
    db.prepare(`DELETE FROM oauth_provider_states WHERE expires_at <= ?`).bind(nowSeconds),
    db.prepare(`DELETE FROM webauthn_login_challenges WHERE expires_at <= ?`).bind(nowSeconds),
    db.prepare(`DELETE FROM host_request_routing WHERE expires_at <= ?`).bind(nowIso),
  ]);
}

export default {
  fetch: createOpenConnectFetchHandler(),
  async queue(batch: MessageBatch<OpenConnectPushJob>, env: OpenConnectEnv): Promise<void> {
    for (const message of batch.messages) {
      const outcome = await deliverPushJob(env, message.body);
      if (outcome.invalidToken) {
        await pruneInvalidPushToken(env, message.body).catch(() => {});
        message.ack();
        continue;
      }
      if (
        outcome.result.ok ||
        (outcome.result.apnsStatus !== null && outcome.result.apnsStatus < 500)
      ) {
        message.ack();
      } else {
        message.retry();
      }
    }
  },
  async scheduled(
    _controller: ScheduledController,
    env: OpenConnectEnv,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await pruneExpiredD1Transactions(env);
  },
};
