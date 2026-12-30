import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { OPENKODO_DASHBOARD_URL } from "../settings.ts";
import { OpenKodoApiError } from "./catalog.ts";

const MAX_USAGE_RESPONSE_BYTES = 1024 * 1024;
const USAGE_TIMEOUT = "15 seconds";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const validIso = (value: unknown): string | undefined => {
  const raw = nonEmptyString(value);
  if (raw === undefined) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? DateTime.formatIso(DateTime.makeUnsafe(parsed)) : undefined;
};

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

export interface OpenKodoUsageResult {
  readonly email?: string;
  readonly plan?: string;
  readonly usageLimits: ServerProviderUsageLimits;
}

export function parseOpenKodoUsagePayload(body: unknown, checkedAt: string): OpenKodoUsageResult {
  const record = isRecord(body) ? body : {};
  const email = nonEmptyString(record.email);
  const plan = nonEmptyString(record.plan);
  const windows: ServerProviderUsageWindow[] = [];

  const fiveHourPct = finiteNumber(record.window_5h_used_pct);
  if (fiveHourPct !== undefined) {
    const resetsAt = validIso(record.resets_5h_at);
    windows.push({
      id: "five_hour",
      kind: "session",
      label: "5 hours",
      usedPercent: clampPercent(fiveHourPct),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      windowDurationMins: 300,
    });
  }

  const sevenDayPct = finiteNumber(record.window_7d_used_pct);
  if (sevenDayPct !== undefined) {
    const resetsAt = validIso(record.resets_7d_at);
    windows.push({
      id: "seven_day",
      kind: "weekly",
      label: "7 days",
      usedPercent: clampPercent(sevenDayPct),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      windowDurationMins: 10_080,
    });
  }

  const planPct = finiteNumber(record.plan_used_pct);
  if (planPct !== undefined) {
    const resetsAt = validIso(record.period_end);
    windows.push({
      id: "monthly_plan",
      kind: "monthly",
      label: plan ? `${plan} plan` : "Plan",
      usedPercent: clampPercent(planPct),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    });
  }

  return {
    ...(email === undefined ? {} : { email }),
    ...(plan === undefined ? {} : { plan }),
    usageLimits: {
      checkedAt,
      windows,
      externalUsage: { label: "OpenKodo dashboard", url: OPENKODO_DASHBOARD_URL },
    },
  };
}

export const fetchOpenKodoUsage = Effect.fn("OpenKodo.fetchUsage")(function* (input: {
  readonly baseUrl: string;
  readonly apiKey: string;
}) {
  const http = yield* HttpClient.HttpClient;
  const base = input.baseUrl.replace(/\/+$/, "");
  const checkedAt = DateTime.formatIso(yield* DateTime.now);

  return yield* http
    .execute(
      HttpClientRequest.get(`${base}/api/plugin/usage`).pipe(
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
            message: "Could not reach OpenKodo usage endpoint.",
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
              message: `OpenKodo returned HTTP ${response.status} when reading usage.`,
            }),
          );
        }
        return readBoundedText(response, MAX_USAGE_RESPONSE_BYTES).pipe(
          Effect.mapError(
            (cause) =>
              new OpenKodoApiError({
                kind: "request",
                message: "Could not read OpenKodo's usage response.",
                cause,
              }),
          ),
          Effect.flatMap((text) => {
            if (text === undefined) {
              return Effect.fail(
                new OpenKodoApiError({
                  kind: "request",
                  message: "OpenKodo's usage response exceeded the size limit.",
                }),
              );
            }
            const decoded = decodeUnknownJson(text);
            if (decoded._tag === "None") {
              return Effect.fail(
                new OpenKodoApiError({
                  kind: "request",
                  message: "OpenKodo returned usage data mncode could not read.",
                }),
              );
            }
            return Effect.succeed(parseOpenKodoUsagePayload(decoded.value, checkedAt));
          }),
        );
      }),
      Effect.timeoutOrElse({
        duration: USAGE_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new OpenKodoApiError({
              kind: "request",
              message: "OpenKodo took too long to return usage data.",
            }),
          ),
      }),
    );
});
