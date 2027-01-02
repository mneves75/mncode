import {
  createFileTreeIconResolver,
  getBuiltInSpriteSheet,
  type FileTreeIcons,
} from "@pierre/trees";
import { T3_FILE_ICON_SPRITE, T3_PIERRE_ICONS } from "@t3tools/shared/fileTreeIcons";
import { INLINE_CODE_POSITION_PATTERN } from "@t3tools/shared/markdownLinks";
import { fileIconPathForMimeType } from "@t3tools/shared/mediaPreview";
import { fileBasename } from "@t3tools/shared/path";

import type { ContextChipAccentKind } from "~/lib/contextChipAccents";

export interface PierreIconResolution {
  name: string;
  token?: string;
}

const PIERRE_ICON_SPRITE_ID = "t3code-pierre-file-icon-sprite";

export { T3_PIERRE_ICONS };

const icons: FileTreeIcons = T3_PIERRE_ICONS;

const completeIconResolver = createFileTreeIconResolver(icons);

const LANGUAGE_EXTENSION_ALIASES: Record<string, string> = {
  ash: "sh",
  bash: "sh",
  "bash-session": "sh",
  bat: "bat",
  batch: "bat",
  bourne: "sh",
  cli: "sh",
  cmd: "bat",
  console: "sh",
  csharp: "cs",
  csh: "sh",
  dash: "sh",
  dos: "bat",
  dosbatch: "bat",
  elixir: "ex",
  fish: "sh",
  haskell: "hs",
  javascript: "js",
  jsx: "jsx",
  kotlin: "kt",
  ksh: "sh",
  markdown: "md",
  mdx: "mdx",
  mksh: "sh",
  nu: "nu",
  nushell: "nu",
  plaintext: "txt",
  posh: "ps1",
  powershell: "ps1",
  pwsh: "ps1",
  python: "py",
  ruby: "rb",
  rust: "rs",
  "sh-session": "sh",
  shell: "sh",
  "shell-script": "sh",
  "shell-session": "sh",
  shellscript: "sh",
  shellsession: "sh",
  swift: "swift",
  tcsh: "sh",
  term: "sh",
  terminal: "sh",
  typescript: "ts",
  tsx: "tsx",
  winbatch: "bat",
  yaml: "yml",
  zsh: "sh",
  "zsh-session": "sh",
};

export function basenameOfPath(pathValue: string): string {
  const slashIndex = pathValue.lastIndexOf("/");
  return slashIndex === -1 ? pathValue : pathValue.slice(slashIndex + 1);
}

const LANGUAGE_FILE_NAMES: Record<string, string> = {
  dockerfile: "Dockerfile",
};

export function syntheticFileNameForLanguageId(languageId: string): string {
  const normalized = languageId.toLowerCase();
  const lookup = (names: Record<string, string>) =>
    Object.hasOwn(names, normalized) ? names[normalized] : undefined;
  return lookup(LANGUAGE_FILE_NAMES) ?? `file.${lookup(LANGUAGE_EXTENSION_ALIASES) ?? normalized}`;
}

export function resolvePierreIconForEntry(
  pathValue: string,
  kind: "file" | "directory",
  mimeType?: string,
): PierreIconResolution | null {
  if (kind === "directory") return null;
  const icon = resolveFileIcon(pathValue);
  return icon?.token === "default" && mimeType
    ? resolveFileIcon(fileIconPathForMimeType(pathValue, mimeType))
    : icon;
}

function resolveFileIcon(pathValue: string) {
  // @pierre/trees only splits paths on `/` and reads extensions from plain objects
  // (so `.constructor` resolves to Object.prototype).
  const icon = completeIconResolver.resolveIcon(
    "file-tree-icon-file",
    fileBasename(pathValue).replace(INLINE_CODE_POSITION_PATTERN, ""),
  );
  const token: unknown = icon?.token;
  return token === undefined || typeof token === "string"
    ? icon
    : completeIconResolver.resolveIcon("file-tree-icon-file", "file");
}

const DOCUMENT_CHIP_KINDS: Readonly<Record<string, ContextChipAccentKind>> = {
  "t3-file-icon-pdf": "doc-pdf",
  "t3-file-icon-word": "doc-word",
  "t3-file-icon-spreadsheet": "doc-spreadsheet",
  "t3-file-icon-slides": "doc-slides",
  "t3-file-icon-epub": "doc-epub",
};

export function documentChipKindForFileName(fileName: string) {
  const icon = resolvePierreIconForEntry(fileName, "file");
  return icon ? DOCUMENT_CHIP_KINDS[icon.name] : undefined;
}

export function hasSpecificPierreIconForFileName(fileName: string): boolean {
  return resolvePierreIconForEntry(fileName, "file")?.token !== "default";
}

/** Puts the icon sprite in `target` once. An icon finds its symbol only in its own document. */
export function ensurePierreIconSprite(
  target = typeof document === "undefined" ? undefined : document,
): void {
  if (!target?.body || target.getElementById(PIERRE_ICON_SPRITE_ID)) return;
  const container = target.createElement("div");
  container.id = PIERRE_ICON_SPRITE_ID;
  container.setAttribute("aria-hidden", "true");
  container.style.position = "absolute";
  container.style.width = "0";
  container.style.height = "0";
  container.style.overflow = "hidden";
  container.style.pointerEvents = "none";
  container.innerHTML = `${getBuiltInSpriteSheet("complete")}${T3_FILE_ICON_SPRITE}`;
  target.body.append(container);
}
