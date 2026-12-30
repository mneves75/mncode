import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type {
  BotId,
  BotInboxItemId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  BotChannelKind,
  BotInstructionProposalStatus,
  BotNotificationMode,
  BotWorkStatus,
} from "@t3tools/contracts/botAutomation";
import type { BotInboxItemStatus } from "@t3tools/contracts/bots";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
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

const readBoundedStdin = (maxBytes = 4096) =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        const chunks: Array<Buffer> = [];
        let total = 0;
        process.stdin.on("data", (chunk: Buffer | string) => {
          const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
          total += buf.byteLength;
          if (total > maxBytes) {
            reject(new Error(`Stdin input exceeds ${maxBytes} bytes.`));
            return;
          }
          chunks.push(buf);
        });
        process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8").trim()));
        process.stdin.on("error", reject);
      }),
    catch: (cause) =>
      new BotCliError({
        message: cause instanceof Error ? cause.message : "Failed to read stdin.",
      }),
  });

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
          yield* Console.log(`@${bot.handle}\t${bot.activity}\t${bot.name}\t${bot.id}`);
        }
      }),
    ),
  ),
);

const botCreateCommand = Command.make("create", {
  ...projectLocationFlags,
  name: Argument.String("name").pipe(Argument.withDescription("Display name for the bot.")),
  handle: Flag.String("handle").pipe(Flag.optional),
  title: Flag.String("title").pipe(Flag.optional),
  description: Flag.String("description").pipe(Flag.optional),
  rolePrompt: Flag.String("role-prompt").pipe(
    Flag.withDescription("System identity prompt for the bot."),
    Flag.withDefault("You are a helpful engineering coworker."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Create a new bot on the running mncode server."),
  Command.withHandler((flags) =>
    withRunningClient(
      flags,
      [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
      (client) =>
        Effect.gen(function* () {
          const result = yield* client.bots.create({
            headers: {},
            payload: {
              name: flags.name,
              rolePrompt: flags.rolePrompt,
              ...(Option.isSome(flags.handle) ? { handle: flags.handle.value } : {}),
              ...(Option.isSome(flags.title) ? { title: flags.title.value } : {}),
              ...(Option.isSome(flags.description) ? { description: flags.description.value } : {}),
            },
          });
          if (flags.json) {
            yield* Console.log(formatJson(result));
            return;
          }
          yield* Console.log(`created @${result.bot.handle} (${result.bot.id})`);
        }),
    ),
  ),
);

const botUpdateCommand = Command.make("update", {
  ...projectLocationFlags,
  botId: Argument.String("bot-id").pipe(Argument.withDescription("Bot ID.")),
  name: Flag.String("name").pipe(Flag.optional),
  title: Flag.String("title").pipe(Flag.optional),
  description: Flag.String("description").pipe(Flag.optional),
  archived: Flag.Boolean("archived").pipe(Flag.optional),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Update an existing bot."),
  Command.withHandler((flags) =>
    withRunningClient(
      flags,
      [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
      (client) =>
        Effect.gen(function* () {
          const result = yield* client.bots.update({
            headers: {},
            payload: {
              botId: flags.botId as BotId,
              ...(Option.isSome(flags.name) ? { name: flags.name.value } : {}),
              ...(Option.isSome(flags.title) ? { title: flags.title.value } : {}),
              ...(Option.isSome(flags.description) ? { description: flags.description.value } : {}),
              ...(Option.isSome(flags.archived) ? { archived: flags.archived.value } : {}),
            },
          });
          if (flags.json) {
            yield* Console.log(formatJson(result));
            return;
          }
          yield* Console.log(`updated @${result.bot.handle} (${result.bot.id})`);
        }),
    ),
  ),
);

const botDeleteCommand = Command.make("delete", {
  ...projectLocationFlags,
  botId: Argument.String("bot-id").pipe(Argument.withDescription("Bot ID to delete.")),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Delete a bot."),
  Command.withHandler((flags) =>
    withRunningClient(
      flags,
      [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
      (client) =>
        Effect.gen(function* () {
          const result = yield* client.bots.delete({
            headers: {},
            payload: { botId: flags.botId as BotId },
          });
          if (flags.json) {
            yield* Console.log(formatJson(result));
            return;
          }
          yield* Console.log(
            result.deleted ? `deleted ${flags.botId}` : `not deleted ${flags.botId}`,
          );
        }),
    ),
  ),
);

const botTodayCommand = Command.make("today", {
  ...projectLocationFlags,
  limit: Flag.Int("limit").pipe(Flag.optional),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show the unified Today bot digest."),
  Command.withHandler((flags) =>
    withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
      Effect.gen(function* () {
        const result = yield* client.bots.today({
          headers: {},
          payload: Option.isSome(flags.limit) ? { limit: flags.limit.value } : {},
        });
        if (flags.json) {
          yield* Console.log(formatJson(result));
          return;
        }
        if (result.items.length === 0) {
          yield* Console.log("Nothing pending today.");
          return;
        }
        for (const item of result.items) {
          yield* Console.log(`${item.topic}\t${item.title}\t${item.id}`);
        }
      }),
    ),
  ),
);

const botInboxCommand = Command.make("inbox").pipe(
  Command.withDescription("Inspect and respond to bot inbox items."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id").pipe(Argument.withDescription("Bot ID.")),
      status: Flag.Literals("status", [
        "pending",
        "resolved",
        "dismissed",
        "expired",
      ] as const).pipe(Flag.optional),
      limit: Flag.Int("limit").pipe(Flag.optional),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const status: BotInboxItemStatus | undefined = Option.getOrUndefined(flags.status);
            const result = yield* client.bots.inboxList({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                ...(status !== undefined ? { status } : {}),
                ...(Option.isSome(flags.limit) ? { limit: flags.limit.value } : {}),
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            for (const item of result.items) {
              yield* Console.log(`${item.id}\t${item.status}\t${item.kind}\t${item.title}`);
            }
          }),
        ),
      ),
    ),
    Command.make("respond", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      itemId: Argument.String("item-id"),
      decision: Flag.Literals("decision", [
        "accept",
        "acceptForSession",
        "decline",
        "cancel",
      ] as const).pipe(Flag.optional),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const decision: ProviderApprovalDecision | undefined = Option.getOrUndefined(
              flags.decision,
            );
            const result = yield* client.bots.inboxRespond({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                itemId: flags.itemId as BotInboxItemId,
                ...(decision !== undefined ? { decision } : {}),
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(`${result.item.id}\t${result.item.status}`);
          }),
        ),
      ),
    ),
    Command.make("dismiss", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      itemId: Argument.String("item-id"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.inboxDismiss({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                itemId: flags.itemId as BotInboxItemId,
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(`${result.item.id}\t${result.item.status}`);
          }),
        ),
      ),
    ),
  ]),
);

const botProposalsCommand = Command.make("proposals").pipe(
  Command.withDescription("List and resolve bot instruction/memory proposals."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      status: Flag.Literals("status", ["pending", "applied", "rejected"] as const).pipe(
        Flag.optional,
      ),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const status: BotInstructionProposalStatus | undefined = Option.getOrUndefined(
              flags.status,
            );
            const result = yield* client.bots.proposalsList({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                ...(status !== undefined ? { status } : {}),
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            for (const p of result.proposals) {
              yield* Console.log(`${p.id}\t${p.status}\t${p.targetPath}\t${p.title}`);
            }
          }),
        ),
      ),
    ),
    Command.make("resolve", {
      ...projectLocationFlags,
      proposalId: Argument.String("proposal-id"),
      decision: Flag.Literals("decision", ["apply", "reject"] as const),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.proposalsResolve({
              headers: {},
              payload: { proposalId: flags.proposalId, decision: flags.decision },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(`${result.proposal.id}\t${result.proposal.status}`);
          }),
        ),
      ),
    ),
  ]),
);

const botRoutinesCommand = Command.make("routines").pipe(
  Command.withDescription("List and test-run bot routines."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.routinesList({
              headers: {},
              payload: { botId: flags.botId as BotId },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            for (const r of result.routines) {
              yield* Console.log(`${r.task.id}\t${r.task.enabled ? "on" : "off"}\t${r.task.title}`);
            }
          }),
        ),
      ),
    ),
    Command.make("run", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      taskId: Argument.String("task-id"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.routineRunTest({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                scheduledTaskId: flags.taskId as ScheduledTaskId,
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(formatJson(result));
          }),
        ),
      ),
    ),
  ]),
);

const botMemoryCommand = Command.make("memory").pipe(
  Command.withDescription("List, read, and write bot memory files."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.memoryList({
              headers: {},
              payload: { botId: flags.botId as BotId },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            for (const file of result.files) {
              yield* Console.log(`${file.relativePath}\t${file.byteLength}B\t${file.sha256}`);
            }
          }),
        ),
      ),
    ),
    Command.make("read", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      relativePath: Argument.String("path"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.memoryRead({
              headers: {},
              payload: { botId: flags.botId as BotId, relativePath: flags.relativePath },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(result.file?.content ?? "");
          }),
        ),
      ),
    ),
    Command.make("write", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      relativePath: Argument.String("path"),
      content: Flag.String("content").pipe(Flag.optional),
      file: Flag.String("file").pipe(Flag.optional),
      expectedSha256: Flag.String("expected-sha256").pipe(Flag.optional),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const content = Option.isSome(flags.file)
            ? yield* fs.readFileString(flags.file.value)
            : Option.getOrElse(flags.content, () => "");
          yield* withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
            Effect.gen(function* () {
              const result = yield* client.bots.memoryWrite({
                headers: {},
                payload: {
                  botId: flags.botId as BotId,
                  relativePath: flags.relativePath,
                  content,
                  ...(Option.isSome(flags.expectedSha256)
                    ? { expectedSha256: flags.expectedSha256.value }
                    : {}),
                },
              });
              if (flags.json) {
                yield* Console.log(formatJson(result));
                return;
              }
              yield* Console.log(`wrote ${result.file.relativePath} (${result.file.sha256})`);
            }),
          );
        }),
      ),
    ),
  ]),
);

const botChannelsCommand = Command.make("channels").pipe(
  Command.withDescription("Configure Telegram channels and manage pairings headlessly."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      kind: Flag.Literals("kind", ["telegram", "whatsapp", "slack", "discord"] as const).pipe(
        Flag.optional,
      ),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const channelKind: BotChannelKind | undefined = Option.getOrUndefined(flags.kind);
            const result = yield* client.bots.channelsList({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                ...(channelKind !== undefined ? { channelKind } : {}),
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(`configured=${result.configured}`);
            for (const b of result.bindings) {
              yield* Console.log(
                `${b.id}\t${b.channelKind}\t${b.pairingStatus}\t${b.externalChatId}`,
              );
            }
          }),
        ),
      ),
    ),
    Command.make("telegram-setup", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      tokenStdin: Flag.Boolean("token-stdin").pipe(
        Flag.withDescription("Read Telegram bot token exclusively from stdin (never argv)."),
        Flag.withDefault(false),
      ),
      webhookSecret: Flag.String("webhook-secret").pipe(Flag.optional),
      clearSecrets: Flag.Boolean("clear-secrets").pipe(Flag.withDefault(false)),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        Effect.gen(function* () {
          const botToken = flags.tokenStdin ? yield* readBoundedStdin() : undefined;
          yield* withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
            Effect.gen(function* () {
              const result = yield* client.bots.channelsUpsert({
                headers: {},
                payload: {
                  botId: flags.botId as BotId,
                  channelKind: "telegram",
                  ...(botToken !== undefined ? { botToken } : {}),
                  ...(Option.isSome(flags.webhookSecret)
                    ? { webhookSecret: flags.webhookSecret.value }
                    : {}),
                  ...(flags.clearSecrets ? { clearSecrets: true } : {}),
                },
              });
              if (flags.json) {
                yield* Console.log(formatJson(result));
                return;
              }
              yield* Console.log(`telegram configured=${result.configured}`);
            }),
          );
        }),
      ),
    ),
    Command.make("whatsapp-setup", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      phoneNumberId: Flag.String("phone-number-id").pipe(Flag.optional),
      verifyToken: Flag.String("verify-token").pipe(Flag.optional),
      tokenStdin: Flag.Boolean("token-stdin").pipe(
        Flag.withDescription("Read Meta access token from stdin (never argv)."),
        Flag.withDefault(false),
      ),
      secretStdin: Flag.Boolean("secret-stdin").pipe(
        Flag.withDescription("Read Meta app secret from stdin (never argv)."),
        Flag.withDefault(false),
      ),
      clearSecrets: Flag.Boolean("clear-secrets").pipe(Flag.withDefault(false)),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        Effect.gen(function* () {
          if (flags.tokenStdin && flags.secretStdin) {
            return yield* new BotCliError({
              message:
                "Pass --token-stdin or --secret-stdin one at a time (credentials merge incrementally).",
            });
          }
          const botToken = flags.tokenStdin ? yield* readBoundedStdin() : undefined;
          const webhookSecret = flags.secretStdin ? yield* readBoundedStdin() : undefined;
          yield* withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
            Effect.gen(function* () {
              const result = yield* client.bots.channelsUpsert({
                headers: {},
                payload: {
                  botId: flags.botId as BotId,
                  channelKind: "whatsapp",
                  ...(botToken !== undefined ? { botToken } : {}),
                  ...(webhookSecret !== undefined ? { webhookSecret } : {}),
                  ...(Option.isSome(flags.phoneNumberId)
                    ? { phoneNumberId: flags.phoneNumberId.value }
                    : {}),
                  ...(Option.isSome(flags.verifyToken)
                    ? { verifyToken: flags.verifyToken.value }
                    : {}),
                  ...(flags.clearSecrets ? { clearSecrets: true } : {}),
                },
              });
              yield* Console.log(
                flags.json ? formatJson(result) : `whatsapp configured=${result.configured}`,
              );
            }),
          );
        }),
      ),
    ),
    Command.make("slack-setup", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      tokenStdin: Flag.Boolean("token-stdin").pipe(
        Flag.withDescription("Read Slack bot token from stdin (never argv)."),
        Flag.withDefault(false),
      ),
      secretStdin: Flag.Boolean("secret-stdin").pipe(
        Flag.withDescription("Read Slack signing secret from stdin (never argv)."),
        Flag.withDefault(false),
      ),
      clearSecrets: Flag.Boolean("clear-secrets").pipe(Flag.withDefault(false)),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        Effect.gen(function* () {
          if (flags.tokenStdin && flags.secretStdin) {
            return yield* new BotCliError({
              message:
                "Pass --token-stdin or --secret-stdin one at a time (credentials merge incrementally).",
            });
          }
          const botToken = flags.tokenStdin ? yield* readBoundedStdin() : undefined;
          const signingSecret = flags.secretStdin ? yield* readBoundedStdin() : undefined;
          yield* withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
            Effect.gen(function* () {
              const result = yield* client.bots.channelsUpsert({
                headers: {},
                payload: {
                  botId: flags.botId as BotId,
                  channelKind: "slack",
                  ...(botToken !== undefined ? { botToken } : {}),
                  ...(signingSecret !== undefined ? { signingSecret } : {}),
                  ...(flags.clearSecrets ? { clearSecrets: true } : {}),
                },
              });
              yield* Console.log(
                flags.json ? formatJson(result) : `slack configured=${result.configured}`,
              );
            }),
          );
        }),
      ),
    ),
    Command.make("discord-setup", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      applicationPublicKey: Flag.String("public-key").pipe(Flag.optional),
      tokenStdin: Flag.Boolean("token-stdin").pipe(
        Flag.withDescription("Read Discord bot token from stdin (never argv)."),
        Flag.withDefault(false),
      ),
      clearSecrets: Flag.Boolean("clear-secrets").pipe(Flag.withDefault(false)),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        Effect.gen(function* () {
          const botToken = flags.tokenStdin ? yield* readBoundedStdin() : undefined;
          yield* withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
            Effect.gen(function* () {
              const result = yield* client.bots.channelsUpsert({
                headers: {},
                payload: {
                  botId: flags.botId as BotId,
                  channelKind: "discord",
                  ...(botToken !== undefined ? { botToken } : {}),
                  ...(Option.isSome(flags.applicationPublicKey)
                    ? { applicationPublicKey: flags.applicationPublicKey.value }
                    : {}),
                  ...(flags.clearSecrets ? { clearSecrets: true } : {}),
                },
              });
              yield* Console.log(
                flags.json ? formatJson(result) : `discord configured=${result.configured}`,
              );
            }),
          );
        }),
      ),
    ),
    Command.make("approve-pairing", {
      ...projectLocationFlags,
      bindingId: Argument.String("binding-id"),
      pairingCode: Argument.String("code"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.channelsApprovePairing({
              headers: {},
              payload: { bindingId: flags.bindingId, pairingCode: flags.pairingCode },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(`${result.binding.id}\t${result.binding.pairingStatus}`);
          }),
        ),
      ),
    ),
    Command.make("revoke", {
      ...projectLocationFlags,
      bindingId: Argument.String("binding-id"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.channelsRevoke({
              headers: {},
              payload: { bindingId: flags.bindingId },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            yield* Console.log(`${result.binding.id}\t${result.binding.pairingStatus}`);
          }),
        ),
      ),
    ),
  ]),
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

const botRoomsCommand = Command.make("rooms").pipe(
  Command.withDescription("Manage lead-owned multi-bot rooms."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      leadBotId: Flag.String("lead-bot-id").pipe(Flag.optional),
      includeArchived: Flag.Boolean("include-archived").pipe(Flag.withDefault(false)),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.roomsList({
              headers: {},
              payload: {
                ...(Option.isSome(flags.leadBotId)
                  ? { leadBotId: flags.leadBotId.value as BotId }
                  : {}),
                ...(flags.includeArchived ? { includeArchived: true } : {}),
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            for (const room of result.rooms) {
              yield* Console.log(
                `${room.id}\tlead=${room.leadBotId}\tparticipants=${room.participantBotIds.length}\t${room.name}`,
              );
            }
          }),
        ),
      ),
    ),
    Command.make("create", {
      ...projectLocationFlags,
      name: Argument.String("name"),
      leadBotId: Flag.String("lead-bot-id"),
      participants: Flag.String("participants").pipe(
        Flag.withDescription("Comma-separated participant bot IDs."),
        Flag.optional,
      ),
      projectId: Flag.String("project-id").pipe(Flag.optional),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const participantBotIds = Option.isSome(flags.participants)
              ? flags.participants.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((s) => s as BotId)
              : undefined;
            const result = yield* client.bots.roomsCreate({
              headers: {},
              payload: {
                name: flags.name,
                leadBotId: flags.leadBotId as BotId,
                ...(participantBotIds ? { participantBotIds } : {}),
                ...(Option.isSome(flags.projectId) ? { projectId: flags.projectId.value } : {}),
              },
            });
            yield* Console.log(
              flags.json
                ? formatJson(result)
                : `created room ${result.room.id} (${result.room.name})`,
            );
          }),
        ),
      ),
    ),
    Command.make("send", {
      ...projectLocationFlags,
      roomId: Argument.String("room-id"),
      message: Argument.String("message"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.roomsSend({
              headers: {},
              payload: { roomId: flags.roomId, message: flags.message },
            });
            yield* Console.log(
              flags.json
                ? formatJson(result)
                : `dispatched lead=${result.dispatchedToLead} bots=${result.dispatchedBotIds.join(",")}`,
            );
          }),
        ),
      ),
    ),
  ]),
);

const botWorkCommand = Command.make("work").pipe(
  Command.withDescription("Spawn and inspect isolated git-worktree bot workers."),
  Command.withSubcommands([
    Command.make("list", {
      ...projectLocationFlags,
      botId: Flag.String("bot-id").pipe(Flag.optional),
      parentThreadId: Flag.String("parent-thread-id").pipe(Flag.optional),
      status: Flag.Literals("status", [
        "queued",
        "running",
        "waiting_approval",
        "completed",
        "failed",
        "cancelled",
      ] as const).pipe(Flag.optional),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationReadScope], (client) =>
          Effect.gen(function* () {
            const status: BotWorkStatus | undefined = Option.getOrUndefined(flags.status);
            const result = yield* client.bots.workList({
              headers: {},
              payload: {
                ...(Option.isSome(flags.botId) ? { botId: flags.botId.value as BotId } : {}),
                ...(Option.isSome(flags.parentThreadId)
                  ? { parentThreadId: flags.parentThreadId.value as ThreadId }
                  : {}),
                ...(status !== undefined ? { status } : {}),
              },
            });
            if (flags.json) {
              yield* Console.log(formatJson(result));
              return;
            }
            for (const item of result.items) {
              yield* Console.log(
                `${item.id}\t${item.status}\t${item.workerThreadId}\t${item.title}`,
              );
            }
          }),
        ),
      ),
    ),
    Command.make("spawn", {
      ...projectLocationFlags,
      botId: Argument.String("bot-id"),
      parentThreadId: Flag.String("parent-thread-id"),
      projectId: Flag.String("project-id"),
      title: Flag.String("title"),
      prompt: Flag.String("prompt"),
      baseRef: Flag.String("base-ref").pipe(Flag.optional),
      branch: Flag.String("branch").pipe(Flag.optional),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.workSpawn({
              headers: {},
              payload: {
                botId: flags.botId as BotId,
                parentThreadId: flags.parentThreadId as ThreadId,
                projectId: flags.projectId,
                title: flags.title,
                prompt: flags.prompt,
                ...(Option.isSome(flags.baseRef) ? { baseRef: flags.baseRef.value } : {}),
                ...(Option.isSome(flags.branch) ? { branch: flags.branch.value } : {}),
              },
            });
            yield* Console.log(
              flags.json
                ? formatJson(result)
                : `spawned ${result.item.id} thread=${result.item.workerThreadId}`,
            );
          }),
        ),
      ),
    ),
    Command.make("cancel", {
      ...projectLocationFlags,
      workId: Argument.String("work-id"),
      json: jsonFlag,
    }).pipe(
      Command.withHandler((flags) =>
        withRunningClient(flags, [AuthOrchestrationOperateScope], (client) =>
          Effect.gen(function* () {
            const result = yield* client.bots.workCancel({
              headers: {},
              payload: { workId: flags.workId },
            });
            yield* Console.log(
              flags.json ? formatJson(result) : `${result.item.id}\t${result.item.status}`,
            );
          }),
        ),
      ),
    ),
  ]),
);

export const botCommand = Command.make("bot").pipe(
  Command.withDescription(
    "Manage bots, Today digest, inbox, proposals, routines, memory, channels, rooms, work, and automation sends.",
  ),
  Command.withSubcommands([
    botListCommand,
    botCreateCommand,
    botUpdateCommand,
    botDeleteCommand,
    botTodayCommand,
    botInboxCommand,
    botProposalsCommand,
    botRoutinesCommand,
    botMemoryCommand,
    botChannelsCommand,
    botRoomsCommand,
    botWorkCommand,
    botSendCommand,
    botStatusCommand,
  ]),
);
