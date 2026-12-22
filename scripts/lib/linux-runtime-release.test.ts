import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { requireLinuxRuntimeRelease } from "./linux-runtime-release.ts";

const version = "0.1.17-pr.16076.83";
const archive = `t3-${version}-linux-x64.tar.gz`;
const manifest = `${"a".repeat(64)}  ${archive}`;

const check = (respond: (url: string, method: string) => Response) =>
  requireLinuxRuntimeRelease(version).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, respond(request.url, request.method))),
      ),
    ),
  );

it.effect("rejects unpublished versions, wrong builds and missing archives", () =>
  Effect.gen(function* () {
    for (const body of [null, manifest.replace(".83-", ".82-"), manifest]) {
      const available = yield* check((url) =>
        body && url.endsWith("/SHA256SUMS")
          ? new Response(body)
          : new Response(null, { status: 404 }),
      ).pipe(Effect.flip);
      assert.equal(available._tag, "MissingLinuxRuntime");
    }
  }),
);

it.effect("checks the archive on the same tag as the checksum", () =>
  Effect.gen(function* () {
    for (const prefix of ["v", "marcus-v"]) {
      const available = yield* check((url, method) => {
        if (!url.includes(`/${prefix}${version}/`)) return new Response(null, { status: 404 });
        if (url.endsWith("/SHA256SUMS")) return new Response(manifest);
        assert.equal(method, "HEAD");
        assert.isTrue(url.endsWith("/" + archive));
        return new Response(null);
      });
      assert.isUndefined(available);
    }
  }),
);
