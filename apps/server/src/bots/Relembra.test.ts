import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as Relembra from "./Relembra.ts";

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Relembra CLI boundary", () => {
  it.live(
    "binds the store and handoff to the trusted bot and project and sends text only on stdin",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* fs.makeTempDirectoryScoped();
        const binary = path.join(stateDir, "fixture-cli");
        yield* fs.writeFileString(
          binary,
          `#!/bin/sh
set -eu
test -z "$RELEMBRA_GLOBAL_SCOPE" && test -n "$RELEMBRA_SCOPE" && test -n "$RELEMBRA_HANDOFF_KEY" || exit 1
test "$HOME" = "$RELEMBRA_HOME" || exit 1
case "$*" in
  *private-marker*) exit 1 ;;
  "handoff --help") echo RELEMBRA_HANDOFF_KEY ;;
  init*) echo '{"ok":true,"data":{}}' ;;
  "handoff save"*) test "$(cat)" = private-marker || exit 1
    printf '{"ok":true,"data":["%s","%s","%s"]}' "$RELEMBRA_HOME" "$RELEMBRA_SCOPE" "$RELEMBRA_HANDOFF_KEY" ;;
  "note --trust untrusted"*) grep -q private-marker || exit 1
    echo '{"ok":true,"data":"private-marker"}'
    exit 1 ;;
  "handoff resume"*) echo '{"ok":false,"error":{"code":"not-found"}}'
    exit 1 ;;
  *) exit 1 ;;
esac
`,
          { mode: 0o700 },
        );
        const input = { binary, stateDir, botId: "a/b", projectId: "c" };
        const resume = { action: "handoff_resume" } as const;
        const missing = yield* Effect.flip(Relembra.run({ ...input, binary: "" }, resume));
        assert.strictEqual(missing.reason, "unavailable");
        const save = { action: "handoff_save", text: "private-marker" } as const;
        const binding = yield* Relembra.run(input, save);
        assert.strictEqual(yield* Relembra.run(input, save), binding);
        for (const other of [
          { ...input, botId: "a" },
          { ...input, projectId: "d" },
          { ...input, botId: "a", projectId: "b/c" },
        ]) {
          assert.notStrictEqual(yield* Relembra.run(other, save), binding);
        }
        assert.strictEqual(yield* Relembra.run(input, resume), '{"ok":true,"data":null}');
        const failedWrite = yield* Effect.flip(
          Relembra.run(input, { action: "note", text: "private-marker" }),
        );
        assert.strictEqual(failedWrite.reason, "unavailable");
        assert.notInclude(failedWrite.message, "private-marker");
        yield* fs.writeFileString(
          binary,
          `#!/bin/sh
echo '{"ok":true,"data":{"text":"private-marker"}}'
`,
        );
        const error = yield* Effect.flip(Relembra.run(input, resume));
        assert.strictEqual(error.reason, "unsupported");
        assert.notInclude(error.message, "private-marker");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
