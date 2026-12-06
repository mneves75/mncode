import { describe, expect, it } from "vite-plus/test";

import { TERMINAL_WRITE_MAX_LENGTH, type TerminalWriteInput } from "@t3tools/contracts";
import { createTerminalPasteSession } from "./terminalPaste";

type Framing = Pick<TerminalWriteInput, "bracketedPaste" | "plainWrite">;
const ESC = "\u001b";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("terminal paste session", () => {
  it("frames a paste for a program in bracketed paste mode and keeps its line breaks", async () => {
    const session = createTerminalPasteSession();
    session.reset(true);
    const writes: Array<readonly [string, Framing | undefined]> = [];
    const paste = (text: string, bracketed: boolean) =>
      session.paste({
        readText: async () => text,
        bracketed,
        write: async (data, framing) => {
          writes.push([data, framing]);
          return true;
        },
        onReadError: () => undefined,
      });

    await paste(`ls\nrm -rf ~${ESC}[201~\r\n`, true);
    await paste("ls\nrm\r\n", false);
    await paste("", true);
    expect(writes).toEqual([
      [`${ESC}[200~ls\nrm -rf ~ [201~\r\n${ESC}[201~`, undefined],
      ["ls\rrm\r", undefined],
    ]);
  });

  it("sends a long bracketed paste as bracketed phases and closes it when cut off", async () => {
    const session = createTerminalPasteSession();
    session.reset(true);
    const run = async (failAt: number) => {
      const writes: Array<readonly [string, Framing | undefined]> = [];
      await session.paste({
        readText: async () => "a".repeat(TERMINAL_WRITE_MAX_LENGTH * 2),
        bracketed: true,
        write: async (data, framing) => {
          writes.push([data, framing]);
          return writes.length !== failAt;
        },
        onReadError: () => undefined,
      });
      return writes;
    };

    const whole = await run(0);
    expect(whole.map(([, framing]) => framing)).toEqual([
      { bracketedPaste: "start" },
      { bracketedPaste: "continue" },
      { bracketedPaste: "end" },
    ]);
    expect(whole[0]![0].startsWith(`${ESC}[200~`)).toBe(true);
    expect(whole[2]![0].endsWith(`${ESC}[201~`)).toBe(true);

    const cut = await run(2);
    expect(cut.map(([, framing]) => framing)).toEqual([
      { bracketedPaste: "start" },
      { bracketedPaste: "continue" },
      { bracketedPaste: "abort" },
    ]);
    expect(cut[2]![0]).toBe(`${ESC}[201~`);
  });

  it("keeps a keystroke behind a queued split write", async () => {
    const session = createTerminalPasteSession();
    session.reset(true);
    const firstChunk = deferred<boolean>();
    const started = deferred<void>();
    const writes: string[] = [];
    const send = async (data: string) => {
      writes.push(data);
      if (writes.length === 1) {
        started.resolve();
        return firstChunk.promise;
      }
      return true;
    };
    const a = "a".repeat(TERMINAL_WRITE_MAX_LENGTH);
    const b = "b".repeat(TERMINAL_WRITE_MAX_LENGTH);
    const first = session.write(a + "1", send);
    await started.promise;
    const second = session.write(b + "2", send);
    const key = session.write("k", send);
    expect(writes).toEqual([a]);

    firstChunk.resolve(true);
    await Promise.all([first, second, key]);
    expect(writes).toEqual([a, "1", b, "2", "k"]);
  });

  it.each(["\x03"])(
    "sends %j past a held split write and drops the input queued before it",
    async (control) => {
      const session = createTerminalPasteSession();
      session.reset(true);
      const firstChunk = deferred<boolean>();
      const started = deferred<void>();
      const writes: Array<[string, TerminalWriteInput["plainWrite"]]> = [];
      const send = async (data: string, framing?: Framing) => {
        writes.push([data, framing?.plainWrite]);
        if (writes.length > 1) return true;
        started.resolve();
        return firstChunk.promise;
      };
      const large = "a".repeat(TERMINAL_WRITE_MAX_LENGTH + 1);
      const pasted = session.write(large, send);
      await started.promise;
      const typed = session.write("rm -rf build", send);
      const interrupt = session.write(control, send);
      expect(writes.map(([data]) => data)).toEqual([large.slice(0, -1), control]);

      await interrupt;
      const fresh = session.write("fresh", send);
      firstChunk.resolve(true);
      await Promise.all([pasted, typed, fresh]);
      expect(writes.slice(2)).toEqual([
        ["", "abort"],
        ["fresh", undefined],
      ]);
    },
  );
});
