import { TextGenerationError } from "@t3tools/contracts/git";
import { InferenceServerId } from "@t3tools/contracts/inference";
import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";
import { settingsSecretLiteral } from "@t3tools/contracts/settingsSecretValue";
import {
  OpenKodoSettings,
  type OpenKodoHarness,
  parseOpenKodoBaseUrl,
} from "@t3tools/provider-openkodo/settings";
import { OPENKODO_DRIVER_KIND } from "@t3tools/provider-openkodo/client";
import {
  fetchOpenKodoCatalog,
  filterOpenKodoModelsForHarness,
  formatOpenKodoEffortLabel,
  openKodoEffortsForHarness,
  toOpenKodoManagedModels,
  toOpenKodoServerModels,
  wrapOpenKodoAdapter,
  fetchOpenKodoUsage,
  type OpenKodoModel,
} from "@t3tools/provider-openkodo/server";
import { OpenCodeSettings } from "@t3tools/provider-opencode/settings";
import {
  makeOpenCodeOrchestrationAdapter,
  type OpenCodeDriverEnv,
} from "@t3tools/provider-opencode/server/driver";
import { PiSettings } from "@t3tools/provider-pi/settings";
import type { PiAdapterDriverEnv } from "@t3tools/provider-pi/server";
import * as InferenceGateway from "@t3tools/provider-core/server/inferenceGateway";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { ProviderAdapterDriverCreateError } from "@t3tools/provider-core/server/adapterDriver";
import type { ProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import { providerProbeEnvironment } from "@t3tools/provider-core/server/snapshotProbe";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HttpClient from "effect/http/HttpClient";

import {
  ClaudeProviderCapabilities,
  type ClaudeAdapterDriverEnv,
} from "../../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import {
  CodexProviderCapabilities,
  type CodexAdapterDriverEnv,
} from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { TEXT_GENERATOR_DRIVERS } from "../../textGeneration/textGeneratorDrivers.ts";
import type { ClaudeModelCatalog } from "../ClaudeModelCatalog.ts";

const decodeOpenKodoSettings = Schema.decodeSync(OpenKodoSettings);
const decodePiSettings = Schema.decodeSync(PiSettings);
const decodeOpenCodeSettings = Schema.decodeSync(OpenCodeSettings);
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);
const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const OPENKODO_SERVER_ID = InferenceServerId.make("openkodo");
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: OPENKODO_DRIVER_KIND,
  packageName: null,
});

const HARNESS_META: Readonly<
  Record<
    OpenKodoHarness,
    { readonly label: string; readonly command: string; readonly modelSlugPrefix: string }
  >
> = {
  pi: { label: "Pi", command: "pi", modelSlugPrefix: "t3-openkodo/" },
  opencode: { label: "OpenCode", command: "opencode", modelSlugPrefix: "t3-openkodo/" },
  claudeAgent: { label: "Claude Code", command: "claude", modelSlugPrefix: "" },
  codex: { label: "Codex", command: "codex", modelSlugPrefix: "" },
};

const HARNESS_SEMVER_PATTERN = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/;

export type OpenKodoDriverEnv =
  | PiAdapterDriverEnv
  | OpenCodeDriverEnv
  | ClaudeAdapterDriverEnv
  | CodexAdapterDriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path;

function resolveApiKey(config: OpenKodoSettings, processEnv: NodeJS.ProcessEnv): string {
  const configured = settingsSecretLiteral(config.apiKey).trim();
  if (configured.length > 0) return configured;
  return processEnv.OPENKODO_API_KEY?.trim() ?? "";
}

function makeOpenKodoGatewayAccess(input: {
  readonly harness: OpenKodoHarness;
  readonly apiKey: string;
  readonly apiV1Url: string | undefined;
  readonly catalogRef: Ref.Ref<ReadonlyArray<OpenKodoModel>>;
}): InferenceGateway.InferenceGatewayAccess["Service"] {
  const resolveServer = Effect.gen(function* () {
    if (!input.apiKey || !input.apiV1Url) {
      return {
        managed: false as const,
        reason: "OpenKodo is missing a valid API key or base URL.",
      };
    }
    const models = filterOpenKodoModelsForHarness(yield* Ref.get(input.catalogRef), input.harness);
    if (models.length === 0) {
      return {
        managed: false as const,
        reason: "OpenKodo has not loaded models for this harness yet.",
      };
    }
    return {
      managed: true as const,
      server: {
        serverId: OPENKODO_SERVER_ID,
        displayName: "OpenKodo",
        models: toOpenKodoManagedModels(models),
      },
    };
  });
  const credential =
    input.apiKey && input.apiV1Url
      ? {
          serverId: OPENKODO_SERVER_ID,
          baseUrl: input.apiV1Url,
          token: input.apiKey,
        }
      : undefined;
  const managedCredential = Effect.gen(function* () {
    if (!credential) return undefined;
    const resolution = yield* resolveServer;
    return resolution.managed ? { server: resolution.server, credential } : undefined;
  });
  return InferenceGateway.InferenceGatewayAccess.of({
    resolve: Effect.fn("InferenceGateway.InferenceGatewayAccess.resolve")(function* () {
      return yield* resolveServer;
    }),
    managedServer: Effect.fn("InferenceGateway.InferenceGatewayAccess.managedServer")(function* () {
      const resolution = yield* resolveServer;
      return resolution.managed ? resolution.server : undefined;
    }),
    backgroundCredential: Effect.fn("InferenceGateway.InferenceGatewayAccess.backgroundCredential")(
      function* () {
        return yield* managedCredential;
      },
    ),
    instanceCredential: Effect.fn("InferenceGateway.InferenceGatewayAccess.instanceCredential")(
      function* () {
        return yield* managedCredential;
      },
    ),
    attributeSessions: Effect.fn("InferenceGateway.InferenceGatewayAccess.attributeSessions")(
      function* () {},
    ),
  });
}

function withOpenKodoGatewaySession(
  parent: McpProviderSessions.McpProviderSessions["Service"],
  credential:
    | { readonly serverId: string; readonly baseUrl: string; readonly token: string }
    | undefined,
): McpProviderSessions.McpProviderSessions["Service"] {
  if (!credential) return parent;
  return McpProviderSessions.McpProviderSessions.of({
    ...parent,
    read: Effect.fn("McpProviderSessions.McpProviderSessions.read")(function* (threadId) {
      const session = yield* parent.read(threadId);
      return session === undefined ? undefined : { ...session, inferenceGateway: credential };
    }),
  });
}

function buildClaudeModelCatalog(models: ReadonlyArray<OpenKodoModel>): ClaudeModelCatalog {
  return {
    models: filterOpenKodoModelsForHarness(models, "claudeAgent").map((model, index) => {
      const efforts = openKodoEffortsForHarness(model.reasoningEfforts, "claudeAgent");
      const defaultEffort = efforts.includes("medium")
        ? "medium"
        : efforts.includes("high")
          ? "high"
          : efforts[0];
      return {
        model: {
          slug: model.id,
          name: model.name,
          subProvider: model.subProvider ?? "OpenKodo",
          isCustom: false,
          ...(index === 0 ? { isDefault: true } : {}),
          capabilities: createModelCapabilities({
            optionDescriptors:
              efforts.length === 0
                ? []
                : [
                    {
                      id: "effort",
                      label: "Reasoning",
                      type: "select",
                      options: efforts.map((effort) => ({
                        id: effort,
                        label: formatOpenKodoEffortLabel(effort),
                        ...(effort === defaultEffort ? { isDefault: true } : {}),
                      })),
                    },
                  ],
          }),
        },
        runtime:
          model.contextWindow === undefined
            ? {}
            : { fixedContextWindowTokens: model.contextWindow },
        compatibility: {},
      };
    }),
  };
}

function pickClaudeTierEnv(models: ReadonlyArray<OpenKodoModel>): ReadonlyArray<{
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
}> {
  const usable = filterOpenKodoModelsForHarness(models, "claudeAgent");
  const fallback = usable[0]?.id;
  if (!fallback) return [];
  const pick = (needle: string) =>
    usable.find((model) => model.id.toLowerCase().includes(needle))?.id ?? fallback;
  return [
    { name: "ANTHROPIC_DEFAULT_OPUS_MODEL", value: pick("opus"), sensitive: false },
    { name: "ANTHROPIC_DEFAULT_SONNET_MODEL", value: pick("sonnet"), sensitive: false },
    { name: "ANTHROPIC_DEFAULT_HAIKU_MODEL", value: pick("haiku"), sensitive: false },
  ];
}

const probeHarnessBinary = Effect.fn("OpenKodoDriver.probeHarnessBinary")(function* (input: {
  readonly command: string;
  readonly env: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const resolved = yield* resolveCommandPath(input.command, { env: input.env }).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (resolved === null) return { installed: false as const, version: null };
  const version = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(resolved, ["--version"], {
          env: input.env,
          extendEnv: false,
          stdin: "ignore",
          stderr: "pipe",
          stdout: "pipe",
        }),
      );
      const output = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.timeoutOption("4 seconds"),
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const text = Option.getOrElse(output, () => "");
      return HARNESS_SEMVER_PATTERN.exec(text)?.[1] ?? null;
    }),
  ).pipe(Effect.orElseSucceed(() => null));
  return { installed: true as const, version };
});

function buildInitialOpenKodoSnapshot(
  config: OpenKodoSettings,
  checkedAt: string,
): Omit<ServerProvider, "instanceId" | "driver"> {
  return {
    enabled: config.enabled,
    installed: false,
    version: null,
    status: config.enabled ? "warning" : "disabled",
    auth: { status: "unknown" },
    checkedAt,
    supportsTextGeneration: false,
    message: config.enabled ? "Checking OpenKodo..." : "OpenKodo is disabled in mncode settings.",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

export const OpenKodoDriver: ProviderDriver<OpenKodoSettings, OpenKodoDriverEnv> = {
  driverKind: OPENKODO_DRIVER_KIND,
  metadata: {
    displayName: "OpenKodo",
    supportsMultipleInstances: true,
  },
  configSchema: OpenKodoSettings,
  defaultConfig: (): OpenKodoSettings => decodeOpenKodoSettings({}),
  create: Effect.fn("OpenKodoDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const httpClient = yield* HttpClient.HttpClient;
    const homeDir = yield* HostProcess.HomeDirectory;
    const hostEnv = yield* HostProcess.Environment;
    const parentMcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const processEnv = yield* mergeProviderInstanceEnvironment(environment, hostEnv);

    const harness = config.harness;
    const meta = HARNESS_META[harness];
    const effectiveBinaryPath = config.binaryPath.trim()
      ? expandHomePath(config.binaryPath.trim(), homeDir)
      : "";
    const parsedUrl = parseOpenKodoBaseUrl(config.baseUrl);
    const apiKey = resolveApiKey(config, processEnv);
    const effectiveConfig: OpenKodoSettings = {
      ...config,
      enabled,
      binaryPath: effectiveBinaryPath,
    };

    const continuationIdentity = {
      driverKind: OPENKODO_DRIVER_KIND,
      continuationKey: `openkodo:instance:${instanceId}:${harness}`,
    };
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: OPENKODO_DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });

    const catalogRef = yield* Ref.make<ReadonlyArray<OpenKodoModel>>([]);
    const harnessVersionRef = yield* Ref.make<string | undefined>(undefined);
    let readCurrentModels: Effect.Effect<ReadonlyArray<ServerProviderModel>> = Effect.succeed([]);

    const gatewayAccess = makeOpenKodoGatewayAccess({
      harness,
      apiKey,
      apiV1Url: parsedUrl.ok ? parsedUrl.apiV1Url : undefined,
      catalogRef,
    });
    const gatewayCredential =
      apiKey && parsedUrl.ok
        ? { serverId: OPENKODO_SERVER_ID, baseUrl: parsedUrl.apiV1Url, token: apiKey }
        : undefined;
    const scopedMcpSessions = withOpenKodoGatewaySession(parentMcpSessions, gatewayCredential);

    const ensureConfigured: Effect.Effect<void, string> = !parsedUrl.ok
      ? Effect.fail(parsedUrl.error)
      : !apiKey
        ? Effect.fail("Add your OpenKodo API key in Settings → Providers.")
        : Effect.void;

    const getContextWindow = (modelId: string) => {
      // Read synchronously from the latest catalog snapshot cached by checkProvider.
      return latestCatalog.find((model) => model.id === modelId)?.contextWindow;
    };
    let latestCatalog: ReadonlyArray<OpenKodoModel> = [];

    const innerAdapter =
      harness === "pi"
        ? yield* makeLazyProviderAdapter({
            instanceId,
            driver: "pi" as typeof OPENKODO_DRIVER_KIND,
            planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
            loadModule: () => import("@t3tools/provider-pi/server"),
            create: ({ PiAdapterDriver: driver }) =>
              driver.create({
                instanceId,
                displayName,
                accentColor,
                environment,
                enabled,
                inferenceServerId: OPENKODO_SERVER_ID,
                config: decodePiSettings({
                  enabled,
                  binaryPath: effectiveBinaryPath || "pi",
                  launchArgs: config.launchArgs,
                  toolProfile: "full",
                  customModels: [],
                }),
              }),
          }).pipe(
            Effect.provideService(InferenceGateway.InferenceGatewayAccess, gatewayAccess),
            Effect.provideService(McpProviderSessions.McpProviderSessions, scopedMcpSessions),
          )
        : harness === "opencode"
          ? (yield* makeOpenCodeOrchestrationAdapter({
              instanceId,
              displayName,
              accentColor,
              environment,
              enabled,
              config: decodeOpenCodeSettings({
                enabled,
                binaryPath: effectiveBinaryPath,
                serverUrl: "",
                serverPassword: "",
                customModels: [],
              }),
            }).pipe(
              Effect.provideService(InferenceGateway.InferenceGatewayAccess, gatewayAccess),
              Effect.provideService(McpProviderSessions.McpProviderSessions, scopedMcpSessions),
            )).orchestrationAdapter
          : harness === "claudeAgent"
            ? yield* makeLazyProviderAdapter({
                instanceId,
                driver: "claudeAgent" as typeof OPENKODO_DRIVER_KIND,
                hasNeedsOwnTurn: true,
                getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
                planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
                loadModule: () => import("../../orchestration-v2/Adapters/ClaudeAdapter.ts"),
                create: ({ createClaudeAdapter }) => {
                  if (!parsedUrl.ok) {
                    return Effect.fail(
                      new ProviderAdapterDriverCreateError({
                        driver: "claudeAgent" as typeof OPENKODO_DRIVER_KIND,
                        instanceId,
                        detail: parsedUrl.error,
                      }),
                    );
                  }
                  const claudeEnv: ResolvedProviderInstanceEnvironment = [
                    ...environment,
                    { name: "ANTHROPIC_BASE_URL", value: parsedUrl.baseUrl, sensitive: false },
                    { name: "ANTHROPIC_AUTH_TOKEN", value: apiKey, sensitive: true },
                    { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
                    { name: "CLAUDE_CODE_OAUTH_TOKEN", value: "", sensitive: false },
                    ...pickClaudeTierEnv(latestCatalog),
                  ];
                  return createClaudeAdapter(
                    {
                      instanceId,
                      displayName,
                      accentColor,
                      environment: claudeEnv,
                      enabled,
                      config: decodeClaudeSettings({
                        enabled,
                        binaryPath: effectiveBinaryPath,
                        homePath: "",
                        launchArgs: config.launchArgs,
                        customModels: [],
                      }),
                    },
                    {
                      onUsageLimits: () => Effect.void,
                      modelCatalog: Ref.get(catalogRef).pipe(Effect.map(buildClaudeModelCatalog)),
                    },
                  );
                },
              })
            : yield* makeLazyProviderAdapter({
                instanceId,
                driver: "codex" as typeof OPENKODO_DRIVER_KIND,
                checksVersionAtHandshake: true,
                requiresInstallationWhileRunning: true,
                hasNeedsOwnTurn: true,
                getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
                planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
                loadModule: () => import("../../orchestration-v2/Adapters/CodexAdapter.ts"),
                create: ({ createCodexAdapter }) =>
                  createCodexAdapter(
                    {
                      instanceId,
                      displayName,
                      accentColor,
                      environment,
                      enabled,
                      inferenceServerId: OPENKODO_SERVER_ID,
                      config: decodeCodexSettings({
                        enabled,
                        binaryPath: effectiveBinaryPath,
                        homePath: "",
                        launchArgs: config.launchArgs,
                        customModels: [],
                      }),
                    },
                    {
                      onUsageLimits: () => Effect.void,
                      models: readCurrentModels,
                      codexVersion: Ref.get(harnessVersionRef),
                    },
                  ),
              }).pipe(
                Effect.provideService(InferenceGateway.InferenceGatewayAccess, gatewayAccess),
                Effect.provideService(McpProviderSessions.McpProviderSessions, scopedMcpSessions),
              );

    const orchestrationAdapter = wrapOpenKodoAdapter({
      inner: innerAdapter,
      innerDriver: harness as typeof OPENKODO_DRIVER_KIND,
      harness,
      modelSlugPrefix: meta.modelSlugPrefix,
      getContextWindow,
      ensureConfigured,
    });

    const textGeneration = TextGenerationOperations.fromRunner(
      "OpenKodo",
      TextGenerationOperations.withoutInvestigation("OpenKodo", (request) => {
        if (!parsedUrl.ok) {
          return Effect.fail(
            new TextGenerationError({ operation: request.operation, detail: parsedUrl.error }),
          );
        }
        if (!apiKey) {
          return Effect.fail(
            new TextGenerationError({
              operation: request.operation,
              detail: "Add your OpenKodo API key in Settings → Providers.",
            }),
          );
        }
        return TEXT_GENERATOR_DRIVERS.openaiCompatible
          .generate(
            { baseUrl: parsedUrl.apiV1Url, apiKey, label: "OpenKodo" },
            request.modelSelection.model,
            request.prompt,
          )
          .pipe(
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.mapError(
              (error) =>
                new TextGenerationError({
                  operation: request.operation,
                  detail: error.detail,
                  cause: error,
                }),
            ),
            Effect.flatMap((text) =>
              TextGenerationOperations.decodeJsonReply(request, "OpenKodo", text),
            ),
          );
      }),
    );

    const checkProvider = Effect.gen(function* () {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (!effectiveConfig.enabled) {
        return stampIdentity(buildInitialOpenKodoSnapshot(effectiveConfig, checkedAt));
      }
      const command = effectiveBinaryPath || meta.command;
      const probe = yield* probeHarnessBinary({
        command,
        env: providerProbeEnvironment(processEnv),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      );
      if (probe.version !== null) {
        yield* Ref.set(harnessVersionRef, probe.version);
      }
      if (!probe.installed) {
        return stampIdentity({
          enabled,
          installed: false,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          checkedAt,
          supportsTextGeneration: false,
          message: `OpenKodo uses ${meta.label} (${command}), which is not installed. Install it or pick another harness in Settings → Providers.`,
          models: [],
          slashCommands: [],
          skills: [],
        });
      }
      if (!parsedUrl.ok) {
        return stampIdentity({
          enabled,
          installed: true,
          version: probe.version,
          status: "error",
          auth: { status: "unknown" },
          checkedAt,
          supportsTextGeneration: false,
          message: parsedUrl.error,
          models: [],
          slashCommands: [],
          skills: [],
        });
      }
      if (!apiKey) {
        return stampIdentity({
          enabled,
          installed: true,
          version: probe.version,
          status: "warning",
          auth: { status: "unauthenticated", label: "API key required" },
          checkedAt,
          supportsTextGeneration: false,
          message: "Add your OpenKodo API key from openkodo.ai/dashboard.",
          models: [],
          slashCommands: [],
          skills: [],
        });
      }

      const [catalogResult, usageResult] = yield* Effect.all(
        [
          fetchOpenKodoCatalog({ baseUrl: parsedUrl.baseUrl, apiKey }).pipe(
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.result,
          ),
          fetchOpenKodoUsage({ baseUrl: parsedUrl.baseUrl, apiKey }).pipe(
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.result,
          ),
        ],
        { concurrency: "unbounded" },
      );

      const unauthorized =
        (catalogResult._tag === "Failure" && catalogResult.failure.kind === "unauthorized") ||
        (usageResult._tag === "Failure" && usageResult.failure.kind === "unauthorized");
      if (unauthorized) {
        latestCatalog = [];
        yield* Ref.set(catalogRef, []);
        return stampIdentity({
          enabled,
          installed: true,
          version: probe.version,
          status: "error",
          auth: { status: "unauthenticated", label: "Invalid API key" },
          checkedAt,
          supportsTextGeneration: false,
          message: "OpenKodo rejected this API key. Check your key at openkodo.ai/dashboard.",
          models: [],
          slashCommands: [],
          skills: [],
        });
      }

      const catalogSucceeded = catalogResult._tag === "Success";
      const usageSucceeded = usageResult._tag === "Success";
      if (catalogSucceeded) {
        latestCatalog = catalogResult.success;
        yield* Ref.set(catalogRef, catalogResult.success);
      }
      const catalog = yield* Ref.get(catalogRef);
      const harnessModels = filterOpenKodoModelsForHarness(catalog, harness);
      const models = toOpenKodoServerModels(harnessModels, harness, config.customModels);
      const usage = usageSucceeded ? usageResult.success : undefined;
      const plan = usage?.plan;
      const usageLimits =
        usage?.usageLimits ?? makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });

      const catalogFailed = !catalogSucceeded;
      const status = catalogFailed || harnessModels.length === 0 ? "warning" : "ready";
      const message = catalogFailed
        ? catalogResult.failure.message
        : harnessModels.length === 0
          ? `OpenKodo returned no models compatible with ${meta.label}. Try Pi or OpenCode.`
          : undefined;
      const authenticated = catalogSucceeded || usageSucceeded;

      return stampIdentity({
        enabled,
        installed: true,
        version: probe.version,
        status,
        auth: authenticated
          ? {
              status: "authenticated",
              type: "apiKey",
              label: plan ? `OpenKodo ${plan}` : "OpenKodo",
              ...(usage?.email ? { email: usage.email } : {}),
              ...(plan ? { subscriptionType: plan } : {}),
            }
          : { status: "unknown" },
        checkedAt,
        supportsTextGeneration: authenticated && models.length > 0,
        ...(message === undefined ? {} : { message }),
        models,
        usageLimits,
        slashCommands: [],
        skills: [],
      });
    });

    const checkUsageLimits = Effect.gen(function* () {
      if (!effectiveConfig.enabled || !parsedUrl.ok || !apiKey) return undefined;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const usageResult = yield* fetchOpenKodoUsage({ baseUrl: parsedUrl.baseUrl, apiKey }).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.result,
      );
      if (usageResult._tag === "Failure") {
        return makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });
      }
      const usage = usageResult.success;
      return {
        usageLimits: usage.usageLimits,
        ...(usage.email || usage.plan
          ? {
              auth: {
                ...(usage.email ? { email: usage.email } : {}),
                ...(usage.plan ? { label: `OpenKodo ${usage.plan}` } : {}),
              },
            }
          : {}),
      };
    });

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<OpenKodoSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        DateTime.now.pipe(
          Effect.map((now) =>
            stampIdentity(buildInitialOpenKodoSnapshot(settings.provider, DateTime.formatIso(now))),
          ),
        ),
      checkProvider,
      checkUsageLimits,
      recoverUsageOnInterval: true,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: OPENKODO_DRIVER_KIND,
            instanceId,
            detail: "Failed to build OpenKodo snapshot.",
            cause,
          }),
      ),
    );
    readCurrentModels = snapshot.getSnapshot.pipe(Effect.map((current) => current.models));

    return {
      instanceId,
      driverKind: OPENKODO_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
