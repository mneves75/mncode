import {
  isDefaultSidebarRowLayout as isDefaultClientRowLayout,
  resolveSidebarRowLayout as resolveClientRowLayout,
  storedSidebarRowLayout as storedClientRowLayout,
  type SidebarRowLayout,
  type SidebarRowToken,
  type StoredSidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";

export * from "@t3tools/client-runtime/thread-row-layout";

const DEFAULT_WEB_ROW_LAYOUT = {
  top: ["title", "spacer", "time"],
  middle: [],
  bottom: [
    "projectIcon",
    "projectName",
    "branch:wide",
    "environment:wide",
    "spacer",
    "terminals",
    "subagents",
    "pullRequest",
    "issues",
    "agents",
  ],
  hidden: [],
} as const;

const resolvedLayouts = new WeakMap<StoredSidebarRowLayout, SidebarRowLayout>();

export function resolveSidebarRowLayout(stored: StoredSidebarRowLayout): SidebarRowLayout {
  const cached = resolvedLayouts.get(stored);
  if (cached !== undefined) return cached;
  const layout = resolveClientRowLayout(
    stored,
    Object.keys(stored).length === 0 ? DEFAULT_WEB_ROW_LAYOUT : undefined,
  );
  resolvedLayouts.set(stored, layout);
  return layout;
}

export const DEFAULT_SIDEBAR_ROW_LAYOUT = resolveSidebarRowLayout({});

export function isDefaultSidebarRowLayout(layout: SidebarRowLayout): boolean {
  return isDefaultClientRowLayout(layout, DEFAULT_WEB_ROW_LAYOUT);
}

export function storedSidebarRowLayout(layout: SidebarRowLayout): StoredSidebarRowLayout {
  return storedClientRowLayout(layout, DEFAULT_WEB_ROW_LAYOUT);
}

const SHARED_TEXT_CLASS_NAME = "min-w-0 max-w-max basis-0 grow-[100]";

/**
 * Text items split a crowded line evenly and give back what they don't need, so a short branch
 * keeps its full width beside a long project name. Spacers get only what the text leaves over.
 */
export function sidebarRowItemFlexClassName(token: SidebarRowToken, titleStretches: boolean) {
  switch (token.id) {
    case "spacer":
      return "min-w-0 flex-1";
    case "title":
      // A crowded line still leaves the title a few characters.
      return titleStretches
        ? "min-w-12 basis-0 grow-[100]"
        : "min-w-12 max-w-max basis-0 grow-[100]";
    case "projectName":
      return SHARED_TEXT_CLASS_NAME;
    case "branch":
    case "environment":
      return token.form === "compact" ? "shrink-0" : SHARED_TEXT_CLASS_NAME;
    default:
      return "shrink-0";
  }
}
