import { sha256Hex, timingSafeEqual } from "../crypto.ts";
import type { OpenConnectEnv } from "../types.ts";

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
  private readonly allocations = new Map<string, SpliceAllocation>();
  private readonly sockets = new Map<string, { host?: WebSocket; client?: WebSocket }>();
  private readonly attachments = new WeakMap<WebSocket, SpliceAttachment>();

  constructor(state: SpliceStateLike) {
    this.state = state;
    if (
      typeof this.state.setWebSocketAutoResponse === "function" &&
      typeof WebSocketRequestResponsePair !== "undefined"
    ) {
      this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, alloc] of this.allocations) {
      if (alloc.expiresAtMs <= nowMs) {
        this.allocations.delete(id);
      }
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
    const allocation = this.allocations.get(input.spliceId);
    if (!allocation) {
      return { ok: false, status: 404, error: "splice_not_found" };
    }
    const presentedHash = await sha256Hex(input.token);
    const expectedHash =
      input.role === "host" ? allocation.hostTokenHash : allocation.clientTokenHash;
    if (!timingSafeEqual(presentedHash, expectedHash)) {
      return { ok: false, status: 401, error: "invalid_splice_token" };
    }

    const pair = this.sockets.get(input.spliceId) ?? {};
    const existing = pair[input.role];
    if (existing !== undefined) {
      try {
        existing.close(1000, "replaced");
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    pair[input.role] = input.serverWs;
    this.sockets.set(input.spliceId, pair);

    const attachment: SpliceAttachment = { spliceId: input.spliceId, role: input.role };
    this.attachments.set(input.serverWs, attachment);
    if (typeof this.state.acceptWebSocket === "function") {
      this.state.acceptWebSocket(input.serverWs, [`splice:${input.spliceId}`, input.role]);
    }
    if (pair.host !== undefined && pair.client !== undefined) {
      // Both sides paired; consume the one-time allocation immediately.
      this.allocations.delete(input.spliceId);
    }
    return { ok: true };
  }

  handleMessage(ws: WebSocket, message: string | ArrayBuffer): boolean {
    const attachment = this.attachments.get(ws);
    if (!attachment) return false;
    const pair = this.sockets.get(attachment.spliceId);
    if (!pair) return false;
    const peer = attachment.role === "host" ? pair.client : pair.host;
    if (!peer) return false;
    peer.send(message);
    return true;
  }

  handleClose(ws: WebSocket): void {
    const attachment = this.attachments.get(ws);
    if (!attachment) return;
    this.attachments.delete(ws);
    const pair = this.sockets.get(attachment.spliceId);
    if (!pair) return;
    const peer = attachment.role === "host" ? pair.client : pair.host;
    this.sockets.delete(attachment.spliceId);
    this.allocations.delete(attachment.spliceId);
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
