// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test independently verifies HMAC-SHA256 output with node:crypto.
import * as NodeCrypto from "node:crypto";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as LocalPushDispatcher from "./LocalPushDispatcher.ts";

const makeState = (phase: RelayAgentActivityState["phase"]): RelayAgentActivityState => ({
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
  projectTitle: "mncode",
  threadTitle: "Ship fix",
  phase,
  headline: phase === "waiting_for_approval" ? "Approval needed" : "Update",
  detail: "Run tests",
  modelTitle: "Claude",
  updatedAt: "2026-12-29T12:00:00.000Z",
  deepLink: "https://mncode.local/threads/thread-1",
  botHandle: "atlas",
});

describe("LocalPushDispatcher", () => {
  it.effect("dispatches ntfy headers and HMAC-signed webhooks for actionable phases only", () =>
    Effect.gen(function* () {
      const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
      const mockHttp = HttpClient.make((request) =>
        Effect.sync(() => {
          const bodyText =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(request.headers)) {
            headers[k.toLowerCase()] = v;
          }
          seen.push({ url: request.url, headers, body: bodyText });
          return HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 }));
        }),
      );

      const secret = "webhook-secret-123";
      const dispatcher = yield* LocalPushDispatcher.make({
        ntfyUrl: "https://ntfy.example.com/",
        ntfyTopic: "mncode-alerts",
        ntfyToken: "ntfy-tok",
        webhookUrl: "https://hooks.example.com/push",
        webhookSecret: secret,
      }).pipe(Effect.provideService(HttpClient.HttpClient, mockHttp));

      // Non-actionable running phase is skipped.
      yield* dispatcher.dispatch(makeState("running"));
      expect(seen).toHaveLength(0);

      // Actionable phase fans out to both ntfy and webhook.
      yield* dispatcher.dispatch(makeState("waiting_for_approval"));
      expect(seen).toHaveLength(2);
      expect(seen[0]!.url).toBe("https://ntfy.example.com/mncode-alerts");
      expect(seen[0]!.headers.priority).toBe("high");
      expect(seen[0]!.headers.authorization).toBe("Bearer ntfy-tok");
      expect(seen[0]!.headers.title).toBe("@atlas: Ship fix");
      expect(seen[0]!.headers.click).toBe("https://mncode.local/threads/thread-1");

      const expectedSig = NodeCrypto.createHmac("sha256", secret)
        .update(seen[1]!.body)
        .digest("hex");
      expect(seen[1]!.url).toBe("https://hooks.example.com/push");
      expect(seen[1]!.headers["x-mncode-signature-256"]).toBe(`sha256=${expectedSig}`);
    }),
  );

  it.effect("swallows transport failures without failing the caller", () =>
    Effect.gen(function* () {
      const failingHttp = HttpClient.make(() => Effect.die(new Error("network down")));
      const dispatcher = yield* LocalPushDispatcher.make({
        webhookUrl: "https://hooks.example.com/fail",
      }).pipe(Effect.provideService(HttpClient.HttpClient, failingHttp));

      yield* dispatcher.dispatch(makeState("failed"));
    }),
  );
});
