// Neutral public mncode IDs kept apart from upstream so both apps coexist and merges stay localized.
// Plain values only: electron-launcher.mjs imports this with Node type stripping.
// Personal Apple Team / bundle IDs live in gitignored .env (MNCODE_APPLE_TEAM_ID / MNCODE_IOS_BUNDLE_ID).

export const PRODUCT_MOBILE_APP_IDS = {
  development: "app.mncode.dev",
  preview: "app.mncode.preview",
  production: "app.mncode",
} as const;

export const PRODUCT_DESKTOP_APP_ID = "app.mncode.desktop";
export const PRODUCT_DESKTOP_DEV_APP_ID = "app.mncode.desktop.dev";

/** Electron's WM_CLASS is this name without `.desktop`, so docks match the launcher to the window. */
export const PRODUCT_LINUX_DESKTOP_ENTRY = "app.mncode.Desktop.desktop";
export const PRODUCT_LINUX_DEV_DESKTOP_ENTRY = "app.mncode.Desktop.Development.desktop";
export const PRODUCT_LINUX_WM_CLASS = "app.mncode.Desktop";

/** Launchers mncode wrote under upstream's names before it had its own. */
export const LEGACY_LINUX_DESKTOP_ENTRIES = [
  "com.t3tools.T3Code.desktop",
  "com.t3tools.T3Code.Development.desktop",
] as const;

/**
 * Keychain groups mobile builds stored credentials in before mncode had its own app IDs. They
 * stay first, the group new items land in, so an updated install still finds its saved logins.
 */
export const LEGACY_MOBILE_KEYCHAIN_GROUPS = {
  development: "com.t3tools.t3code.dev",
  preview: "com.t3tools.t3code.preview",
  production: "com.t3tools.t3code",
} as const;

/**
 * `MNCODE_*` variables stand in for upstream's `T3CODE_*` names, read once at process start so the
 * rest of the code keeps upstream's names. An explicitly set `T3CODE_*` value wins.
 */
export function applyMncodeEnvAliases(env: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("MNCODE_") || value === undefined) continue;
    const upstreamKey = `T3CODE_${key.slice("MNCODE_".length)}`;
    if (env[upstreamKey] === undefined) env[upstreamKey] = value;
  }
}
