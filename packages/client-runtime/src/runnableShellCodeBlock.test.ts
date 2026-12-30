import { describe, expect, it } from "vite-plus/test";

import { resolveRunnableShellCodeBlock } from "./runnableShellCodeBlock.ts";

describe("resolveRunnableShellCodeBlock", () => {
  it.each([
    ["single-line bash", "bash", "echo hello\n", { command: "echo hello", languageKind: "shell" }],
    [
      "mixed-case shell tag with trailing blank lines",
      "Zsh",
      "\n  echo hi  \n\n",
      { command: "echo hi", languageKind: "shell" },
    ],
    [
      "multiline bash preserving inner indentation",
      "bash",
      "if true; then\n  echo one\n  echo two\nfi\n",
      { command: "if true; then\n  echo one\n  echo two\nfi", languageKind: "shell" },
    ],
    [
      "CRLF normalized to LF with escaped \\t preserved",
      "sh",
      "printf 'a\\tb' # tab\r\necho done\r\n",
      { command: "printf 'a\\tb' # tab\necho done", languageKind: "shell" },
    ],
    [
      "prompted bash block strips PS2 `> ` continuation",
      "bash",
      "$ echo hi \\\n> there\n",
      { command: "echo hi \\\nthere", languageKind: "shell" },
    ],
    [
      "unprompted bash block preserves genuine redirection",
      "bash",
      "echo hi \\\n> there\n",
      { command: "echo hi \\\n> there", languageKind: "shell" },
    ],
    [
      "single-line escaped trailing space preserved",
      "bash",
      "echo hi\\ \n",
      { command: "echo hi\\ ", languageKind: "shell" },
    ],
    [
      "console session with PowerShell backtick and `>> ` continuation",
      "console",
      "PS C:\\repo> Write-Host `\n>> hi\nhi\n",
      { command: "Write-Host `\nhi", languageKind: "session" },
    ],
    [
      "console session with cmd caret and `More? ` continuation",
      "console",
      "C:\\repo> echo hi ^\nMore? there\nhi there\n",
      { command: "echo hi ^\nthere", languageKind: "session" },
    ],
    [
      "mid-block backslash continuation",
      "bash",
      "curl \\\n  https://example.com\n",
      { command: "curl \\\n  https://example.com", languageKind: "shell" },
    ],
    [
      "escaped trailing backslash is complete",
      "bash",
      "echo foo\\\\\n",
      { command: "echo foo\\\\", languageKind: "shell" },
    ],
    [
      "PowerShell escaped backtick is complete",
      "pwsh",
      "Write-Host a``\n",
      { command: "Write-Host a``", languageKind: "shell" },
    ],
    [
      "cmd escaped caret is complete",
      "cmd",
      "echo a^^\n",
      { command: "echo a^^", languageKind: "shell" },
    ],
    [
      "shell block where all non-comment lines are prompted",
      "bash",
      "# install deps\n$ pnpm install\n$ pnpm test\n",
      { command: "# install deps\npnpm install\npnpm test", languageKind: "shell" },
    ],
    [
      "shell block keeps `#` comments when not prompted",
      "sh",
      "# run build\nnpm run build\n",
      { command: "# run build\nnpm run build", languageKind: "shell" },
    ],
    [
      "shell block mixes unprompted and prompted line without stripping",
      "bash",
      "echo one\n$ echo two\n",
      { command: "echo one\n$ echo two", languageKind: "shell" },
    ],
    [
      "console session strips prompts, skips output, strips PS2 `> ` continuations",
      "console",
      "$ echo hello \\\n>   world\nhello world\n% pwd\n/tmp\n",
      { command: "echo hello \\\n  world\npwd", languageKind: "session" },
    ],
    [
      "console session with PowerShell and cmd prompts",
      "terminal",
      "PS C:\\repo> git status\non branch main\nC:\\repo> dir\nfile.txt\n",
      { command: "git status\ndir", languageKind: "session" },
    ],
    [
      "console session without prompts runs raw commands",
      "shellsession",
      "ls -la\npwd\n",
      { command: "ls -la\npwd", languageKind: "session" },
    ],
    [
      "untagged text block extracts prompted commands only",
      "text",
      "Output:\n$ echo one\nignored output\n❯ echo two\n",
      { command: "echo one\necho two", languageKind: "prompted-text" },
    ],
    [
      "empty language extracts prompted command with PS2 continuation",
      "",
      "$ printf '%s\\n' \\\n>   hi\nhi\n",
      { command: "printf '%s\\n' \\\n  hi", languageKind: "prompted-text" },
    ],
    [
      "batch block with comment and executable command",
      "bat",
      "REM setup\n:: note\necho ok\n",
      { command: "REM setup\n:: note\necho ok", languageKind: "shell" },
    ],
    [
      "modern shell nu",
      "nushell",
      "ls | where size > 1mb\n",
      { command: "ls | where size > 1mb", languageKind: "shell" },
    ],
    [
      "non-trailing-newline code still accepted by pure resolver",
      "bash",
      "echo hi",
      { command: "echo hi", languageKind: "shell" },
    ],
  ])("resolves %s", (_, language, code, expected) => {
    expect(resolveRunnableShellCodeBlock({ language, code })).toEqual(expected);
  });

  it.each([
    ["non-shell language", "typescript", "const x = 1;\n"],
    ["PostScript ps tag excluded", "ps", "0 0 moveto\n"],
    ["plain prose without prompt", "text", "Just some logs\nError: boom\n"],
    ["empty language with `% ` not treated as prompt", "", "% not a command\n"],
    ["empty block", "bash", "\n\n"],
    ["only shell comments", "bash", "# just a comment\n   # another\n"],
    ["only batch comments", "cmd", "REM comment\n:: another\n"],
    ["console cmd REM comment only", "console", "C:\\repo> REM note\n"],
    ["terminal cmd :: comment only", "terminal", "C:\\repo> :: note\n"],
    ["plain text cmd REM comment only", "text", "C:\\repo> REM note\n"],
    ["dangling backslash continuation", "bash", "echo hello\\\n"],
    ["dangling PowerShell backtick continuation", "powershell", "Get-Item `\n"],
    ["dangling cmd caret continuation", "cmd", "echo hello^\n"],
    ["literal tab byte in single line", "bash", "printf 'a\tb'\n"],
    ["literal tab byte indentation", "bash", "if true; then\n\techo ok\nfi\n"],
    ["console PowerShell dangling backtick", "console", "PS C:\\repo> Write-Host `\n"],
    ["prompted bash continuation followed by blank line", "bash", "$ echo hi \\\n\n"],
    ["bare carriage return", "bash", "echo a\recho b\n"],
    ["ESC ANSI / paste breakout", "bash", "echo \u001b[201~evil\n"],
    ["bidi override Trojan Source", "bash", "echo safe \u202e#\n"],
    ["Unicode line separator U+2028", "bash", "echo a\u2028echo b\n"],
    [
      "unsafe char in skipped console output still rejected",
      "console",
      "$ echo ok\n\u001b[31mred\n",
    ],
  ])("rejects %s", (_, language, code) => {
    expect(resolveRunnableShellCodeBlock({ language, code })).toBeNull();
  });
});
