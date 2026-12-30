import type { OpenConnectEnv } from "../types.ts";

const INTERNAL_HEADER = "x-openconnect-internal";

export interface ConnectorHostStateLike {
  acceptWebSocket?(ws: WebSocket, tags?: string[]): void;
  getWebSockets?(tag?: string): WebSocket[];
  setWebSocketAutoResponse?(pair: WebSocketRequestResponsePair): void;
}

/**
 * Content-free hibernatable wake relay for sleeping host machines.
 * Never persists or forwards user payloads — only `{ type: "wake", environmentId, reason, requestedAt }`.
 */
export class ConnectorHostCore {
  private readonly state: ConnectorHostStateLike;
  private readonly localConnectors = new Set<WebSocket>();

  constructor(state: ConnectorHostStateLike) {
    this.state = state;
    if (
      typeof this.state.setWebSocketAutoResponse === "function" &&
      typeof WebSocketRequestResponsePair !== "undefined"
    ) {
      this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  private activeConnectors(): ReadonlyArray<WebSocket> {
    if (typeof this.state.getWebSockets === "function") {
      return this.state.getWebSockets("connector");
    }
    return [...this.localConnectors];
  }

  attachConnector(ws: WebSocket): void {
    if (typeof this.state.acceptWebSocket === "function") {
      this.state.acceptWebSocket(ws, ["connector"]);
    } else {
      this.localConnectors.add(ws);
    }
  }

  handleClose(ws: WebSocket): void {
    this.localConnectors.delete(ws);
  }

  status(): { readonly connectors: number } {
    return { connectors: this.activeConnectors().length };
  }

  wake(input: {
    readonly environmentId: string;
    readonly reason: string;
    readonly requestedAt: string;
  }): { readonly woken: boolean; readonly connectors: number } {
    const frame = JSON.stringify({
      type: "wake",
      environmentId: input.environmentId,
      reason: input.reason,
      requestedAt: input.requestedAt,
    });
    const connectors = this.activeConnectors();
    let delivered = 0;
    for (const ws of connectors) {
      try {
        ws.send(frame);
        delivered += 1;
      } catch {
        this.localConnectors.delete(ws);
      }
    }
    return { woken: delivered > 0, connectors: connectors.length };
  }
}

export class ConnectorHostDO implements DurableObject {
  private readonly core: ConnectorHostCore;

  constructor(state: DurableObjectState, _env: OpenConnectEnv) {
    this.core = new ConnectorHostCore(state as unknown as ConnectorHostStateLike);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const isInternal =
      url.hostname === "connector.internal" && request.headers.get(INTERNAL_HEADER) === "1";
    if (!isInternal) {
      return new Response("Not Found", { status: 404 });
    }

    if (url.pathname === "/internal/status" && request.method === "GET") {
      return Response.json(this.core.status());
    }

    if (url.pathname === "/internal/wake" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        readonly environmentId?: string;
        readonly reason?: string;
        readonly requestedAt?: string;
      };
      const result = this.core.wake({
        environmentId: body.environmentId ?? "",
        reason: body.reason ?? "client_request",
        requestedAt: body.requestedAt ?? new Date().toISOString(),
      });
      return Response.json(result);
    }

    if (
      url.pathname === "/internal/uplink" &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket"
    ) {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.core.attachConnector(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void {
    // Auto-response handles `"ping"` -> `"pong"`; connector channel carries no user payloads.
  }

  webSocketClose(ws: WebSocket): void {
    this.core.handleClose(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.core.handleClose(ws);
  }
}
