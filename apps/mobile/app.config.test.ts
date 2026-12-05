import * as NodeFS from "node:fs";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import * as NodeModule from "node:module";
import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => {
    const env: Record<string, string> = {};
    for (const key of [
      "APP_VARIANT",
      "MNCODE_IOS_BUNDLE_ID",
      "MNCODE_APPLE_TEAM_ID",
      "MNCODE_MOBILE_UPDATES_URL",
      "MNCODE_EAS_PROJECT_ID",
      "MNCODE_EAS_OWNER",
      "T3CODE_MOBILE_UPDATES_ENABLED",
      "T3CODE_IOS_PERSONAL_TEAM",
      "T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID",
    ]) {
      const value = process.env[key];
      if (value !== undefined) {
        env[key] = value;
      }
    }
    return env;
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(
  variant: string | undefined,
  extraEnv: Readonly<Record<string, string | undefined>> = {},
) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  for (const [key, value] of Object.entries(extraEnv)) {
    vi.stubEnv(key, value);
  }
  return (await import("./app.config.ts")).default;
}

it("allows Expo's CommonJS config loader to load the relay URL helper", () => {
  const require = NodeModule.createRequire(import.meta.url);
  expect(require("@t3tools/shared/relayUrl").resolveConfiguredRelayUrl("off")).toBeNull();
});

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "app.mncode"],
  ["development", "app.mncode.dev"],
  ["preview", "app.mncode.preview"],
  ["production", "app.mncode"],
])("uses mncode's iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
});

it.each([
  [undefined, "mncode", ["t3code", "mncode"]],
  ["development", "mncode Dev", ["t3code-dev", "mncode-dev"]],
  ["preview", "mncode Preview", ["t3code-preview", "mncode-preview"]],
  ["production", "mncode", ["t3code", "mncode"]],
])("brands APP_VARIANT=%j as %s and registers both schemes", async (value, name, schemes) => {
  const config = await loadConfig(value);
  expect(config.name).toBe(name);
  expect(config.scheme).toEqual(schemes);
  const icon = `./assets/mncode/${value ?? "production"}.png`;
  expect(config.android?.icon).toBe(icon);
  expect(config.android?.adaptiveIcon).toMatchObject({
    foregroundImage: `./assets/mncode/${value ?? "production"}-foreground.png`,
    backgroundImage: `./assets/mncode/${value ?? "production"}-background.png`,
    monochromeImage: "./assets/mncode/mark.png",
  });
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
});

it("supports MNCODE_IOS_BUNDLE_ID, MNCODE_APPLE_TEAM_ID, and explicit OTA opt-in", async () => {
  const config = await loadConfig("production", {
    MNCODE_IOS_BUNDLE_ID: "com.mneves.mncode",
    MNCODE_APPLE_TEAM_ID: "TEAM123456",
    MNCODE_MOBILE_UPDATES_URL: "https://u.expo.dev/custom-mncode-project",
  });
  expect(config.ios?.bundleIdentifier).toBe("com.mneves.mncode");
  expect(config.ios?.appleTeamId).toBe("TEAM123456");
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.t3tools.t3code",
    "$(AppIdentifierPrefix)com.mneves.mncode",
  ]);
  expect(config.updates?.enabled).toBe(true);
  expect(config.updates?.url).toBe("https://u.expo.dev/custom-mncode-project");
});

it("never points a fork build at the upstream OTA feed, even with the legacy opt-in flag", async () => {
  const config = await loadConfig("production", { T3CODE_MOBILE_UPDATES_ENABLED: "1" });
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
});

it("keeps the existing keychain group first for Personal Team builds", async () => {
  const config = await loadConfig("development", {
    T3CODE_IOS_PERSONAL_TEAM: "1",
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "com.example.mncode.dev",
  });
  expect(config.ios?.bundleIdentifier).toBe("com.example.mncode.dev");
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.t3tools.t3code.dev",
    "$(AppIdentifierPrefix)com.example.mncode.dev",
  ]);
});

it("keeps the keychain group earlier installs stored logins in", async () => {
  const config = await loadConfig("production");
  expect(config.ios?.appleTeamId).toBeUndefined();
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.t3tools.t3code",
    "$(AppIdentifierPrefix)app.mncode",
  ]);
});

it("signs a personal build with the team and bundle ID from the local env", async () => {
  const config = await loadConfig("production", {
    MNCODE_APPLE_TEAM_ID: "ABC1234567",
    MNCODE_IOS_BUNDLE_ID: "com.example.mncode",
  });
  expect(config.ios?.appleTeamId).toBe("ABC1234567");
  expect(config.ios?.bundleIdentifier).toBe("com.example.mncode");
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.t3tools.t3code",
    "$(AppIdentifierPrefix)com.example.mncode",
  ]);
});

it("links an EAS project only when mncode's own is configured", async () => {
  const unlinked = await loadConfig("production");
  expect(unlinked.owner).toBeUndefined();
  expect(unlinked.extra?.eas).not.toHaveProperty("projectId");

  const linked = await loadConfig("production", {
    MNCODE_EAS_PROJECT_ID: "00000000-0000-4000-8000-000000000000",
    MNCODE_EAS_OWNER: "mneves75",
  });
  expect(linked.owner).toBe("mneves75");
  expect(linked.extra?.eas).toMatchObject({ projectId: "00000000-0000-4000-8000-000000000000" });
});

it.each([
  ["development", "dev"],
  ["preview", "nightly"],
  ["production", "prod"],
] as const)("shares the %s desktop channel's icon", async (variant, channel) => {
  const config = await loadConfig(variant);
  expect(config.ios?.icon).toBe(`../../assets/${channel}/app-icon.icon`);
  expect(
    NodeFS.existsSync(new URL(`../../assets/${channel}/app-icon.icon/icon.json`, import.meta.url)),
  ).toBe(true);
  for (const image of [
    config.icon,
    config.android?.adaptiveIcon?.foregroundImage,
    config.android?.adaptiveIcon?.backgroundImage,
  ]) {
    expect(NodeFS.existsSync(new URL(image!, import.meta.url))).toBe(true);
  }
});
