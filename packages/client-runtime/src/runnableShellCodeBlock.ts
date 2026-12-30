const SHELL_LANGUAGES = new Set([
  // POSIX / Unix shells
  "sh",
  "shell",
  "shellscript",
  "shell-script",
  "bash",
  "bourne",
  "zsh",
  "fish",
  "dash",
  "ash",
  "ksh",
  "mksh",
  "pdksh",
  "csh",
  "tcsh",
  // Modern shells
  "nu",
  "nushell",
  "elvish",
  "xonsh",
  "ion",
  "osh",
  "ysh",
  "oil",
  // Windows shells
  "powershell",
  "pwsh",
  "ps1",
  "posh",
  "cmd",
  "bat",
  "batch",
  "dos",
  "dosbatch",
  "winbatch",
]);

const SESSION_LANGUAGES = new Set([
  "console",
  "terminal",
  "term",
  "cli",
  "shellsession",
  "shell-session",
  "sh-session",
  "bash-session",
  "zsh-session",
]);

const PLAIN_LANGUAGES = new Set(["", "text", "txt", "plaintext"]);

const POWERSHELL_LANGUAGES = new Set(["powershell", "pwsh", "ps1", "posh"]);
const BATCH_LANGUAGES = new Set(["cmd", "bat", "batch", "dos", "dosbatch", "winbatch"]);

// Allows LF for multiline commands, while rejecting TAB (which triggers interactive
// shell completion when bracketed paste is unconfirmed), other control chars (ESC,
// bare CR), invisible format controls (bidi overrides, zero-width), and U+2028/U+2029.
const UNSAFE_SHELL_CHAR_REGEX = /(?:(?!\n)\p{Cc})|\p{Cf}|[\u2028\u2029]/u;

const UNIVERSAL_PROMPT_REGEX = /^ *(?:\$|❯|PS(?: +[^\n>]{0,200})?>|[A-Za-z]:\\[^\n>]*>) +(?=\S)/;
const SESSION_PROMPT_REGEX = /^ *(?:\$|❯|%|PS(?: +[^\n>]{0,200})?>|[A-Za-z]:\\[^\n>]*>) +(?=\S)/;

const BACKSLASH_CONTINUATION_REGEX = /(?:^|[^\\])(?:\\\\)*\\$/;
const BACKTICK_CONTINUATION_REGEX = /(?:^|[^`])(?:``)*`$/;
const CARET_CONTINUATION_REGEX = /(?:^|[^^])(?:\^\^)*\^$/;

const BATCH_COMMENT_REGEX = /^ *(?:REM(?:\s|$)|::)/i;
const SHELL_COMMENT_REGEX = /^ *#/;
const POSIX_PS2_REGEX = /^ *> /;
const POWERSHELL_PS2_REGEX = /^ *>> /;
const BATCH_PS2_REGEX = /^ *More\? /i;
const BATCH_PROMPT_PREFIX_REGEX = /^[A-Za-z]:\\/;

type ContinuationStyle = "posix" | "powershell" | "batch";

interface ExtractedPromptLines {
  readonly lines: Array<string>;
  readonly finalStyle: ContinuationStyle;
}

export type RunnableShellLanguageKind = "shell" | "session" | "prompted-text";

export interface RunnableShellCodeBlock {
  readonly command: string;
  readonly languageKind: RunnableShellLanguageKind;
}

function normalizeLanguage(language: string): string {
  return language.trim().toLowerCase();
}

function continuationStyleForLanguage(normalizedLang: string): ContinuationStyle {
  if (POWERSHELL_LANGUAGES.has(normalizedLang)) return "powershell";
  if (BATCH_LANGUAGES.has(normalizedLang)) return "batch";
  return "posix";
}

function continuationStyleForPrompt(promptPrefix: string): ContinuationStyle {
  const trimmed = promptPrefix.trimStart();
  if (trimmed.startsWith("PS")) return "powershell";
  if (BATCH_PROMPT_PREFIX_REGEX.test(trimmed)) return "batch";
  return "posix";
}

function endsWithContinuation(line: string, style: ContinuationStyle): boolean {
  if (style === "powershell") return BACKTICK_CONTINUATION_REGEX.test(line);
  if (style === "batch") return CARET_CONTINUATION_REGEX.test(line);
  return BACKSLASH_CONTINUATION_REGEX.test(line);
}

function stripContinuationPrompt(line: string, style: ContinuationStyle): string {
  if (style === "powershell") return line.replace(POWERSHELL_PS2_REGEX, "");
  if (style === "batch") return line.replace(BATCH_PS2_REGEX, "");
  return line.replace(POSIX_PS2_REGEX, "");
}

function isCommentLine(line: string, normalizedLang: string): boolean {
  return BATCH_LANGUAGES.has(normalizedLang)
    ? BATCH_COMMENT_REGEX.test(line)
    : SHELL_COMMENT_REGEX.test(line);
}

function extractPromptedLines(
  lines: ReadonlyArray<string>,
  promptRegex: RegExp,
  defaultStyle: ContinuationStyle,
): ExtractedPromptLines {
  const extracted: Array<string> = [];
  let activeStyle: ContinuationStyle = defaultStyle;
  let inContinuation = false;
  for (const line of lines) {
    if (inContinuation) {
      const stripped = stripContinuationPrompt(line, activeStyle);
      extracted.push(stripped);
      inContinuation = endsWithContinuation(stripped, activeStyle);
      continue;
    }
    const match = promptRegex.exec(line);
    if (!match) continue;
    activeStyle = continuationStyleForPrompt(match[0]);
    const stripped = line.slice(match[0].length);
    extracted.push(stripped);
    inContinuation = endsWithContinuation(stripped, activeStyle);
  }
  return { lines: extracted, finalStyle: activeStyle };
}

function stripShellPromptsIfAllPrompted(
  lines: ReadonlyArray<string>,
  normalizedLang: string,
  defaultStyle: ContinuationStyle,
): ExtractedPromptLines {
  const stripped: Array<string> = [];
  let activeStyle: ContinuationStyle = defaultStyle;
  let sawPrompted = false;
  let inContinuation = false;
  for (const line of lines) {
    if (inContinuation) {
      const next = stripContinuationPrompt(line, activeStyle);
      stripped.push(next);
      inContinuation = endsWithContinuation(next, activeStyle);
      continue;
    }
    if (line.trim().length === 0 || isCommentLine(line, normalizedLang)) {
      stripped.push(line);
      continue;
    }
    const match = UNIVERSAL_PROMPT_REGEX.exec(line);
    if (!match) return { lines: [...lines], finalStyle: defaultStyle };
    sawPrompted = true;
    activeStyle = continuationStyleForPrompt(match[0]);
    const next = line.slice(match[0].length);
    stripped.push(next);
    inContinuation = endsWithContinuation(next, activeStyle);
  }
  return sawPrompted
    ? { lines: stripped, finalStyle: activeStyle }
    : { lines: [...lines], finalStyle: defaultStyle };
}

function trimBlankEdgeLines(lines: ReadonlyArray<string>): Array<string> {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim().length === 0) start += 1;
  while (end > start && lines[end - 1]!.trim().length === 0) end -= 1;
  return lines.slice(start, end);
}

function trimSingleLineCommand(line: string, style: ContinuationStyle): string {
  const startTrimmed = line.trimStart();
  const endTrimmed = startTrimmed.trimEnd();
  if (endTrimmed !== startTrimmed && endsWithContinuation(endTrimmed, style)) {
    return startTrimmed;
  }
  return endTrimmed;
}

export function resolveRunnableShellCodeBlock(input: {
  readonly code: string;
  readonly language: string;
}): RunnableShellCodeBlock | null {
  const normalizedLang = normalizeLanguage(input.language);
  const languageKind: RunnableShellLanguageKind | null = SHELL_LANGUAGES.has(normalizedLang)
    ? "shell"
    : SESSION_LANGUAGES.has(normalizedLang)
      ? "session"
      : PLAIN_LANGUAGES.has(normalizedLang)
        ? "prompted-text"
        : null;
  if (languageKind === null) return null;

  const rawBody = input.code.endsWith("\r\n")
    ? input.code.slice(0, -2)
    : input.code.endsWith("\n")
      ? input.code.slice(0, -1)
      : input.code;
  if (/\r(?!\n)/.test(rawBody)) return null;
  const body = rawBody.replaceAll("\r\n", "\n");
  if (UNSAFE_SHELL_CHAR_REGEX.test(body)) return null;

  const defaultStyle = continuationStyleForLanguage(normalizedLang);
  const lines = body.split("\n");
  let extracted: ExtractedPromptLines;
  if (languageKind === "prompted-text") {
    extracted = extractPromptedLines(lines, UNIVERSAL_PROMPT_REGEX, defaultStyle);
    if (extracted.lines.length === 0) return null;
  } else if (languageKind === "session") {
    const prompted = extractPromptedLines(lines, SESSION_PROMPT_REGEX, defaultStyle);
    extracted = prompted.lines.length > 0 ? prompted : { lines, finalStyle: defaultStyle };
  } else {
    extracted = stripShellPromptsIfAllPrompted(lines, normalizedLang, defaultStyle);
  }

  const trimmedLines = trimBlankEdgeLines(extracted.lines);
  if (trimmedLines.length === 0) return null;

  const hasExecutableLine = trimmedLines.some(
    (line) => line.trim().length > 0 && !isCommentLine(line, normalizedLang),
  );
  if (!hasExecutableLine) return null;

  const command =
    trimmedLines.length === 1
      ? trimSingleLineCommand(trimmedLines[0]!, extracted.finalStyle)
      : trimmedLines.join("\n");
  if (command.trim().length === 0) return null;

  const finalLastLine =
    trimmedLines.length === 1 ? command : trimmedLines[trimmedLines.length - 1]!;
  if (endsWithContinuation(finalLastLine, extracted.finalStyle)) return null;

  return { command, languageKind };
}
