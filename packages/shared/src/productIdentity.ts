// mncode's own platform identifiers, kept apart from upstream's so T3 Code and mncode can be
// installed side by side and so upstream merges touch this file instead of every consumer.
// Plain values only: apps/desktop/scripts/electron-launcher.mjs imports it with Node type stripping.

export const PRODUCT_APPLE_TEAM_ID = "Q96FUTC5G8";

export const PRODUCT_MOBILE_APP_IDS = {
  development: "dev.mvneves.mncode.dev",
  preview: "dev.mvneves.mncode.preview",
  production: "dev.mvneves.mncode",
} as const;

export const PRODUCT_DESKTOP_APP_ID = "dev.mvneves.mncode.desktop";
export const PRODUCT_DESKTOP_DEV_APP_ID = "dev.mvneves.mncode.desktop.dev";

/** Electron's WM_CLASS is this name without `.desktop`, so docks match the launcher to the window. */
export const PRODUCT_LINUX_DESKTOP_ENTRY = "dev.mvneves.mncode.Desktop.desktop";
export const PRODUCT_LINUX_DEV_DESKTOP_ENTRY = "dev.mvneves.mncode.Desktop.Development.desktop";
export const PRODUCT_LINUX_WM_CLASS = "dev.mvneves.mncode.Desktop";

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
