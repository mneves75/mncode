import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectScript } from "@t3tools/contracts/project";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  TERMINAL_BRACKETED_PASTE_END,
  TERMINAL_BRACKETED_PASTE_START,
} from "@t3tools/contracts/terminal";

type ProjectScriptSettings = Pick<
  ServerSettings,
  | "defaultProjectScripts"
  | "projectScriptOverrides"
  | "projectSettingsOverrides"
  | "projectSettingsFolded"
>;

export function resolveProjectScripts(
  settings: ProjectScriptSettings,
  project: { id: ProjectId; scripts: readonly ProjectScript[] },
): readonly ProjectScript[] {
  const override = settings.projectSettingsOverrides[project.id]?.defaultProjectScripts;
  if (override !== undefined) return override;
  if (settings.projectSettingsFolded) return settings.defaultProjectScripts;
  const legacy = settings.projectScriptOverrides[project.id];
  if (legacy === null) return settings.defaultProjectScripts;
  return legacy ?? (project.scripts.length > 0 ? project.scripts : settings.defaultProjectScripts);
}

interface ProjectScriptRuntimeEnvInput {
  project: {
    cwd: string;
  };
  worktreePath?: string | null;
  extraEnv?: Record<string, string>;
}

export function projectScriptCwd(input: {
  project: {
    cwd: string;
  };
  worktreePath?: string | null;
}): string {
  return input.worktreePath ?? input.project.cwd;
}

export function projectScriptRuntimeEnv(
  input: ProjectScriptRuntimeEnvInput,
): Record<string, string> {
  const env: Record<string, string> = {
    T3CODE_PROJECT_ROOT: input.project.cwd,
  };
  if (input.worktreePath) {
    env.T3CODE_WORKTREE_PATH = input.worktreePath;
  }
  if (input.extraEnv) {
    return { ...env, ...input.extraEnv };
  }
  return env;
}

export function setupProjectScript(scripts: readonly ProjectScript[]): ProjectScript | null {
  return scripts.find((script) => script.runOnWorktreeCreate) ?? null;
}

export function settleProjectScript(scripts: readonly ProjectScript[]): ProjectScript | null {
  return scripts.find((script) => script.runOnSettle === true) ?? null;
}

/**
 * Leading space omits scripts from Bash/zsh/fish history when configured; PowerShell ignores it.
 * Lines end in CR because PSReadLine does not execute a line on a typed LF.
 */
export function shellCommandTerminalInput(
  command: string,
  options?: { readonly preserveHistory?: boolean; readonly bracketedPaste?: boolean },
): string {
  const normalized = command.replace(/\r\n?/g, "\n");
  const prefix = options?.preserveHistory ? "" : " ";
  const needsPasteFraming =
    options?.bracketedPaste === true && (normalized.includes("\n") || normalized.includes("\t"));
  if (needsPasteFraming) {
    return `${TERMINAL_BRACKETED_PASTE_START}${prefix}${normalized}${TERMINAL_BRACKETED_PASTE_END}\r`;
  }
  return `${prefix}${normalized.replaceAll("\n", "\r")}\r`;
}

/**
 * Returns sequential writes for `terminalInputWriter`. When bracketed paste is used for
 * multiline or tabbed commands, the framed paste and trailing CR are separate writes so
 * chunked >64KB pastes preserve `terminalInputWriter`'s bracketed-paste framing check.
 */
export function shellCommandTerminalWrites(
  command: string,
  options?: { readonly preserveHistory?: boolean; readonly bracketedPaste?: boolean },
): ReadonlyArray<string> {
  const normalized = command.replace(/\r\n?/g, "\n");
  const prefix = options?.preserveHistory ? "" : " ";
  const needsPasteFraming =
    options?.bracketedPaste === true && (normalized.includes("\n") || normalized.includes("\t"));
  if (needsPasteFraming) {
    return [
      `${TERMINAL_BRACKETED_PASTE_START}${prefix}${normalized}${TERMINAL_BRACKETED_PASTE_END}`,
      "\r",
    ];
  }
  return [`${prefix}${normalized.replaceAll("\n", "\r")}\r`];
}

export function projectScriptTerminalInput(command: string): string {
  return shellCommandTerminalInput(command);
}
