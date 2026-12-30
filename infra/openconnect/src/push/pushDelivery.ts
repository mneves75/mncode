import type {
  RelayAgentActivityAggregateState,
  RelayDeliveryKind,
  RelayDeliveryResult,
  RelaySealedPushEnvelope,
} from "@t3tools/contracts/relay";
import * as Base64Url from "effect/encoding/Base64Url";

import { getUserVaultStub, type OpenConnectEnv } from "../types.ts";

const textEncoder = new TextEncoder();

export interface OpenConnectPushJob {
  readonly userId: string;
  readonly deviceId: string;
  readonly platform: "ios" | "android";
  readonly kind: RelayDeliveryKind | "dismiss";
  readonly token: string;
  readonly bundleId?: string | null;
  readonly apsEnvironment?: "sandbox" | "production" | null;
  readonly environmentId: string;
  readonly threadId?: string;
  readonly deepLink?: string;
  readonly notificationEpoch?: number;
  readonly notificationId?: string;
  readonly notificationSeq?: number;
  readonly title?: string;
  readonly body?: string;
  readonly botId?: string;
  readonly botHandle?: string;
  readonly botAvatarUrl?: string;
  readonly sealedPush?: RelaySealedPushEnvelope | null;
  readonly aggregate?: RelayAgentActivityAggregateState | null;
}

export interface OpenConnectPushOutcome {
  readonly result: RelayDeliveryResult;
  readonly invalidToken: boolean;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function pemToDer(pem: string): Uint8Array {
  const b64 = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const bin = globalThis.atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const apnsJwtCache = new Map<string, { readonly jwt: string; readonly expiresAtMs: number }>();
const fcmTokenCache = new Map<string, { readonly token: string; readonly expiresAtMs: number }>();

async function mintApnsJwt(teamId: string, keyId: string, privateKeyPem: string): Promise<string> {
  const cacheKey = `${teamId}:${keyId}`;
  const nowMs = Date.now();
  const cached = apnsJwtCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 60_000) {
    return cached.jwt;
  }
  const nowSec = Math.floor(nowMs / 1_000);
  const header = Base64Url.encode(textEncoder.encode(JSON.stringify({ alg: "ES256", kid: keyId })));
  const claims = Base64Url.encode(textEncoder.encode(JSON.stringify({ iss: teamId, iat: nowSec })));
  const signingInput = `${header}.${claims}`;
  const key = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(pemToDer(privateKeyPem)),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await globalThis.crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      toArrayBuffer(textEncoder.encode(signingInput)),
    ),
  );
  const jwt = `${signingInput}.${Base64Url.encode(signature)}`;
  apnsJwtCache.set(cacheKey, { jwt, expiresAtMs: nowMs + 50 * 60 * 1_000 });
  return jwt;
}

async function mintFcmAccessToken(
  clientEmail: string,
  privateKeyPem: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const nowMs = Date.now();
  const cached = fcmTokenCache.get(clientEmail);
  if (cached && cached.expiresAtMs > nowMs + 60_000) {
    return cached.token;
  }
  const nowSec = Math.floor(nowMs / 1_000);
  const header = Base64Url.encode(textEncoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = Base64Url.encode(
    textEncoder.encode(
      JSON.stringify({
        iss: clientEmail,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const key = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(pemToDer(privateKeyPem)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await globalThis.crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      toArrayBuffer(textEncoder.encode(signingInput)),
    ),
  );
  const assertion = `${signingInput}.${Base64Url.encode(signature)}`;
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  if (!res.ok) {
    throw new Error(`FCM OAuth token exchange failed (${res.status})`);
  }
  const data = (await res.json()) as {
    readonly access_token: string;
    readonly expires_in?: number;
  };
  fcmTokenCache.set(clientEmail, {
    token: data.access_token,
    expiresAtMs: nowMs + Math.max(60, (data.expires_in ?? 3600) - 60) * 1_000,
  });
  return data.access_token;
}

function isInvalidApnsReason(status: number, reason: string | null): boolean {
  return status === 410 || reason === "BadDeviceToken" || reason === "Unregistered";
}

function buildApnsPayload(job: OpenConnectPushJob): {
  readonly pushType: string;
  readonly topicSuffix: string;
  readonly payload: Record<string, unknown>;
} {
  if (job.kind === "dismiss") {
    return {
      pushType: "background",
      topicSuffix: "",
      payload: {
        aps: { "content-available": 1 },
        t3Dismissal: {
          environmentId: job.environmentId,
          notificationEpoch: job.notificationEpoch ?? 1,
          notificationId: job.notificationId ?? "",
          notificationSeq: job.notificationSeq ?? 0,
        },
      },
    };
  }
  if (
    job.kind === "live_activity_start" ||
    job.kind === "live_activity_update" ||
    job.kind === "live_activity_end"
  ) {
    const event =
      job.kind === "live_activity_start"
        ? "start"
        : job.kind === "live_activity_end"
          ? "end"
          : "update";
    const nowSec = Math.floor(Date.now() / 1_000);
    return {
      pushType: "liveactivity",
      topicSuffix: ".push-type.liveactivity",
      payload: {
        aps: {
          timestamp: nowSec,
          event,
          "content-state": job.aggregate ?? {},
          ...(event === "end" ? { "dismissal-date": nowSec + 60 } : {}),
        },
      },
    };
  }
  const aps: Record<string, unknown> = {
    alert: job.sealedPush
      ? { title: "mncode", body: "New update" }
      : { title: job.title ?? "mncode", body: job.body ?? "Agent update" },
    sound: "default",
    ...(job.sealedPush ? { "mutable-content": 1 } : {}),
  };
  return {
    pushType: "alert",
    topicSuffix: "",
    payload: {
      aps,
      ...(job.sealedPush ? { sealed: job.sealedPush } : {}),
      body: {
        environmentId: job.environmentId,
        ...(job.threadId ? { threadId: job.threadId } : {}),
        ...(job.deepLink ? { deepLink: job.deepLink } : {}),
        ...(job.notificationEpoch !== undefined
          ? { notificationEpoch: job.notificationEpoch }
          : {}),
        ...(job.notificationId ? { notificationId: job.notificationId } : {}),
        ...(job.notificationSeq !== undefined ? { notificationSeq: job.notificationSeq } : {}),
        ...(job.botId ? { botId: job.botId } : {}),
        ...(job.botHandle ? { botHandle: job.botHandle } : {}),
        ...(job.botAvatarUrl ? { botAvatarUrl: job.botAvatarUrl } : {}),
      },
    },
  };
}

export async function deliverPushJob(
  env: OpenConnectEnv,
  job: OpenConnectPushJob,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenConnectPushOutcome> {
  const deliveryKind: RelayDeliveryKind = job.kind === "dismiss" ? "push_notification" : job.kind;

  if (job.platform === "ios") {
    const teamId = env.APPLE_TEAM_ID;
    const keyId = env.APPLE_KEY_ID;
    const privateKeyPem = env.APPLE_PRIVATE_KEY_PEM;
    const bundleId = job.bundleId || env.APNS_DEFAULT_TOPIC;
    if (!teamId || !keyId || !privateKeyPem || !bundleId) {
      return {
        result: {
          deviceId: job.deviceId,
          kind: deliveryKind,
          ok: false,
          apnsStatus: null,
          apnsReason: "apns_not_configured",
          apnsId: null,
        },
        invalidToken: false,
      };
    }
    const jwt = await mintApnsJwt(teamId, keyId, privateKeyPem);
    const { pushType, topicSuffix, payload } = buildApnsPayload(job);
    const host =
      job.apsEnvironment === "sandbox"
        ? "https://api.sandbox.push.apple.com"
        : "https://api.push.apple.com";
    const res = await fetchImpl(`${host}/3/device/${encodeURIComponent(job.token)}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${jwt}`,
        "apns-topic": `${bundleId}${topicSuffix}`,
        "apns-push-type": pushType,
        "apns-priority": pushType === "background" ? "5" : "10",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const apnsId = res.headers.get("apns-id");
    if (res.ok) {
      return {
        result: {
          deviceId: job.deviceId,
          kind: deliveryKind,
          ok: true,
          apnsStatus: res.status,
          apnsReason: null,
          apnsId,
        },
        invalidToken: false,
      };
    }
    const errBody = (await res.json().catch(() => null)) as { readonly reason?: string } | null;
    const reason = typeof errBody?.reason === "string" ? errBody.reason : null;
    return {
      result: {
        deviceId: job.deviceId,
        kind: deliveryKind,
        ok: false,
        apnsStatus: res.status,
        apnsReason: reason,
        apnsId,
      },
      invalidToken: isInvalidApnsReason(res.status, reason),
    };
  }

  // Android FCM HTTP v1
  const projectId = env.FCM_PROJECT_ID;
  const clientEmail = env.FCM_CLIENT_EMAIL;
  const fcmPrivateKey = env.FCM_PRIVATE_KEY_PEM;
  if (!projectId || !clientEmail || !fcmPrivateKey) {
    return {
      result: {
        deviceId: job.deviceId,
        kind: deliveryKind,
        ok: false,
        apnsStatus: null,
        apnsReason: "fcm_not_configured",
        apnsId: null,
      },
      invalidToken: false,
    };
  }
  const accessToken = await mintFcmAccessToken(clientEmail, fcmPrivateKey, fetchImpl);
  const data: Record<string, string> = {
    kind: job.kind,
    environmentId: job.environmentId,
    ...(job.threadId ? { threadId: job.threadId } : {}),
    ...(job.deepLink ? { deepLink: job.deepLink } : {}),
    ...(job.notificationEpoch !== undefined
      ? { notificationEpoch: String(job.notificationEpoch) }
      : {}),
    ...(job.notificationId ? { notificationId: job.notificationId } : {}),
    ...(job.notificationSeq !== undefined ? { notificationSeq: String(job.notificationSeq) } : {}),
    ...(job.botId ? { botId: job.botId } : {}),
    ...(job.botHandle ? { botHandle: job.botHandle } : {}),
    ...(job.botAvatarUrl ? { botAvatarUrl: job.botAvatarUrl } : {}),
    ...(job.sealedPush ? { sealed: JSON.stringify(job.sealedPush) } : {}),
    ...(job.title && !job.sealedPush ? { title: job.title } : {}),
    ...(job.body && !job.sealedPush ? { body: job.body } : {}),
  };
  const res = await fetchImpl(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token: job.token,
          data,
        },
      }),
    },
  );
  if (res.ok) {
    const okJson = (await res.json().catch(() => null)) as { readonly name?: string } | null;
    return {
      result: {
        deviceId: job.deviceId,
        kind: deliveryKind,
        ok: true,
        apnsStatus: res.status,
        apnsReason: null,
        apnsId: typeof okJson?.name === "string" ? okJson.name : null,
      },
      invalidToken: false,
    };
  }
  const errText = await res.text().catch(() => "");
  const invalidToken = res.status === 404 || errText.includes("UNREGISTERED");
  return {
    result: {
      deviceId: job.deviceId,
      kind: deliveryKind,
      ok: false,
      apnsStatus: res.status,
      apnsReason: invalidToken ? "UNREGISTERED" : `fcm_${res.status}`,
      apnsId: null,
    },
    invalidToken,
  };
}

export async function pruneInvalidPushToken(
  env: OpenConnectEnv,
  job: OpenConnectPushJob,
): Promise<void> {
  const vault = getUserVaultStub(env, job.userId);
  await vault.fetch("https://vault.internal/internal/devices/prune-token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deviceId: job.deviceId,
      token: job.token,
      tokenKind:
        job.kind === "live_activity_start" ||
        job.kind === "live_activity_update" ||
        job.kind === "live_activity_end"
          ? "live_activity"
          : "push",
    }),
  });
}

export async function dispatchPushJobs(
  env: OpenConnectEnv,
  jobs: ReadonlyArray<OpenConnectPushJob>,
  fetchImpl?: typeof fetch,
): Promise<ReadonlyArray<RelayDeliveryResult>> {
  if (jobs.length === 0) return [];
  if (env.PUSH_QUEUE && fetchImpl === undefined) {
    await env.PUSH_QUEUE.sendBatch(jobs.map((job) => ({ body: job })));
    return jobs.map((job) => ({
      deviceId: job.deviceId,
      kind: job.kind === "dismiss" ? "push_notification" : job.kind,
      ok: true,
      queued: true,
      apnsStatus: null,
      apnsReason: null,
      apnsId: null,
    }));
  }
  const outcomes = await Promise.all(jobs.map((job) => deliverPushJob(env, job, fetchImpl)));
  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i]!;
    if (outcome.invalidToken) {
      await pruneInvalidPushToken(env, jobs[i]!).catch(() => {});
    }
  }
  return outcomes.map((o) => o.result);
}
