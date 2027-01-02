import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type RelayDpopAccessTokenScope,
  RelayEnvironmentConnectScope,
  RelayEnvironmentStatusScope,
  RelayMobileRegistrationScope,
} from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRelay from "./managedRelay.ts";
import * as RpcHttp from "../rpc/http.ts";

function layerManagedRelayTest(
  fetchFn: typeof globalThis.fetch,
  relayUrl = "https://relay.example.test",
  accessTokenStore?: ManagedRelay.ManagedRelayAccessTokenStore,
) {
  const layerHttpClient = RpcHttp.layerRemoteHttpClient(fetchFn);
  const layerSigner = Layer.succeed(
    ManagedRelay.ManagedRelayDpopSigner,
    ManagedRelay.ManagedRelayDpopSigner.of({
      thumbprint: Effect.succeed("client-thumbprint"),
      createProof: (input: ManagedRelay.ManagedRelayDpopProofInput) =>
        Effect.succeed(`proof:${input.url}`),
    }),
  );
  return ManagedRelay.layer({
    relayUrl,
    clientId: "t3-mobile",
    ...(accessTokenStore ? { accessTokenStore } : {}),
  }).pipe(Layer.provide(layerSigner), Layer.provide(layerHttpClient));
}

function clerkToken(subject: string, nonce: string): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "RS256" })}.${encode({ sub: subject, nonce })}.c2lnbmF0dXJl`;
}

describe("ManagedRelayClient", () => {
  it.effect("rejects unsafe relay URLs before sending credentials", () => {
    let requestCount = 0;
    const fetchFn = (() => {
      requestCount += 1;
      return Promise.resolve(Response.json({}));
    }) satisfies typeof globalThis.fetch;

    return Effect.gen(function* () {
      const relayClient = yield* ManagedRelay.ManagedRelayClient;
      const error = yield* relayClient
        .listEnvironments({ clerkToken: "clerk-token" })
        .pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "ManagedRelayUrlInvalidError",
        relayUrl: "http://relay.example.test",
        message: "Relay URL must be a secure absolute HTTPS origin.",
      });
      expect(requestCount).toBe(0);
    }).pipe(Effect.provide(layerManagedRelayTest(fetchFn, "http://relay.example.test")));
  });

  it.effect("uses a cached token while another scope waits for an exchange", () => {
    const exchangeStarted = Promise.withResolvers<void>();
    const releaseExchange = Promise.withResolvers<void>();
    let tokenExchangeCount = 0;
    const statusTokens: Array<string | null> = [];
    let persistedTokens: ReadonlyArray<ManagedRelay.ManagedRelayAccessTokenCacheEntry> = [
      {
        accountId: "user-1",
        clientId: "t3-mobile",
        relayUrl: "https://relay.example.test",
        thumbprint: "client-thumbprint",
        scopes: [RelayEnvironmentStatusScope],
        accessToken: "cached-status-token",
        expiresAtMillis: Number.MAX_SAFE_INTEGER,
      },
    ];
    const accessTokenStore: ManagedRelay.ManagedRelayAccessTokenStore = {
      load: Effect.sync(() => persistedTokens),
      save: (entries) =>
        Effect.sync(() => {
          persistedTokens = entries;
        }),
      clear: Effect.sync(() => {
        persistedTokens = [];
      }),
    };
    const fetchFn = ((input, init) => {
      if (String(input).endsWith("/v1/client/dpop-token")) {
        tokenExchangeCount += 1;
        exchangeStarted.resolve();
        return releaseExchange.promise.then(() =>
          Response.json({
            access_token: "expanded-scope-token",
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "DPoP",
            expires_in: 1_800,
            scope: `${RelayEnvironmentStatusScope} ${RelayEnvironmentConnectScope}`,
          }),
        );
      }
      statusTokens.push(new Headers(init?.headers).get("authorization"));
      return Promise.resolve(
        Response.json({
          environmentId: "env-1",
          endpoint: {
            httpBaseUrl: "https://desktop.example.test/",
            wsBaseUrl: "wss://desktop.example.test/ws",
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: "2026-09-04T00:00:00.000Z",
        }),
      );
    }) satisfies typeof globalThis.fetch;

    return Effect.gen(function* () {
      const relayClient = yield* ManagedRelay.ManagedRelayClient;
      const statusInput = {
        clerkToken: clerkToken("user-1", "session-1"),
        scopes: [RelayEnvironmentStatusScope],
        environmentId: EnvironmentId.make("env-1"),
      } as const;
      const expandedScopeInput = {
        ...statusInput,
        scopes: [RelayEnvironmentStatusScope, RelayEnvironmentConnectScope],
      } as const;
      const firstMiss = yield* relayClient
        .getEnvironmentStatus(expandedScopeInput)
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => exchangeStarted.promise);
      const secondMiss = yield* relayClient
        .getEnvironmentStatus(expandedScopeInput)
        .pipe(Effect.forkChild);

      const status = yield* relayClient.getEnvironmentStatus(statusInput);
      expect(status.status).toBe("online");
      expect(statusTokens).toEqual(["DPoP cached-status-token"]);

      releaseExchange.resolve();
      yield* Fiber.join(firstMiss);
      yield* Fiber.join(secondMiss);
      expect(tokenExchangeCount).toBe(1);
      expect(persistedTokens.map((token) => token.accessToken)).toEqual([
        "cached-status-token",
        "expanded-scope-token",
      ]);
      yield* relayClient.resetTokenCache;
      expect(persistedTokens).toEqual([]);
      yield* relayClient.getEnvironmentStatus(expandedScopeInput);
      expect(tokenExchangeCount).toBe(2);
    }).pipe(
      Effect.ensuring(Effect.sync(() => releaseExchange.resolve())),
      Effect.provide(layerManagedRelayTest(fetchFn, undefined, accessTokenStore)),
    );
  });

  it.effect("reuses a persisted token across runtimes and Clerk session token rotation", () => {
    let tokenExchangeCount = 0;
    let persistedTokens: ReadonlyArray<ManagedRelay.ManagedRelayAccessTokenCacheEntry> = [];
    const accessTokenStore: ManagedRelay.ManagedRelayAccessTokenStore = {
      load: Effect.sync(() => persistedTokens),
      save: (entries) =>
        Effect.sync(() => {
          persistedTokens = entries;
        }),
      clear: Effect.sync(() => {
        persistedTokens = [];
      }),
    };
    const fetchFn = ((input) => {
      const url = String(input);
      if (url.endsWith("/v1/client/dpop-token")) {
        tokenExchangeCount += 1;
        return Promise.resolve(
          Response.json({
            access_token: "persisted-relay-token",
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "DPoP",
            expires_in: 1_800,
            scope: RelayEnvironmentStatusScope,
          }),
        );
      }
      return Promise.resolve(
        Response.json({
          environmentId: "env-1",
          endpoint: {
            httpBaseUrl: "https://desktop.example.test/",
            wsBaseUrl: "wss://desktop.example.test/ws",
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: "2026-06-05T20:00:00.000Z",
          descriptor: {
            environmentId: "env-1",
            label: "Desktop",
            platform: { os: "darwin", arch: "arm64" },
            serverVersion: "0.0.0-test",
            capabilities: { repositoryIdentity: true },
          },
        }),
      );
    }) satisfies typeof globalThis.fetch;
    const statusInput = (token: string) =>
      ({
        clerkToken: token,
        scopes: [RelayEnvironmentStatusScope],
        environmentId: EnvironmentId.make("env-1"),
      }) as const;

    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const relayClient = yield* ManagedRelay.ManagedRelayClient;
        yield* relayClient.getEnvironmentStatus(statusInput(clerkToken("user-1", "session-1")));
      }).pipe(Effect.provide(layerManagedRelayTest(fetchFn, undefined, accessTokenStore)));

      expect(tokenExchangeCount).toBe(1);
      expect(persistedTokens).toHaveLength(1);

      yield* Effect.gen(function* () {
        const relayClient = yield* ManagedRelay.ManagedRelayClient;
        yield* relayClient.getEnvironmentStatus(statusInput(clerkToken("user-1", "session-2")));
      }).pipe(Effect.provide(layerManagedRelayTest(fetchFn, undefined, accessTokenStore)));

      expect(tokenExchangeCount).toBe(1);
    });
  });

  it.effect("refreshes a persisted DPoP token once when the relay rejects it", () => {
    let tokenExchangeCount = 0;
    const statusTokens: Array<string | null> = [];
    let persistedTokens: ReadonlyArray<ManagedRelay.ManagedRelayAccessTokenCacheEntry> = [
      {
        accountId: "user-1",
        clientId: "t3-mobile",
        relayUrl: "https://relay.example.test",
        thumbprint: "client-thumbprint",
        scopes: [RelayEnvironmentStatusScope],
        accessToken: "stale-relay-token",
        expiresAtMillis: Number.MAX_SAFE_INTEGER,
      },
    ];
    const accessTokenStore: ManagedRelay.ManagedRelayAccessTokenStore = {
      load: Effect.sync(() => persistedTokens),
      save: (entries) =>
        Effect.sync(() => {
          persistedTokens = entries;
        }),
      clear: Effect.sync(() => {
        persistedTokens = [];
      }),
    };
    const fetchFn = ((input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/client/dpop-token")) {
        tokenExchangeCount += 1;
        return Promise.resolve(
          Response.json({
            access_token: "fresh-relay-token",
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "DPoP",
            expires_in: 1_800,
            scope: RelayEnvironmentStatusScope,
          }),
        );
      }

      const authorization = new Headers(init?.headers).get("authorization");
      statusTokens.push(authorization);
      if (authorization === "DPoP stale-relay-token") {
        return Promise.resolve(
          Response.json(
            {
              _tag: "RelayAuthInvalidError",
              code: "auth_invalid",
              reason: "invalid_bearer",
              traceId: "trace-stale-token",
            },
            { status: 401 },
          ),
        );
      }
      return Promise.resolve(
        Response.json({
          environmentId: "env-1",
          endpoint: {
            httpBaseUrl: "https://desktop.example.test/",
            wsBaseUrl: "wss://desktop.example.test/ws",
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: "2026-06-05T20:00:00.000Z",
          descriptor: {
            environmentId: "env-1",
            label: "Desktop",
            platform: { os: "darwin", arch: "arm64" },
            serverVersion: "0.0.0-test",
            capabilities: { repositoryIdentity: true },
          },
        }),
      );
    }) satisfies typeof globalThis.fetch;

    return Effect.gen(function* () {
      const relayClient = yield* ManagedRelay.ManagedRelayClient;
      const result = yield* relayClient.getEnvironmentStatus({
        clerkToken: clerkToken("user-1", "session-1"),
        scopes: [RelayEnvironmentStatusScope],
        environmentId: EnvironmentId.make("env-1"),
      });

      expect(result.status).toBe("online");
      expect(statusTokens).toEqual(["DPoP stale-relay-token", "DPoP fresh-relay-token"]);
      expect(tokenExchangeCount).toBe(1);
      expect(persistedTokens).toMatchObject([
        {
          accessToken: "fresh-relay-token",
        },
      ]);
    }).pipe(Effect.provide(layerManagedRelayTest(fetchFn, undefined, accessTokenStore)));
  });
  it.effect(
    "uses a direct t3-relay-dpop-access+jwt session token directly without POST /v1/client/dpop-token",
    () => {
      const encode = (value: unknown) =>
        btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      let exchangeCalls = 0;
      const seenUrls: Array<string> = [];
      const seenAuths: Array<string | null> = [];
      const fetchFn = ((input, init) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.endsWith("/v1/client/dpop-token")) {
          exchangeCalls += 1;
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        seenAuths.push(new Headers(init?.headers).get("authorization"));
        if (url.includes("/v1/environments?includeStatus=1")) {
          return Promise.resolve(
            Response.json({
              environments: [
                {
                  environmentId: "env-1",
                  label: "OpenConnect Host",
                  endpoint: {
                    httpBaseUrl: "https://env1.openconnect.test/",
                    wsBaseUrl: "wss://env1.openconnect.test/ws",
                    providerKind: "t3_relay",
                  },
                  linkedAt: "2026-11-29T00:00:00.000Z",
                  environmentPublicKey:
                    "-----BEGIN PUBLIC KEY-----\nMCow\n-----END PUBLIC KEY-----",
                  e2eeSupported: true,
                  liveStatus: {
                    status: "online",
                    checkedAt: "2026-11-29T00:00:00.000Z",
                  },
                },
              ],
            }),
          );
        }
        return Promise.resolve(
          Response.json({
            environmentId: "env-1",
            endpoint: {
              httpBaseUrl: "https://env1.openconnect.test/",
              wsBaseUrl: "wss://env1.openconnect.test/ws",
              providerKind: "t3_relay",
            },
            status: "online",
            checkedAt: "2026-11-29T00:00:00.000Z",
          }),
        );
      }) satisfies typeof globalThis.fetch;

      return Effect.gen(function* () {
        const nowMillis = yield* Clock.currentTimeMillis;
        const futureExp = Math.floor(nowMillis / 1_000) + 1_800;
        const directDpopToken = `${encode({ alg: "EdDSA", typ: "t3-relay-dpop-access+jwt" })}.${encode(
          {
            sub: "user-openconnect",
            exp: futureExp,
            scope: `${RelayEnvironmentStatusScope} ${RelayEnvironmentConnectScope}`,
            cnf: { jkt: "client-thumbprint" },
          },
        )}.c2ln`;

        const relayClient = yield* ManagedRelay.ManagedRelayClient;
        const listed = yield* relayClient.listEnvironments({
          clerkToken: directDpopToken,
          includeStatus: true,
        });
        expect(listed[0]?.environmentPublicKey).toContain("PUBLIC KEY");
        expect(listed[0]?.liveStatus?.status).toBe("online");

        const status = yield* relayClient.getEnvironmentStatus({
          clerkToken: directDpopToken,
          scopes: [RelayEnvironmentStatusScope],
          environmentId: EnvironmentId.make("env-1"),
        });
        expect(status.status).toBe("online");
        expect(exchangeCalls).toBe(0);
        expect(seenUrls[0]).toContain("/v1/environments?includeStatus=1");
        expect(seenAuths[1]).toBe(`DPoP ${directDpopToken}`);
      }).pipe(Effect.provide(layerManagedRelayTest(fetchFn)));
    },
  );

  it.effect("exchanges tokens for different scopes side by side, and shares each of them", () => {
    const exchanges: Array<{ readonly scope: string; readonly answer: (ok: boolean) => void }> = [];
    const arrivals = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
    const arrival = (index: number) => Effect.promise(() => arrivals[index]!.promise);
    const saves: Array<number> = [];
    const fetchFn = ((input, init) => {
      if (!String(input).endsWith("/v1/client/dpop-token")) {
        return Promise.resolve(
          Response.json({
            environmentId: "env-1",
            endpoint: {
              httpBaseUrl: "https://desktop.example.test/",
              wsBaseUrl: "wss://desktop.example.test/ws",
              providerKind: "cloudflare_tunnel",
            },
            status: "online",
            checkedAt: "2026-09-04T00:00:00.000Z",
          }),
        );
      }
      const body =
        init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body);
      const scope = new URLSearchParams(body).get("scope") ?? "";
      return new Promise<Response>((resolve) => {
        exchanges.push({
          scope,
          answer: (ok) =>
            resolve(
              ok
                ? Response.json({
                    access_token: `token-${exchanges.length}`,
                    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                    token_type: "DPoP",
                    expires_in: 1_800,
                    scope,
                  })
                : new Response("unavailable", { status: 503 }),
            ),
        });
        arrivals[exchanges.length - 1]!.resolve();
      });
    }) satisfies typeof globalThis.fetch;

    return Effect.gen(function* () {
      const relayClient = yield* ManagedRelay.ManagedRelayClient;
      const request = (...scopes: ReadonlyArray<RelayDpopAccessTokenScope>) =>
        relayClient
          .getEnvironmentStatus({
            clerkToken: clerkToken("user-1", "session-1"),
            scopes,
            environmentId: EnvironmentId.make("env-1"),
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
      const first = yield* request(RelayEnvironmentStatusScope, RelayEnvironmentConnectScope);
      const covered = yield* request(RelayEnvironmentConnectScope);
      const other = yield* request(RelayMobileRegistrationScope);
      yield* arrival(1);
      expect(exchanges.map(({ scope }) => scope)).toEqual([
        `${RelayEnvironmentStatusScope} ${RelayEnvironmentConnectScope}`,
        RelayMobileRegistrationScope,
      ]);
      exchanges[1]!.answer(true);
      yield* Fiber.join(other);

      // Whoever started an exchange can give up without failing the others that wait for it. If it
      // fails, they ask once themselves.
      yield* Fiber.interrupt(first);
      exchanges[0]!.answer(false);
      yield* arrival(2);
      expect(exchanges[2]!.scope).toBe(RelayEnvironmentConnectScope);

      // What an exchange under way brings after a sign-out is not kept.
      yield* relayClient.resetTokenCache;
      exchanges[2]!.answer(true);
      yield* Fiber.join(covered);
      const next = yield* request(RelayEnvironmentConnectScope);
      yield* arrival(3);
      expect(saves).toEqual([1]);
      exchanges[3]!.answer(true);
      yield* Fiber.join(next);
    }).pipe(
      Effect.provide(
        layerManagedRelayTest(fetchFn, undefined, {
          load: Effect.succeed([]),
          save: (entries) => Effect.sync(() => void saves.push(entries.length)),
          clear: Effect.void,
        }),
      ),
    );
  });
});
