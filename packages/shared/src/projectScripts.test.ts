import {
  TERMINAL_BRACKETED_PASTE_END,
  TERMINAL_BRACKETED_PASTE_START,
} from "@t3tools/contracts/terminal";
import { describe, expect, it } from "vite-plus/test";

import { shellCommandTerminalInput, shellCommandTerminalWrites } from "./projectScripts.ts";

describe("shell command terminal encoding", () => {
  it("normalizes CRLF and preserves or suppresses history for single-line commands", () => {
    expect(shellCommandTerminalInput("echo hi")).toBe(" echo hi\r");
    expect(shellCommandTerminalInput("echo hi\r\n", { preserveHistory: true })).toBe("echo hi\r\r");
    expect(shellCommandTerminalInput("echo one\r\necho two")).toBe(" echo one\recho two\r");
  });

  it("frames multiline or tabbed commands with bracketed paste when enabled", () => {
    expect(
      shellCommandTerminalInput("echo one\r\necho two", {
        preserveHistory: true,
        bracketedPaste: true,
      }),
    ).toBe(`${TERMINAL_BRACKETED_PASTE_START}echo one\necho two${TERMINAL_BRACKETED_PASTE_END}\r`);

    expect(
      shellCommandTerminalWrites("echo one\r\necho two", {
        preserveHistory: true,
        bracketedPaste: true,
      }),
    ).toEqual([
      `${TERMINAL_BRACKETED_PASTE_START}echo one\necho two${TERMINAL_BRACKETED_PASTE_END}`,
      "\r",
    ]);

    expect(
      shellCommandTerminalWrites("printf 'a\tb'", {
        preserveHistory: false,
        bracketedPaste: true,
      }),
    ).toEqual([
      `${TERMINAL_BRACKETED_PASTE_START} printf 'a\tb'${TERMINAL_BRACKETED_PASTE_END}`,
      "\r",
    ]);

    expect(
      shellCommandTerminalWrites("echo single", {
        preserveHistory: true,
        bracketedPaste: true,
      }),
    ).toEqual(["echo single\r"]);
  });
});
