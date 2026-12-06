import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { WebSocket } from "@effect/platform-node/NodeWS";
import {
  GUEST_HISTORY_ROUTE,
  GUEST_MESSAGE_MAX_LENGTH,
  GUEST_ROUTE_PREFIX,
  GUEST_SHARE_PARAM,
  GuestShareId,
  type GuestShareView,
  GuestStreamEvent,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2TurnItem,
  ThreadId,
  guestSessionCookieName,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";

import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { buildBoundedThreadStreamSnapshot } from "../orchestration-v2/ThreadStream.ts";
import { GuestShareAccessError, GuestShareService } from "./GuestShareService.ts";
import * as GuestHttp from "./http.ts";
import { layer as guestHttpLayer, readSubmission } from "./http.ts";

const decodeGuestStreamEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(GuestStreamEvent)),
);
const decodeHistoryPage = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ThreadHistoryPage),
);
const decodeTurnItem = Schema.decodeUnknownEffect(OrchestrationV2TurnItem);

it.effect("negotiates compact guest SSE snapshots and history pages on the wire", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const shareId = GuestShareId.make("share-compact");
      const threadId = ThreadId.make("thread:guest-compact");
      const now = DateTime.makeUnsafe("2026-10-05T00:00:00.000Z");
      const base = idleThreadProjection(liveThreadShell(threadId, { activeRunId: null }));
      const turnItem = yield* decodeTurnItem({
        id: "item:guest-1",
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        type: "assistant_message",
        status: "completed",
        title: null,
        messageId: "msg:guest-1",
        text: "Compact guest wire check",
        streaming: false,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const projection = {
        ...base,
        turnItems: [turnItem],
        visibleTurnItems: [
          {
            sourceThreadId: threadId,
            sourceItemId: turnItem.id,
            visibility: "local" as const,
            position: 0,
            item: turnItem,
          },
        ],
      };
      const seenStreamOptions: Array<Parameters<GuestShareService["Service"]["stream"]>[1]> = [];
      const layerApp = GuestHttp.layer.pipe(
        Layer.provideMerge(
          Layer.mock(GuestShareService)({
            stream: (_session, options) => {
              seenStreamOptions.push(options);
              return Effect.succeed(
                Stream.succeed<GuestStreamEvent>({
                  type: "thread",
                  item: buildBoundedThreadStreamSnapshot({
                    snapshotSequence: 4,
                    projection,
                    ...(options?.compactTurnItems === true ? { compactTurnItems: true } : {}),
                    ...(options?.dedupeBodies === true ? { dedupeBodies: true } : {}),
                    ...(options?.compactIds === true ? { compactIds: true } : {}),
                  }),
                }),
              );
            },
            history: () =>
              Effect.succeed({
                snapshotSequence: 4,
                items: projection.visibleTurnItems,
                nextCursor: null,
                hasMoreHistory: false,
              }),
          }),
        ),
        Layer.provideMerge(
          Layer.mergeAll(NodeHttpPlatform.layer, NodeServices.layer, NodeCrypto.layerDigest),
        ),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const cookie = `${guestSessionCookieName(shareId)}=session-token`;

      // Default requests without opt-in flags stay uncompacted for older guest pages.
      const defaultStreamResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_ROUTE_PREFIX}/stream?${GUEST_SHARE_PARAM}=${shareId}`,
            { headers: { cookie } },
          ),
        ),
      );
      assert.strictEqual(defaultStreamResponse.status, 200);
      assert.strictEqual(
        defaultStreamResponse.headers.get("cache-control"),
        "no-store, no-transform",
      );
      const defaultSseText = yield* Effect.promise(() => defaultStreamResponse.text());
      const defaultDataLine = defaultSseText.split("\n").find((line) => line.startsWith("data: "));
      assert.isDefined(defaultDataLine);
      const defaultRawEvent = JSON.parse(defaultDataLine!.slice("data: ".length)) as {
        readonly item: { readonly ids?: ReadonlyArray<string> };
      };
      assert.isUndefined(defaultRawEvent.item.ids);
      const defaultDecodedEvent = decodeGuestStreamEvent(defaultDataLine!.slice("data: ".length));
      assert.strictEqual(defaultDecodedEvent.type, "thread");
      if (defaultDecodedEvent.type === "thread" && defaultDecodedEvent.item.kind === "snapshot") {
        assert.isUndefined(defaultDecodedEvent.item.turnItemsOmitLocalVisible);
        assert.strictEqual(defaultDecodedEvent.item.projection.turnItems.length, 1);
      }

      const streamResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_ROUTE_PREFIX}/stream?${GUEST_SHARE_PARAM}=${shareId}&compactTurnItems=1&dedupeBodies=1&compactIds=1`,
            {
              headers: { cookie },
            },
          ),
        ),
      );
      assert.strictEqual(streamResponse.status, 200);
      assert.strictEqual(streamResponse.headers.get("cache-control"), "no-store, no-transform");
      const sseText = yield* Effect.promise(() => streamResponse.text());
      const dataLine = sseText.split("\n").find((line) => line.startsWith("data: "));
      assert.isDefined(dataLine);
      const rawEventJson = dataLine!.slice("data: ".length);
      const rawEvent = JSON.parse(rawEventJson) as {
        readonly item: { readonly ids?: ReadonlyArray<string> };
      };
      assert.isArray(rawEvent.item.ids);
      const decodedEvent = decodeGuestStreamEvent(rawEventJson);
      assert.strictEqual(decodedEvent.type, "thread");
      if (decodedEvent.type === "thread" && decodedEvent.item.kind === "snapshot") {
        assert.strictEqual(decodedEvent.item.turnItemsOmitLocalVisible, true);
        assert.strictEqual(decodedEvent.item.projection.turnItems.length, 0);
        assert.strictEqual(decodedEvent.item.projection.visibleTurnItems[0]?.item.id, turnItem.id);
      }
      assert.deepStrictEqual(seenStreamOptions, [
        { compactTurnItems: false, dedupeBodies: false, compactIds: false },
        { compactTurnItems: true, dedupeBodies: true, compactIds: true },
      ]);

      const defaultHistoryResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=c1`,
            { headers: { cookie } },
          ),
        ),
      );
      assert.strictEqual(defaultHistoryResponse.status, 200);
      const defaultRawHistory = (yield* Effect.promise(() => defaultHistoryResponse.json())) as {
        readonly ids?: ReadonlyArray<string>;
      };
      assert.isUndefined(defaultRawHistory.ids);

      const historyResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=c1&compactIds=1`,
            { headers: { cookie } },
          ),
        ),
      );
      assert.strictEqual(historyResponse.status, 200);
      const rawHistory = (yield* Effect.promise(() => historyResponse.json())) as {
        readonly ids?: ReadonlyArray<string>;
      };
      assert.isArray(rawHistory.ids);
      const decodedHistory = decodeHistoryPage(rawHistory);
      assert.strictEqual(decodedHistory.items[0]?.item.id, turnItem.id);
    }),
  ),
);

const decodeGuestStreamEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(GuestStreamEvent)),
);

const sampleView: GuestShareView = {
  shareId: GuestShareId.make("share-1"),
  title: "Fix login",
  guestName: "Sam",
  expiresAt: "2026-10-24T10:00:00.000Z",
  messages: [],
  model: { driver: null, name: "gpt-5.4" },
};

const withGuestWsServer = (stream: GuestShareService["Service"]["stream"]) =>
  Effect.gen(function* () {
    yield* Layer.build(
      HttpRouter.serve(guestHttpLayer, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provide(Layer.mock(GuestShareService)({ stream })),
      ),
    );
    const server = yield* HttpServer.HttpServer;
    const baseUrl = HttpServer.formatAddress(server.address).replace(/^http/, "ws");
    return `${baseUrl}${GUEST_ROUTE_PREFIX}/ws?${GUEST_SHARE_PARAM}=share-1`;
  });

const waitForUnexpectedResponse = (url: string, headers?: Record<string, string>) =>
  Effect.callback<{ readonly statusCode: number | undefined; readonly body: string }>((resume) => {
    const socket = new WebSocket(url, headers ? { headers } : undefined);
    socket.once("open", () => {
      socket.terminate();
      resume(Effect.die("Expected WebSocket upgrade to be rejected"));
    });
    socket.once("unexpected-response", (_req, res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => {
        socket.terminate();
        resume(Effect.succeed({ statusCode: res.statusCode, body }));
      });
    });
    socket.once("error", () => {});
    return Effect.sync(() => socket.terminate());
  });

it.live("rejects unauthenticated or invalid share cookies on /api/guest/ws before upgrading", () =>
  Effect.gen(function* () {
    const wsUrl = yield* withGuestWsServer((session) =>
      session === "valid-token"
        ? Effect.succeed(Stream.empty)
        : Effect.fail(new GuestShareAccessError({ reason: "invalid" })),
    );

    const missing = yield* waitForUnexpectedResponse(wsUrl);
    assert.strictEqual(missing.statusCode, 403);
    assert.deepEqual(JSON.parse(missing.body), {
      reason: "invalid",
      message: new GuestShareAccessError({ reason: "invalid" }).message,
    });

    const invalid = yield* waitForUnexpectedResponse(wsUrl, {
      cookie: `${guestSessionCookieName("share-1")}=wrong-token`,
    });
    assert.strictEqual(invalid.statusCode, 403);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer)),
  ),
);

it.live(
  "streams snapshot and live updates over /api/guest/ws, answers ping with pong, and closes cleanly on end",
  () =>
    Effect.gen(function* () {
      const liveQueue = yield* Queue.unbounded<GuestStreamEvent, Cause.Done>();
      const wsUrl = yield* withGuestWsServer((session) => {
        if (session !== "valid-token") {
          return Effect.fail(new GuestShareAccessError({ reason: "invalid" }));
        }
        return Effect.succeed(
          Stream.fromIterable<GuestStreamEvent>([{ type: "view", view: sampleView }]).pipe(
            Stream.concat(Stream.fromQueue(liveQueue)),
          ),
        );
      });

      const socket = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new WebSocket(wsUrl, {
              headers: { cookie: `${guestSessionCookieName("share-1")}=valid-token` },
            }),
        ),
        (ws) => Effect.sync(() => ws.terminate()),
      );

      const incoming = yield* Queue.unbounded<string>();
      const closed = yield* Deferred.make<number>();
      socket.on("message", (data) => {
        Queue.offerUnsafe(incoming, typeof data === "string" ? data : data.toString("utf8"));
      });
      socket.once("close", (code) => {
        Deferred.doneUnsafe(closed, Effect.succeed(code));
      });

      const first = decodeGuestStreamEvent(yield* Queue.take(incoming));
      assert.deepEqual(first, { type: "view", view: sampleView });

      socket.send("ping");
      assert.strictEqual(yield* Queue.take(incoming), "pong");

      const updatedView: GuestShareView = { ...sampleView, title: "Updated title" };
      yield* Queue.offer(liveQueue, { type: "view", view: updatedView });
      assert.deepEqual(decodeGuestStreamEvent(yield* Queue.take(incoming)), {
        type: "view",
        view: updatedView,
      });

      yield* Queue.offer(liveQueue, { type: "ended" });
      yield* Queue.end(liveQueue);
      assert.deepEqual(decodeGuestStreamEvent(yield* Queue.take(incoming)), { type: "ended" });
      assert.strictEqual(yield* Deferred.await(closed), 1000);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer)),
    ),
);

it.live("cleans up the guest stream subscription when the /api/guest/ws client disconnects", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    const wsUrl = yield* withGuestWsServer(() =>
      Effect.succeed(
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.succeed(
              Stream.fromIterable<GuestStreamEvent>([{ type: "view", view: sampleView }]).pipe(
                Stream.concat(Stream.never),
              ),
            ),
            () => Deferred.succeed(released, undefined).pipe(Effect.ignore),
          ),
        ),
      ),
    );

    const socket = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new WebSocket(wsUrl, {
            headers: { cookie: `${guestSessionCookieName("share-1")}=valid-token` },
          }),
      ),
      (ws) => Effect.sync(() => ws.terminate()),
    );
    const firstMessage = yield* Deferred.make<string>();
    socket.once("message", (data) => {
      Deferred.doneUnsafe(
        firstMessage,
        Effect.succeed(typeof data === "string" ? data : data.toString("utf8")),
      );
    });
    assert.deepEqual(decodeGuestStreamEvent(yield* Deferred.await(firstMessage)), {
      type: "view",
      view: sampleView,
    });

    socket.close(1000);
    yield* Deferred.await(released);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer)),
  ),
);
