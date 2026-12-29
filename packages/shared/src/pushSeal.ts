/**
 * End-to-end encrypted push notification envelope (`openconnect-push-v1`, AES-256-GCM).
 * Uses the registered native `EdgeE2eeCryptoProvider` on Hermes or WebCrypto elsewhere.
 */
import type { RelaySealedPushEnvelope } from "@t3tools/contracts/relay";
import * as Base64Url from "effect/encoding/Base64Url";

import { getEdgeE2eeCryptoProvider } from "./edgeMux.ts";

export const PUSH_SEAL_VERSION = "openconnect-push-v1" as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function buildAad(environmentId: string, keyId: string): Uint8Array {
  return textEncoder.encode(`${PUSH_SEAL_VERSION}:${environmentId}:${keyId}`);
}

export async function derivePushKeyId(keyBytes: Uint8Array): Promise<string> {
  if (keyBytes.byteLength !== 32) {
    throw new RangeError(`Push seal key must be 32 bytes, got ${keyBytes.byteLength}.`);
  }
  const provider = getEdgeE2eeCryptoProvider();
  const digest =
    provider !== null
      ? await provider.sha256(keyBytes)
      : new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toArrayBuffer(keyBytes)));
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sealPushPayload(input: {
  readonly keyBytes: Uint8Array;
  readonly keyId: string;
  readonly environmentId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}): Promise<RelaySealedPushEnvelope> {
  if (input.keyBytes.byteLength !== 32) {
    throw new RangeError(`Push seal key must be 32 bytes, got ${input.keyBytes.byteLength}.`);
  }
  const plaintext = textEncoder.encode(JSON.stringify(input.payload));
  const aad = buildAad(input.environmentId, input.keyId);
  const provider = getEdgeE2eeCryptoProvider();
  let nonce: Uint8Array;
  let ciphertext: Uint8Array;
  if (provider !== null) {
    nonce = provider.randomBytes(12);
    ciphertext = await provider.aes256GcmEncrypt(input.keyBytes, nonce, aad, plaintext);
  } else {
    nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      toArrayBuffer(input.keyBytes),
      { name: "AES-GCM" },
      false,
      ["encrypt"],
    );
    ciphertext = new Uint8Array(
      await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
        key,
        toArrayBuffer(plaintext),
      ),
    );
  }
  return {
    version: PUSH_SEAL_VERSION,
    keyId: input.keyId,
    nonce: Base64Url.encode(nonce),
    ciphertext: Base64Url.encode(ciphertext),
  };
}

export async function openSealedPushPayload(input: {
  readonly keyBytes: Uint8Array;
  readonly environmentId: string;
  readonly envelope: RelaySealedPushEnvelope;
}): Promise<Record<string, unknown>> {
  if (input.keyBytes.byteLength !== 32) {
    throw new RangeError(`Push seal key must be 32 bytes, got ${input.keyBytes.byteLength}.`);
  }
  if (input.envelope.version !== PUSH_SEAL_VERSION) {
    throw new Error(`Unsupported sealed push version: ${input.envelope.version}`);
  }
  const nonceDecoded = Base64Url.decode(input.envelope.nonce);
  const ciphertextDecoded = Base64Url.decode(input.envelope.ciphertext);
  if (nonceDecoded._tag !== "Success" || nonceDecoded.success.byteLength !== 12) {
    throw new Error("Invalid sealed push nonce encoding.");
  }
  if (ciphertextDecoded._tag !== "Success" || ciphertextDecoded.success.byteLength < 16) {
    throw new Error("Invalid sealed push ciphertext encoding.");
  }
  const aad = buildAad(input.environmentId, input.envelope.keyId);
  const provider = getEdgeE2eeCryptoProvider();
  let plaintext: Uint8Array;
  if (provider !== null) {
    plaintext = await provider.aes256GcmDecrypt(
      input.keyBytes,
      nonceDecoded.success,
      aad,
      ciphertextDecoded.success,
    );
  } else {
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      toArrayBuffer(input.keyBytes),
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    plaintext = new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toArrayBuffer(nonceDecoded.success),
          additionalData: toArrayBuffer(aad),
        },
        key,
        toArrayBuffer(ciphertextDecoded.success),
      ),
    );
  }
  const parsed: unknown = JSON.parse(textDecoder.decode(plaintext));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Sealed push payload must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}
