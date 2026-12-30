import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { BotNotificationMode } from "@t3tools/contracts/botAutomation";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { type CliAuthLocationFlags, projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as RunningServer from "./runningServer.ts";

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print machine-readable JSON output."),
  Flag.withDefault(false),
);

class BotCliError extends Schema.TaggedError<BotCliError>()("BotCliError", {
  message: Schema.String,
}) {}

const formatJson = (value: unknown) => JSON.stringify(value, null, 2);

const withRunningClient = Effect.fn("cli.bot.withRunningClient")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  scopes: ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope>,
  use: (client: RunningServer.ServerClient) => Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
    quietLogs: true,
    prepareDirectories: false,
  });
  const running = yield* ServerOwnership.readLiveServerRuntimeState(
    config.serverRuntimeStatePath,
  ).pipe(Effect.provideService(References.MinimumLogLevel, "Error"));
  if (Option.isNone(running)) {
    return yield* new BotCliError({
      message: "No running mncode server was found. Start it with `mn serve` or `mn up`.",
    });
  }
  return yield* RunningServer.serverClient(running.value.origin, scopes).pipe(
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provideService(References.MinimumLogLevel, "Error"),
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );
});

const botListCommand = Command.make("list", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active bots on the running mncode server."),
  Command.withHandler((flags) =>
    withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
      Effect.gen(function* () {
        const result = yield* client.bots.list({ headers: {} });
        if (flags.json) {
          yield* Console.log(formatJson(result));
          return;
        }
        if (result.bots.length === 0) {
          yield* Console.log("No active bots.");
          return;
        }
        for (const bot of result.bots) {
          yield* Console.log(`@${bot.handle}\t${bot.activity}\t${bot.name}`);
        }
      }),
    ),
  ),
);

const botSendCommand = Command.make("send", {
  ...projectLocationFlags,
  handle: Argument.String("handle").pipe(Argument.withDescription("Target bot handle or id.")),
  message: Argument.String("message").pipe(
    Argument.withDescription("Message text (omit when passing --file)."),
    Argument.optional,
  ),
  id: Flag.String("id").pipe(
    Flag.withDescription(
      "Idempotency key. The same key and message are sent once. Confirmed pre-dispatch failures may be retried with the same key; ambiguous restart outcomes and --new-thread failures stay terminal: inspect the conversation or use a new key.",
    ),
    Flag.optional,
  ),
  file: Flag.String("file").pipe(
    Flag.withDescription("Read message text from a UTF-8 file (e.g. openbot-send parity)."),
    Flag.optional,
  ),
  mode: Flag.Literals("mode", ["push", "inbox_only", "silent"] as const).pipe(
    Flag.withDescription("Notification mode for this delivery."),
    Flag.optional,
  ),
  newThread: Flag.Boolean("new-thread").pipe(
    Flag.withDescription(
      "Start a new managed thread instead of appending to the bot's main thread.",
    ),
    Flag.withDefault(false),
  ),
  wait: Flag.Boolean("wait").pipe(
    Flag.withDescription("Wait for the run to reach a terminal status before exiting."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Send an idempotent message to a bot on the running mncode server."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const random = yield* SecureRandom.SecureRandom;
      const rawMessage = Option.isSome(flags.file)
        ? yield* fs.readFileString(flags.file.value)
        : Option.getOrElse(flags.message, () => "");
      if (rawMessage.trim().length === 0) {
        return yield* new BotCliError({ message: "Provide a message argument or --file <path>." });
      }
      const idempotencyKey = Option.isSome(flags.id)
        ? flags.id.value
        : `cli-${yield* random.uuidV4()}`;
      const notificationMode: BotNotificationMode | undefined = Option.isSome(flags.mode)
        ? flags.mode.value
        : undefined;
      yield* withRunningClient(
        flags,
        [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
        (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.automationSend({
              headers: {},
              payload: {
                botHandleOrId: flags.handle,
                idempotencyKey,
                message: rawMessage,
                source: "cli",
                ...(notificationMode === undefined ? {} : { notificationMode }),
                threadMode: flags.newThread ? "new" : "main",
                wait: flags.wait,
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
            } else {
              const label =
                result.deduplicated && result.delivery.status !== "failed"
                  ? "deduplicated"
                  : result.delivery.status;
              yield* Console.log(`delivery ${result.delivery.id} (${label})`);
            }
            if (
              result.delivery.status === "failed" ||
              (flags.wait && result.delivery.status !== "completed")
            ) {
              return yield* new BotCliError({
                message:
                  result.delivery.status === "failed"
                    ? (result.delivery.errorMessage ?? "Bot delivery failed.")
                    : `Bot delivery ${result.delivery.id} did not settle before timeout (status: ${result.delivery.status}).`,
              });
            }
          }),
      );
    }),
  ),
);

const botStatusCommand = Command.make("status", {
  ...projectLocationFlags,
  deliveryId: Argument.String("delivery-id").pipe(
    Argument.withDescription("Delivery id returned by `mn bot send`."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Inspect the status and redacted receipt of a bot delivery."),
  Command.withHandler((flags) =>
    withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
      Effect.gen(function* () {
        const delivery = yield* client.bots.automationDelivery({
          headers: {},
          params: { deliveryId: flags.deliveryId },
        });
        if (flags.json) {
          yield* Console.log(formatJson(delivery));
          return;
        }
        yield* Console.log(
          `${delivery.id}\t${delivery.status}${delivery.receiptSummary ? `\t${delivery.receiptSummary}` : ""}`,
        );
      }),
    ),
  ),
);

export const botCommand = Command.make("bot").pipe(
  Command.withDescription(
    "List bots, send idempotent automation messages, and check delivery status.",
  ),
  Command.withSubcommands([botListCommand, botSendCommand, botStatusCommand]),
);
