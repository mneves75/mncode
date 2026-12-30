import * as Schema from "effect/Schema";
import type { ManagedInferenceModel } from "@t3tools/provider-core/server/inferenceGateway";
import type { CustomModelSetting } from "@t3tools/contracts/model";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities, readCustomModelEntries } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { OpenKodoHarness } from "../settings.ts";

export class OpenKodoApiError extends Schema.TaggedError<OpenKodoApiError>()("OpenKodoApiError", {
  kind: Schema.Literals(["unauthorized", "request"]),
  message: Schema.String,
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface OpenKodoModel {
  readonly id: string;
  readonly name: string;
  readonly subProvider?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly reasoningEfforts: ReadonlyArray<string>;
  readonly images: boolean;
  readonly supportsAnthropic?: boolean;
  readonly supportsResponses?: boolean;
}

const MAX_MODELS_RESPONSE_BYTES = 4 * 1024 * 1024;
const MODELS_TIMEOUT = "15 seconds";
const PUBLIC_MODELS_TIMEOUT = "10 seconds";

const CLAUDE_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const STANDARD_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

const stringArray = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value.flatMap((entry) => {
        const trimmed = nonEmptyString(entry);
        return trimmed === undefined ? [] : [trimmed];
      })
    : [];

const readBoundedText = (response: HttpClientResponse.HttpClientResponse, maxBytes: number) => {
  let read = 0;
  return response.stream.pipe(
    Stream.takeWhile((chunk) => {
      read += chunk.byteLength;
      return read <= maxBytes;
    }),
    Stream.decodeText(),
    Stream.mkString,
    Effect.map((body) => (read > maxBytes ? undefined : body)),
  );
};

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const extractEfforts = (
  primary: Readonly<Record<string, unknown>>,
  fallback: Readonly<Record<string, unknown>> | undefined,
): ReadonlyArray<string> => {
  const sources = [
    isRecord(primary.reasoning) ? stringArray(primary.reasoning.efforts) : [],
    stringArray(primary.reasoning_efforts),
    fallback && isRecord(fallback.reasoning) ? stringArray(fallback.reasoning.efforts) : [],
    fallback ? stringArray(fallback.reasoning_efforts) : [],
  ];
  const found = sources.find((list) => list.length > 0) ?? [];
  return [...new Set(found)];
};

const hasImages = (
  primary: Readonly<Record<string, unknown>>,
  fallback: Readonly<Record<string, unknown>> | undefined,
): boolean => {
  const arch = isRecord(primary.architecture) ? primary.architecture : undefined;
  const fallbackArch =
    fallback && isRecord(fallback.architecture) ? fallback.architecture : undefined;
  const modalities = [
    ...stringArray(arch?.input_modalities),
    ...stringArray(fallbackArch?.input_modalities),
  ].map((item) => item.toLowerCase());
  if (modalities.includes("image")) return true;
  const pubCaps = fallback ? stringArray(fallback.capabilities).map((c) => c.toLowerCase()) : [];
  return pubCaps.includes("vision") || pubCaps.includes("image");
};

const formatSubProvider = (provider: string | undefined): string | undefined => {
  if (!provider) return undefined;
  const lower = provider.toLowerCase();
  const known: Readonly<Record<string, string>> = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    deepseek: "DeepSeek",
    glm: "GLM",
    kimi: "Kimi",
    minimax: "MiniMax",
    meta: "Meta",
    tencent: "Tencent",
    mistral: "Mistral",
    amazon: "Amazon",
    qwen: "Qwen",
    subq: "SubQ",
    reflection: "Reflection",
  };
  return known[lower] ?? `${provider.charAt(0).toUpperCase()}${provider.slice(1)}`;
};

function isUsableChatModel(
  raw: Readonly<Record<string, unknown>>,
  pub: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (pub !== undefined) {
    const kind = nonEmptyString(pub.kind)?.toLowerCase();
    if (kind && kind !== "chat") return false;
    if (pub.is_active === false || pub.coming_soon === true) return false;
    return true;
  }
  const arch = isRecord(raw.architecture) ? raw.architecture : undefined;
  if (Array.isArray(arch?.output_modalities)) {
    const outputs = stringArray(arch.output_modalities).map((entry) => entry.toLowerCase());
    if (outputs.length > 0 && !outputs.includes("text")) return false;
  }
  const hasMaxOut =
    positiveInt(raw.max_output_tokens) !== undefined ||
    positiveInt(raw.max_completion_tokens) !== undefined;
  const hasReasoning = raw.reasoning !== undefined || Array.isArray(raw.reasoning_efforts);
  return hasMaxOut || hasReasoning;
}

export function formatOpenKodoEffortLabel(effort: string): string {
  return (
    EFFORT_LABELS[effort.toLowerCase()] ?? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`
  );
}

export function parseOpenKodoCatalogPayload(
  modelsBody: unknown,
  publicCatalogBody?: unknown,
): ReadonlyArray<OpenKodoModel> {
  const rawList = isRecord(modelsBody) && Array.isArray(modelsBody.data) ? modelsBody.data : [];
  const pubMap = new Map<string, Readonly<Record<string, unknown>>>();
  if (isRecord(publicCatalogBody) && Array.isArray(publicCatalogBody.models)) {
    for (const entry of publicCatalogBody.models) {
      if (!isRecord(entry)) continue;
      const code = nonEmptyString(entry.code) ?? nonEmptyString(entry.id);
      if (code !== undefined) pubMap.set(code, entry);
    }
  }
  const models: OpenKodoModel[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const id = nonEmptyString(entry.id) ?? nonEmptyString(entry.code);
    if (id === undefined || seen.has(id)) continue;
    const pub = pubMap.get(id);
    if (!isUsableChatModel(entry, pub)) continue;
    seen.add(id);
    const contextWindow =
      positiveInt(entry.context_length) ?? (pub ? positiveInt(pub.context_window) : undefined);
    const maxOutputTokens =
      positiveInt(entry.max_output_tokens) ??
      positiveInt(entry.max_completion_tokens) ??
      (pub ? positiveInt(pub.max_output) : undefined);
    const pubCaps =
      pub && Array.isArray(pub.capabilities)
        ? stringArray(pub.capabilities).map((cap) => cap.toLowerCase())
        : undefined;
    const subProvider = pub
      ? (formatSubProvider(nonEmptyString(pub.provider)) ?? nonEmptyString(pub.family))
      : undefined;
    models.push({
      id,
      name: nonEmptyString(entry.name) ?? (pub ? nonEmptyString(pub.name) : undefined) ?? id,
      ...(subProvider === undefined ? {} : { subProvider }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      reasoningEfforts: extractEfforts(entry, pub),
      images: hasImages(entry, pub),
      ...(pubCaps === undefined
        ? {}
        : {
            supportsAnthropic: pubCaps.includes("anthropic"),
            supportsResponses: pubCaps.includes("responses"),
          }),
    });
  }
  return models;
}

export const fetchOpenKodoCatalog = Effect.fn("OpenKodo.fetchCatalog")(function* (input: {
  readonly baseUrl: string;
  readonly apiKey: string;
}) {
  const http = yield* HttpClient.HttpClient;
  const base = input.baseUrl.replace(/\/+$/, "");

  const fetchAuthenticated = http
    .execute(
      HttpClientRequest.get(`${base}/v1/models`).pipe(
        HttpClientRequest.setHeader("Accept", "application/json"),
        HttpClientRequest.bearerToken(input.apiKey),
      ),
    )
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(
        (cause) =>
          new OpenKodoApiError({
            kind: "request",
            message: "Could not reach OpenKodo. Check the base URL and your connection.",
            cause,
          }),
      ),
      Effect.flatMap((response) => {
        if (response.status === 401 || response.status === 403) {
          return Effect.fail(
            new OpenKodoApiError({
              kind: "unauthorized",
              status: response.status,
              message: "OpenKodo rejected this API key. Check your key at openkodo.ai/dashboard.",
            }),
          );
        }
        if (response.status < 200 || response.status >= 300) {
          return Effect.fail(
            new OpenKodoApiError({
              kind: "request",
              status: response.status,
              message: `OpenKodo returned HTTP ${response.status} when listing models.`,
            }),
          );
        }
        return readBoundedText(response, MAX_MODELS_RESPONSE_BYTES).pipe(
          Effect.mapError(
            (cause) =>
              new OpenKodoApiError({
                kind: "request",
                message: "Could not read OpenKodo's model list.",
                cause,
              }),
          ),
          Effect.flatMap((text) => {
            if (text === undefined) {
              return Effect.fail(
                new OpenKodoApiError({
                  kind: "request",
                  message: "OpenKodo's model list exceeded the response size limit.",
                }),
              );
            }
            const decoded = decodeUnknownJson(text);
            if (decoded._tag === "None" || !isRecord(decoded.value)) {
              return Effect.fail(
                new OpenKodoApiError({
                  kind: "request",
                  message: "OpenKodo returned a model list mncode could not read.",
                }),
              );
            }
            return Effect.succeed(decoded.value);
          }),
        );
      }),
      Effect.timeoutOrElse({
        duration: MODELS_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new OpenKodoApiError({
              kind: "request",
              message: "OpenKodo took too long to return its model list.",
            }),
          ),
      }),
    );

  const fetchPublic = http
    .execute(
      HttpClientRequest.get(`${base}/api/public/models`).pipe(
        HttpClientRequest.setHeader("Accept", "application/json"),
      ),
    )
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? readBoundedText(response, MAX_MODELS_RESPONSE_BYTES)
          : Effect.undefined,
      ),
      Effect.timeoutOption(PUBLIC_MODELS_TIMEOUT),
      Effect.map((result) => {
        if (result._tag !== "Some" || result.value === undefined) return undefined;
        const decoded = decodeUnknownJson(result.value);
        return decoded._tag === "Some" ? decoded.value : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
    );

  const [modelsBody, publicCatalogBody] = yield* Effect.all([fetchAuthenticated, fetchPublic], {
    concurrency: "unbounded",
  });
  return parseOpenKodoCatalogPayload(modelsBody, publicCatalogBody);
});

export function filterOpenKodoModelsForHarness(
  models: ReadonlyArray<OpenKodoModel>,
  harness: OpenKodoHarness,
): ReadonlyArray<OpenKodoModel> {
  if (harness === "claudeAgent") {
    return models.some((model) => model.supportsAnthropic === true)
      ? models.filter((model) => model.supportsAnthropic !== false)
      : models;
  }
  if (harness === "codex") {
    return models.some((model) => model.supportsResponses === true)
      ? models.filter((model) => model.supportsResponses !== false)
      : models;
  }
  return models;
}

export function openKodoEffortsForHarness(
  efforts: ReadonlyArray<string>,
  harness: OpenKodoHarness,
): ReadonlyArray<string> {
  if (harness === "claudeAgent") return efforts.filter((effort) => CLAUDE_EFFORTS.has(effort));
  if (harness === "pi" || harness === "codex") {
    return efforts.filter((effort) => STANDARD_EFFORTS.has(effort));
  }
  return efforts;
}

export function toOpenKodoServerModels(
  models: ReadonlyArray<OpenKodoModel>,
  harness: OpenKodoHarness,
  customModels: ReadonlyArray<CustomModelSetting>,
): ReadonlyArray<ServerProviderModel> {
  const builtIn: ServerProviderModel[] = models.map((model, index) => {
    const efforts = openKodoEffortsForHarness(model.reasoningEfforts, harness);
    const defaultEffort = efforts.includes("medium")
      ? "medium"
      : efforts.includes("high")
        ? "high"
        : efforts[0];
    return {
      slug: model.id,
      name: model.name,
      subProvider: model.subProvider ?? "OpenKodo",
      isCustom: false,
      ...(index === 0 ? { isDefault: true } : {}),
      capabilities: createModelCapabilities({
        optionDescriptors:
          efforts.length === 0
            ? []
            : [
                {
                  id: "reasoningEffort",
                  label: "Reasoning",
                  type: "select",
                  options: efforts.map((effort) => ({
                    id: effort,
                    label: formatOpenKodoEffortLabel(effort),
                    ...(effort === defaultEffort ? { isDefault: true } : {}),
                  })),
                },
              ],
      }),
    };
  });
  const seen = new Set(builtIn.map((model) => model.slug));
  const extras: ServerProviderModel[] = [];
  for (const entry of readCustomModelEntries(customModels)) {
    if (seen.has(entry.slug)) continue;
    seen.add(entry.slug);
    extras.push({
      slug: entry.slug,
      name: entry.name,
      subProvider: "OpenKodo",
      isCustom: true,
      capabilities: entry.capabilities ?? createModelCapabilities({ optionDescriptors: [] }),
    });
  }
  return [...builtIn, ...extras];
}

export function toOpenKodoManagedModels(
  models: ReadonlyArray<OpenKodoModel>,
): ReadonlyArray<ManagedInferenceModel> {
  return models.map((model) => ({
    id: model.id,
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
    ...(model.reasoningEfforts.length === 0 ? {} : { reasoningEfforts: model.reasoningEfforts }),
    images: model.images,
  }));
}
