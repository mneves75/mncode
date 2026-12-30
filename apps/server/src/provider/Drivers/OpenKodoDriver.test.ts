import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import { OpenKodoSettings } from "@t3tools/provider-openkodo/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vite-plus/test";

import { ServerConfig } from "../../config.ts";
import { ClaudeAgentSdkQueryRunner } from "../../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import { CodexAppServerClientFactory } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderInstallationGate from "../ProviderInstallationGate.ts";
import { OpenKodoDriver } from "./OpenKodoDriver.ts";

const decodeOpenKodoSettings = Schema.decodeSync(OpenKodoSettings);
const instanceId = ProviderInstanceId.make("openkodo");

function makeFakeHost(cacheDir: string) {
  const settings = { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false };
  return ProviderHost.ProviderHost.of({
    paths: {
      cwd: cacheDir,
      baseDir: cacheDir,
      stateDir: cacheDir,
      providerStatusCacheDir: cacheDir,
      attachmentsDir: cacheDir,
    },
    settings: {
      get: Effect.succeed(settings),
      withSnapshot: (use) => use(settings),
      changes: Stream.empty,
      subscribe: Effect.succeed(Stream.empty),
    },
    shouldRunBackgroundWork: () => Effect.succeed(true),
    resolveAttachmentPath: () => null,
    credentials: () => Effect.die("unused"),
    compatibility: () => Effect.undefined,
  });
}

function makeFakeSpawner(versionText: string) {
  return ChildProcessSpawner.make(() =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(12345),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(versionText)),
        stderr: Stream.empty,
        all: Stream.make(new TextEncoder().encode(versionText)),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    ),
  );
}

const makeFakeEnvLayer = (input: {
  readonly binDir: string;
  readonly httpClient: HttpClient.HttpClient;
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly versionText?: string;
}) =>
  Layer.mergeAll(
    NodeServices.layer,
    McpProviderSessions.layer,
    Layer.succeed(ProviderHost.ProviderHost, makeFakeHost(input.binDir)),
    Layer.succeed(HttpClient.HttpClient, input.httpClient),
    Layer.succeed(HostProcess.Environment, {
      PATH: input.binDir,
      HOME: input.binDir,
    } as NodeJS.ProcessEnv),
    Layer.succeed(HostProcess.HomeDirectory, input.binDir),
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      input.spawner ?? makeFakeSpawner(input.versionText ?? "1.10.0\n"),
    ),
    Layer.succeed(ClaudeAgentSdkQueryRunner, {} as never),
    Layer.succeed(CodexAppServerClientFactory, {} as never),
    Layer.succeed(Digest.Digest, {} as never),
    Layer.succeed(SecureRandom.SecureRandom, {} as never),
    Layer.succeed(IdAllocator.IdAllocatorV2, {} as never),
    Layer.succeed(OpenCodeRuntime.OpenCodeRuntime, {} as never),
    Layer.succeed(PortScanner.PortDiscovery, {} as never),
    Layer.succeed(ProviderEventLoggers.ProviderEventLoggers, {} as never),
    Layer.succeed(ProviderInstallationGate.ProviderInstallationGate, {} as never),
    Layer.succeed(ProviderLatestVersions.ProviderLatestVersions, {} as never),
    Layer.succeed(ServerConfig, {} as never),
    Layer.succeed(ServerSettings.ServerSettingsService, {} as never),
  );

describe("OpenKodoDriver", () => {
  it.live("skips harness probing and HTTP requests when disabled", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const binDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openkodo-disabled-" });
        const http = HttpClient.make(() => Effect.die("must not call HTTP"));
        const spawner = ChildProcessSpawner.make(() => Effect.die("must not spawn harness"));
        const instance = yield* OpenKodoDriver.create({
          instanceId,
          displayName: "OpenKodo",
          environment: [],
          enabled: false,
          config: decodeOpenKodoSettings({ enabled: true, apiKey: "ok_live_test", harness: "pi" }),
        }).pipe(Effect.provide(makeFakeEnvLayer({ binDir, httpClient: http, spawner })));
        const snap = yield* instance.snapshot.refresh;
        expect(snap.enabled).toBe(false);
        expect(snap.status).toBe("disabled");
        expect(snap.auth.status).toBe("unknown");
        expect(snap.supportsTextGeneration).toBe(false);
        expect(snap.models).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("requires live authenticated responses across 503, 200, and 401 transitions", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const binDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openkodo-503-" });
        const fakePi = path.join(binDir, "pi");
        yield* fs.writeFileString(fakePi, "#!/bin/sh\necho 1.10.0\n");
        yield* fs.chmod(fakePi, 0o755);

        let mode: "503" | "200" | "401" = "503";
        const http = HttpClient.make((request) => {
          const url = new URL(request.url);
          if (mode === "503") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 })),
            );
          }
          if (mode === "401") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }),
              ),
            );
          }
          if (url.pathname === "/v1/models") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    data: [{ id: "deepseek-v4.1-flash-1214", name: "DeepSeek", context_length: 1 }],
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          if (url.pathname === "/api/public/models") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    models: [
                      {
                        code: "deepseek-v4.1-flash-1214",
                        kind: "chat",
                        is_active: true,
                        capabilities: ["text"],
                      },
                    ],
                  }),
                  { status: 200 },
                ),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 })),
          );
        });
        const instance = yield* OpenKodoDriver.create({
          instanceId,
          displayName: "OpenKodo",
          environment: [],
          enabled: true,
          config: decodeOpenKodoSettings({
            enabled: true,
            apiKey: "ok_live_valid",
            harness: "pi",
          }),
        }).pipe(Effect.provide(makeFakeEnvLayer({ binDir, httpClient: http })));

        const initial503 = yield* instance.snapshot.refresh;
        expect(initial503.status).toBe("warning");
        expect(initial503.auth.status).toBe("unknown");
        expect(initial503.supportsTextGeneration).toBe(false);
        expect(initial503.models).toEqual([]);

        mode = "200";
        const ok = yield* instance.snapshot.refresh;
        expect(ok.status).toBe("ready");
        expect(ok.auth.status).toBe("authenticated");
        expect(ok.supportsTextGeneration).toBe(true);
        expect(ok.models).toHaveLength(1);

        mode = "503";
        const after200 = yield* instance.snapshot.refresh;
        expect(after200.status).toBe("warning");
        expect(after200.auth.status).toBe("unknown");
        expect(after200.supportsTextGeneration).toBe(false);

        mode = "401";
        const rejected = yield* instance.snapshot.refresh;
        expect(rejected.status).toBe("error");
        expect(rejected.auth.status).toBe("unauthenticated");
        expect(rejected.supportsTextGeneration).toBe(false);
        expect(rejected.models).toEqual([]);

        mode = "503";
        const after401 = yield* instance.snapshot.refresh;
        expect(after401.status).toBe("warning");
        expect(after401.auth.status).toBe("unknown");
        expect(after401.supportsTextGeneration).toBe(false);
        expect(after401.models).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports not installed when harness binary is missing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const binDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openkodo-empty-" });
        const http = HttpClient.make(() => Effect.die("must not call HTTP"));
        const instance = yield* OpenKodoDriver.create({
          instanceId,
          displayName: "OpenKodo",
          environment: [],
          enabled: true,
          config: decodeOpenKodoSettings({ enabled: true, apiKey: "ok_live_test", harness: "pi" }),
        }).pipe(Effect.provide(makeFakeEnvLayer({ binDir, httpClient: http })));
        const snap = yield* instance.snapshot.refresh;
        expect(snap.installed).toBe(false);
        expect(snap.status).toBe("error");
        expect(snap.message).toContain("Pi");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("warns when API key is missing and fails on 401", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const binDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openkodo-bin-" });
        const fakePi = path.join(binDir, "pi");
        yield* fs.writeFileString(fakePi, "#!/bin/sh\necho 1.10.0\n");
        yield* fs.chmod(fakePi, 0o755);

        const http = HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }),
            ),
          ),
        );

        const unconfigured = yield* OpenKodoDriver.create({
          instanceId,
          displayName: "OpenKodo",
          environment: [],
          enabled: true,
          config: decodeOpenKodoSettings({ enabled: true, harness: "pi" }),
        }).pipe(Effect.provide(makeFakeEnvLayer({ binDir, httpClient: http })));
        const warnSnap = yield* unconfigured.snapshot.refresh;
        expect(warnSnap.installed).toBe(true);
        expect(warnSnap.status).toBe("warning");
        expect(warnSnap.auth.status).toBe("unauthenticated");

        const invalid = yield* OpenKodoDriver.create({
          instanceId,
          displayName: "OpenKodo",
          environment: [],
          enabled: true,
          config: decodeOpenKodoSettings({
            enabled: true,
            apiKey: "ok_live_invalid",
            harness: "pi",
          }),
        }).pipe(Effect.provide(makeFakeEnvLayer({ binDir, httpClient: http })));
        const errSnap = yield* invalid.snapshot.refresh;
        expect(errSnap.status).toBe("error");
        expect(errSnap.auth.status).toBe("unauthenticated");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "loads filtered chat models, usage limits, and generates text via OpenAI-compatible HTTP",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const binDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openkodo-ready-" });
          const fakePi = path.join(binDir, "pi");
          yield* fs.writeFileString(fakePi, "#!/bin/sh\necho 1.10.0\n");
          yield* fs.chmod(fakePi, 0o755);

          const http = HttpClient.make((request) => {
            const url = new URL(request.url);
            if (url.pathname === "/v1/models") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      data: [
                        {
                          id: "deepseek-v4.1-flash-1214",
                          name: "DeepSeek V4.1 Flash 1214",
                          context_length: 1_000_000,
                          max_output_tokens: 393_216,
                          reasoning_efforts: ["none", "low", "high", "max"],
                        },
                        { id: "kling-3.0", name: "Kling 3.0", context_length: 1_000_000 },
                      ],
                    }),
                    { status: 200 },
                  ),
                ),
              );
            }
            if (url.pathname === "/api/public/models") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      models: [
                        {
                          code: "deepseek-v4.1-flash-1214",
                          provider: "deepseek",
                          kind: "chat",
                          is_active: true,
                          capabilities: ["text", "vision", "tools", "responses", "anthropic"],
                        },
                        { code: "kling-3.0", kind: "video", is_active: true },
                      ],
                    }),
                    { status: 200 },
                  ),
                ),
              );
            }
            if (url.pathname === "/api/plugin/usage") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      email: "dev@example.com",
                      plan: "Pro",
                      window_5h_used_pct: 12.5,
                      resets_5h_at: "2026-12-29T20:00:00Z",
                      window_7d_used_pct: 30,
                      resets_7d_at: "2027-01-03T00:00:00Z",
                      plan_used_pct: 45,
                      period_end: "2027-01-15T00:00:00Z",
                    }),
                    { status: 200 },
                  ),
                ),
              );
            }
            if (url.pathname === "/v1/chat/completions") {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      choices: [
                        {
                          finish_reason: "stop",
                          message: { content: '{"title":"OpenKodo Test Title"}' },
                        },
                      ],
                    }),
                    { status: 200 },
                  ),
                ),
              );
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
            );
          });

          const instance = yield* OpenKodoDriver.create({
            instanceId,
            displayName: "OpenKodo",
            environment: [],
            enabled: true,
            config: decodeOpenKodoSettings({
              enabled: true,
              apiKey: "ok_live_valid",
              harness: "pi",
            }),
          }).pipe(Effect.provide(makeFakeEnvLayer({ binDir, httpClient: http })));

          const snap: ServerProvider = yield* instance.snapshot.refresh;
          expect(snap.installed).toBe(true);
          expect(snap.status).toBe("ready");
          expect(snap.supportsTextGeneration).toBe(true);
          expect(snap.auth).toMatchObject({
            status: "authenticated",
            type: "apiKey",
            label: "OpenKodo Pro",
            email: "dev@example.com",
          });
          expect(snap.models.map((m) => m.slug)).toEqual(["deepseek-v4.1-flash-1214"]);
          expect(snap.usageLimits?.windows.map((w) => w.id)).toEqual([
            "five_hour",
            "seven_day",
            "monthly_plan",
          ]);

          const title = yield* instance.textGeneration.generateThreadTitle({
            cwd: binDir,
            message: "Hello",
            modelSelection: { instanceId, model: "deepseek-v4.1-flash-1214" },
          });
          expect(title.title).toBe("OpenKodo Test Title");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
