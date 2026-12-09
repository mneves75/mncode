import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import {
  makeBunPtyAdapterLayer,
  type BunSpawnedPtyProcess,
  type BunTerminalInstance,
  type BunTerminalRuntime,
} from "./BunPtyAdapter.ts";

describe("BunPtyAdapter", () => {
  it.effect("fails with PtySpawnError when Bun.Terminal is unavailable", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Effect.gen(function* () {
          const pty = yield* PtyAdapter.PtyAdapter;
          return yield* pty.spawn({
            shell: "/bin/sh",
            cwd: "/tmp",
            cols: 80,
            rows: 24,
            env: {},
          });
        }).pipe(Effect.provide(makeBunPtyAdapterLayer(() => undefined))),
      );
      expect(exit._tag).toBe("Failure");
    }),
  );

  it.effect("streams UTF-8 across chunk boundaries, resizes, kills, and delivers exit code", () =>
    Effect.gen(function* () {
      let onDataCb: ((t: BunTerminalInstance, data: Uint8Array) => void) | undefined;
      let resolveExited!: (code: number) => void;
      let closed = false;
      const writes: Array<string | Uint8Array> = [];
      const resizes: Array<readonly [number, number]> = [];
      const kills: Array<string | number | undefined> = [];

      const mockTerminal: BunTerminalInstance = {
        get closed() {
          return closed;
        },
        write(data) {
          writes.push(data);
          return typeof data === "string" ? data.length : data.byteLength;
        },
        resize(cols, rows) {
          resizes.push([cols, rows]);
        },
        close() {
          closed = true;
        },
      };

      const mockProcess: BunSpawnedPtyProcess = {
        pid: 4242,
        exited: new Promise<number>((resolve) => {
          resolveExited = resolve;
        }),
        signalCode: null,
        kill(signal) {
          kills.push(signal);
        },
      };

      function MockTerminal(options: { data: (t: BunTerminalInstance, data: Uint8Array) => void }) {
        onDataCb = options.data;
        return mockTerminal;
      }

      const runtime: BunTerminalRuntime = {
        Terminal: MockTerminal as unknown as BunTerminalRuntime["Terminal"],
        spawn: () => mockProcess,
      };

      const proc = yield* Effect.gen(function* () {
        const pty = yield* PtyAdapter.PtyAdapter;
        return yield* pty.spawn({
          shell: "/bin/zsh",
          args: ["-l"],
          cwd: "/tmp",
          cols: 80,
          rows: 24,
          env: { PATH: "/usr/bin" },
        });
      }).pipe(Effect.provide(makeBunPtyAdapterLayer(() => runtime)));

      // Split a 4-byte emoji across two chunks before attaching listener to test buffering + UTF-8 streaming.
      const emoji = Buffer.from("😀");
      onDataCb!(mockTerminal, emoji.subarray(0, 2));
      onDataCb!(mockTerminal, emoji.subarray(2));

      let received = "";
      const stopData = proc.onData((chunk) => {
        received += chunk;
      });
      expect(received).toBe("😀");

      proc.write("echo hi\n");
      proc.resize(120, 40);
      proc.kill("SIGTERM");
      expect(writes).toEqual(["echo hi\n"]);
      expect(resizes).toEqual([[120, 40]]);
      expect(kills).toEqual(["SIGTERM"]);

      const exitPromise = new Promise<PtyAdapter.PtyExitEvent>((resolve) => {
        proc.onExit(resolve);
      });
      resolveExited(7);
      const exitEvent = yield* Effect.promise(() => exitPromise);
      expect(exitEvent).toEqual({ exitCode: 7, signal: null });
      expect(closed).toBe(true);

      // Late exit listeners still receive the cached exit event.
      let lateEvent: PtyAdapter.PtyExitEvent | undefined;
      proc.onExit((event) => {
        lateEvent = event;
      });
      expect(lateEvent).toEqual({ exitCode: 7, signal: null });
      stopData();
    }),
  );
});
