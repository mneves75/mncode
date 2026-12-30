// Shared with the client settings form; keep schema code browser- and React Native-safe.
import { CliArgsString, TrimmedString } from "@t3tools/contracts/baseSchemas";
import { CustomModelSetting } from "@t3tools/contracts/model";
import { makeProviderSettingsSchema, secretSetting } from "@t3tools/contracts/settings";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const OPENKODO_DEFAULT_BASE_URL = "https://api.openkodo.ai";
export const OPENKODO_DASHBOARD_URL = "https://openkodo.ai/dashboard";

export const OpenKodoHarness = Schema.Literals(["pi", "opencode", "claudeAgent", "codex"]);
export type OpenKodoHarness = typeof OpenKodoHarness.Type;

const OPENKODO_HARNESS_OPTIONS = [
  { value: "pi", label: "Pi" },
  { value: "opencode", label: "OpenCode" },
  { value: "claudeAgent", label: "Claude Code" },
  { value: "codex", label: "Codex" },
] as const;

export const OpenKodoSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    apiKey: SettingsSecretValue.pipe(
      secretSetting,
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API key",
        description: "OpenKodo API key (ok_live_...) from your dashboard.",
        providerSettingsForm: {
          control: "password",
          signIn: true,
          placeholder: "ok_live_...",
          clearWhenEmpty: "omit",
          descriptionLink: { label: "OpenKodo dashboard", href: OPENKODO_DASHBOARD_URL },
        },
      }),
    ),
    harness: OpenKodoHarness.pipe(
      Schema.withDecodingDefault(Effect.succeed("pi" as const)),
      Schema.annotateKey({
        title: "Agent harness",
        description:
          "Coding agent that runs tools and edits files against OpenKodo models. Pi and OpenCode support all chat models.",
        providerSettingsForm: {
          control: "select",
          options: OPENKODO_HARNESS_OPTIONS,
        },
      }),
    ),
    baseUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Base URL",
        description: "OpenKodo API base URL. Leave blank for https://api.openkodo.ai.",
        providerSettingsForm: {
          placeholder: OPENKODO_DEFAULT_BASE_URL,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    binaryPath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Command",
        description: "Program to run for the selected harness, as a name or a full path.",
        providerSettingsForm: { placeholder: "Automatic", clearWhenEmpty: "persist" },
      }),
    ),
    launchArgs: CliArgsString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Extra arguments for the selected harness.",
        providerSettingsForm: {
          clearWhenEmpty: "omit",
          visibleWhen: { field: "harness", values: ["pi", "claudeAgent", "codex"] },
        },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["apiKey", "harness", "baseUrl", "binaryPath", "launchArgs"],
  },
);
export type OpenKodoSettings = typeof OpenKodoSettings.Type;

export type OpenKodoBaseUrlResult =
  | { readonly ok: true; readonly baseUrl: string; readonly apiV1Url: string }
  | { readonly ok: false; readonly error: string };

export function parseOpenKodoBaseUrl(raw?: string): OpenKodoBaseUrlResult {
  const candidate = raw?.trim() || OPENKODO_DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: "The OpenKodo base URL is not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "The OpenKodo base URL must start with http:// or https://." };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, error: "Put credentials in the API key field, not the base URL." };
  }
  if (url.search !== "" || url.hash !== "") {
    return { ok: false, error: "The OpenKodo base URL cannot include a query string or hash." };
  }
  const pathname = url.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
  const baseUrl = `${url.protocol}//${url.host}${pathname}`;
  return { ok: true, baseUrl, apiV1Url: `${baseUrl}/v1` };
}
