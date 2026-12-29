// oxlint-disable effecttsgo/node-builtin-import -- Machine-bound secret sealing uses node:crypto and /etc/machine-id.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

const SEAL_MAGIC = new Uint8Array([0x00, 0x4d, 0x4e, 0x01]); // \0MN\x01
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MIN_SEALED_BYTES = SEAL_MAGIC.byteLength + NONCE_BYTES + TAG_BYTES;

function deriveSealingKey(masterKey: Uint8Array, hostBinding: string): Uint8Array {
  if (masterKey.byteLength < 16) {
    throw new RangeError("Master key must be at least 16 bytes.");
  }
  return new Uint8Array(
    NodeCrypto.hkdfSync(
      "sha256",
      masterKey,
      Buffer.from("mncode-headless-secret-v1", "utf8"),
      Buffer.from(hostBinding, "utf8"),
      32,
    ),
  );
}

/**
 * Returns a stable host binding string for headless secret sealing so copied profiles fail closed
 * on another machine. Falls back to hostname + arch + platform when no machine ID file exists.
 */
export function readHostBinding(override?: string): string {
  if (override !== undefined && override.trim().length > 0) {
    return override.trim();
  }
  for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      const value = NodeFS.readFileSync(candidate, "utf8").trim();
      if (value.length > 0) return `machine-id:${value}`;
    } catch {
      // Try next candidate.
    }
  }
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Fallback host binding runs outside Effect when /etc/machine-id is absent.
  return `host:${NodeOS.platform()}:${NodeOS.arch()}:${NodeOS.hostname()}`;
}

export function isSealedHeadlessSecret(bytes: Uint8Array): boolean {
  if (bytes.byteLength < MIN_SEALED_BYTES) return false;
  for (let i = 0; i < SEAL_MAGIC.byteLength; i++) {
    if (bytes[i] !== SEAL_MAGIC[i]) return false;
  }
  return true;
}

export function sealHeadlessSecret(input: {
  readonly plaintext: Uint8Array;
  readonly masterKey: Uint8Array;
  readonly hostBinding?: string;
}): Uint8Array {
  const key = deriveSealingKey(input.masterKey, readHostBinding(input.hostBinding));
  const nonce = NodeCrypto.randomBytes(NONCE_BYTES);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(SEAL_MAGIC);
  const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const out = new Uint8Array(
    SEAL_MAGIC.byteLength + NONCE_BYTES + ciphertext.byteLength + TAG_BYTES,
  );
  out.set(SEAL_MAGIC, 0);
  out.set(nonce, SEAL_MAGIC.byteLength);
  out.set(ciphertext, SEAL_MAGIC.byteLength + NONCE_BYTES);
  out.set(tag, SEAL_MAGIC.byteLength + NONCE_BYTES + ciphertext.byteLength);
  return out;
}

export function unsealHeadlessSecret(input: {
  readonly sealed: Uint8Array;
  readonly masterKey: Uint8Array;
  readonly hostBinding?: string;
}): Uint8Array {
  if (!isSealedHeadlessSecret(input.sealed)) {
    throw new Error("Invalid headless secret envelope header.");
  }
  const key = deriveSealingKey(input.masterKey, readHostBinding(input.hostBinding));
  const nonceStart = SEAL_MAGIC.byteLength;
  const ciphertextStart = nonceStart + NONCE_BYTES;
  const tagStart = input.sealed.byteLength - TAG_BYTES;
  const nonce = input.sealed.subarray(nonceStart, ciphertextStart);
  const ciphertext = input.sealed.subarray(ciphertextStart, tagStart);
  const tag = input.sealed.subarray(tagStart);
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(SEAL_MAGIC);
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
}
