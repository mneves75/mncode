// oxlint-disable effecttsgo/node-builtin-import -- HMAC signing uses node:crypto without pulling WebCrypto globals into server workers.
import * as NodeCrypto from "node:crypto";

import { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const encodeWebhookPayload = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      event: Schema.Literal("agent_activity"),
      state: RelayAgentActivityState,
    }),
  ),
);

const ACTIONABLE_PHASES = new Set<RelayAgentActivityState["phase"]>([
  "waiting_for_approval",
  "waiting_for_input",
  "failed",
  "completed",
]);

function phasePriority(phase: RelayAgentActivityState["phase"]): string {
  switch (phase) {
    case "waiting_for_approval":
    case "waiting_for_input":
    case "failed":
      return "high";
    default:
      return "default";
  }
}

function phaseTags(phase: RelayAgentActivityState["phase"]): string {
  switch (phase) {
    case "waiting_for_approval":
      return "warning,lock";
    case "waiting_for_input":
      return "speech_balloon";
    case "failed":
      return "x";
    case "completed":
      return "white_check_mark";
    default:
      return "robot";
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export interface LocalPushConfig {
  readonly ntfyUrl?: string | undefined;
  readonly ntfyTopic?: string | undefined;
  readonly ntfyToken?: string | undefined;
  readonly webhookUrl?: string | undefined;
  readonly webhookSecret?: string | undefined;
  readonly alsoWhenLinked?: boolean | undefined;
}

export class LocalPushDispatcher extends Context.Service<
  LocalPushDispatcher,
  {
    readonly isConfigured: boolean;
    readonly alsoWhenLinked: boolean;
    readonly dispatch: (state: RelayAgentActivityState) => Effect.Effect<void>;
  }
>()("t3/relay/LocalPushDispatcher") {}

export const make = Effect.fn("LocalPushDispatcher.make")(function* (config: LocalPushConfig) {
  const http = yield* HttpClient.HttpClient;
  const ntfyUrl = config.ntfyUrl?.trim().replace(/\/+$/u, "") || undefined;
  const ntfyTopic = config.ntfyTopic?.trim() || undefined;
  const ntfyToken = config.ntfyToken?.trim() || undefined;
  const webhookUrl = config.webhookUrl?.trim() || undefined;
  const webhookSecret = config.webhookSecret?.trim() || undefined;
  const hasNtfy = ntfyUrl !== undefined && ntfyTopic !== undefined;
  const hasWebhook = webhookUrl !== undefined;
  const isConfigured = hasNtfy || hasWebhook;
  const alsoWhenLinked = config.alsoWhenLinked === true;

  const dispatch: LocalPushDispatcher["Service"]["dispatch"] = Effect.fn(
    "LocalPushDispatcher.dispatch",
  )(function* (state) {
    if (!isConfigured || !ACTIONABLE_PHASES.has(state.phase)) {
      return;
    }
    const title = state.botHandle ? `@${state.botHandle}: ${state.threadTitle}` : state.threadTitle;
    const message = state.detail ? `${state.headline}: ${state.detail}` : state.headline;

    if (hasNtfy) {
      let req = HttpClientRequest.post(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`).pipe(
        HttpClientRequest.setHeader("Title", title),
        HttpClientRequest.setHeader("Priority", phasePriority(state.phase)),
        HttpClientRequest.setHeader("Tags", phaseTags(state.phase)),
        HttpClientRequest.bodyText(message),
      );
      if (isHttpUrl(state.deepLink)) {
        req = HttpClientRequest.setHeader(req, "Click", state.deepLink);
      }
      if (ntfyToken !== undefined) {
        req = HttpClientRequest.setHeader(req, "Authorization", `Bearer ${ntfyToken}`);
      }
      yield* http.execute(req).pipe(
        Effect.timeout("10 seconds"),
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("Local ntfy push dispatch failed", {
            threadId: state.threadId,
            phase: state.phase,
            cause,
          }),
        ),
      );
    }

    if (hasWebhook) {
      const payload = yield* encodeWebhookPayload({ event: "agent_activity", state }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (payload === null) return;
      let req = HttpClientRequest.post(webhookUrl).pipe(
        HttpClientRequest.setHeader("content-type", "application/json"),
        HttpClientRequest.bodyText(payload),
      );
      if (webhookSecret !== undefined) {
        const sig = NodeCrypto.createHmac("sha256", webhookSecret).update(payload).digest("hex");
        req = HttpClientRequest.setHeader(req, "X-MnCode-Signature-256", `sha256=${sig}`);
      }
      yield* http.execute(req).pipe(
        Effect.timeout("10 seconds"),
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("Local webhook push dispatch failed", {
            threadId: state.threadId,
            phase: state.phase,
            cause,
          }),
        ),
      );
    }
  });

  return LocalPushDispatcher.of({ isConfigured, alsoWhenLinked, dispatch });
});

export const layerNoop = Layer.succeed(
  LocalPushDispatcher,
  LocalPushDispatcher.of({
    isConfigured: false,
    alsoWhenLinked: false,
    dispatch: Effect.fn("LocalPushDispatcher.noopDispatch")(() => Effect.void),
  }),
);

const localPushConfig = Config.all({
  ntfyUrl: Config.String("MNCODE_NTFY_URL").pipe(Config.option),
  ntfyTopic: Config.String("MNCODE_NTFY_TOPIC").pipe(Config.option),
  ntfyToken: Config.Redacted("MNCODE_NTFY_TOKEN").pipe(Config.option),
  webhookUrl: Config.String("MNCODE_PUSH_WEBHOOK_URL").pipe(Config.option),
  webhookSecret: Config.Redacted("MNCODE_PUSH_WEBHOOK_SECRET").pipe(Config.option),
  alsoWhenLinked: Config.Boolean("MNCODE_LOCAL_PUSH_ALSO_WHEN_LINKED").pipe(
    Config.withDefault(false),
  ),
});

export const layer = Layer.effect(
  LocalPushDispatcher,
  Effect.gen(function* () {
    const cfg = yield* localPushConfig.pipe(
      Effect.orElseSucceed(() => ({
        ntfyUrl: Option.none<string>(),
        ntfyTopic: Option.none<string>(),
        ntfyToken: Option.none<Redacted.Redacted<string>>(),
        webhookUrl: Option.none<string>(),
        webhookSecret: Option.none<Redacted.Redacted<string>>(),
        alsoWhenLinked: false,
      })),
    );
    return yield* make({
      ntfyUrl: Option.getOrUndefined(cfg.ntfyUrl),
      ntfyTopic: Option.getOrUndefined(cfg.ntfyTopic),
      ntfyToken: Option.getOrUndefined(Option.map(cfg.ntfyToken, Redacted.value)),
      webhookUrl: Option.getOrUndefined(cfg.webhookUrl),
      webhookSecret: Option.getOrUndefined(Option.map(cfg.webhookSecret, Redacted.value)),
      alsoWhenLinked: cfg.alsoWhenLinked,
    });
  }),
);
