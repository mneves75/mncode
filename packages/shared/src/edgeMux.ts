/**
 * Transport-agnostic binary multiplexing codec, frame coalescer, optional deflate-raw compression,
 * and blind E2EE (`e2ee_v1: p256-hkdf-aes256gcm`) for OpenConnect `edge_ws` uplinks.
 */
import * as Base64Url from "effect/encoding/Base64Url";

export const EDGE_MUX_VERSION = 1 as const;
export const EDGE_MUX_MAX_CHUNK_BYTES = 256 * 1024;
const EDGE_MUX_COMPRESS_THRESHOLD_BYTES = 1024;
export const EDGE_MUX_DEFAULT_COALESCE_MS = 16;
export const EDGE_MUX_MAX_AGGREGATE_BUFFER_BYTES = 2 * 1024 * 1024;
export const EDGE_E2EE_SUITE_V1 = "e2ee_v1:p256-hkdf-aes256gcm" as const;

export const EdgeMuxFrameType = {
  HELLO: 0x01,
  RPC_DATA: 0x02,
  E2EE_INIT: 0x03,
  E2EE_ACK: 0x04,
  HTTP_REQ_START: 0x10,
  HTTP_REQ_CHUNK: 0x11,
  HTTP_REQ_END: 0x12,
  HTTP_RES_START: 0x13,
  HTTP_RES_CHUNK: 0x14,
  HTTP_RES_END: 0x15,
  TCP_OPEN: 0x20,
  TCP_OPEN_ACK: 0x21,
  TCP_DATA: 0x22,
  TCP_CLOSE: 0x23,
  WINDOW_UPDATE: 0x30,
  CHANNEL_CLOSE: 0x31,
  ERROR: 0x7f,
} as const;
export type EdgeMuxFrameType = (typeof EdgeMuxFrameType)[keyof typeof EdgeMuxFrameType];

export const EdgeMuxFlags = {
  NONE: 0x00,
  COMPRESSED_DEFLATE_RAW: 0x01,
  ENCRYPTED_E2EE_V1: 0x02,
  BATCHED_FRAMES: 0x04,
} as const;

export interface EdgeMuxFrame {
  readonly version: number;
  readonly type: EdgeMuxFrameType;
  readonly flags: number;
  readonly channelId: number;
  readonly seq: number;
  readonly payload: Uint8Array;
}

const HEADER_BYTES = 13; // [1B ver][1B type][1B flags][2B channelId][8B seq]
const MAX_SAFE_SEQ_HI = 0x1fffff; // Math.floor(Number.MAX_SAFE_INTEGER / 2^32)
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const C2S_INFO = textEncoder.encode("c2s");
const S2C_INFO = textEncoder.encode("s2c");

function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function unsignedDigitCount(value: number): number {
  let n = value;
  let digits = 1;
  while (n >= 10) {
    n = Math.floor(n / 10);
    digits += 1;
  }
  return digits;
}

function writeUnsignedAscii(out: Uint8Array, endOffset: number, value: number): void {
  let n = value;
  let pos = endOffset;
  do {
    pos -= 1;
    out[pos] = 0x30 + (n % 10);
    n = Math.floor(n / 10);
  } while (n > 0);
}

function buildFrameAad(
  prefix: Uint8Array,
  channelId: number,
  seq: number,
): Uint8Array<ArrayBuffer> {
  const chDigits = unsignedDigitCount(channelId);
  const seqDigits = unsignedDigitCount(seq);
  const out = new Uint8Array(prefix.byteLength + chDigits + 1 + seqDigits);
  out.set(prefix, 0);
  const chEnd = prefix.byteLength + chDigits;
  writeUnsignedAscii(out, chEnd, channelId);
  out[chEnd] = 0x3a; // ':'
  writeUnsignedAscii(out, out.byteLength, seq);
  return out;
}

function assertValidChannelId(channelId: number): void {
  if (!Number.isSafeInteger(channelId) || channelId < 0 || channelId > 0xffff) {
    throw new RangeError(`Invalid mux channelId: ${channelId}`);
  }
}

export function encodeEdgeMuxFrame(frame: EdgeMuxFrame): Uint8Array {
  assertValidChannelId(frame.channelId);
  if (!Number.isSafeInteger(frame.seq) || frame.seq < 0) {
    throw new RangeError(`Invalid mux seq: ${frame.seq}`);
  }
  if (frame.payload.byteLength > EDGE_MUX_MAX_CHUNK_BYTES * 4) {
    throw new RangeError(`Mux frame payload exceeds hard limit: ${frame.payload.byteLength}`);
  }
  const out = new Uint8Array(HEADER_BYTES + frame.payload.byteLength);
  out[0] = frame.version & 0xff;
  out[1] = frame.type & 0xff;
  out[2] = frame.flags & 0xff;
  out[3] = (frame.channelId >>> 8) & 0xff;
  out[4] = frame.channelId & 0xff;
  const seq = frame.seq;
  const hi = Math.floor(seq / 0x100000000);
  const lo = seq >>> 0;
  out[5] = (hi >>> 24) & 0xff;
  out[6] = (hi >>> 16) & 0xff;
  out[7] = (hi >>> 8) & 0xff;
  out[8] = hi & 0xff;
  out[9] = (lo >>> 24) & 0xff;
  out[10] = (lo >>> 16) & 0xff;
  out[11] = (lo >>> 8) & 0xff;
  out[12] = lo & 0xff;
  out.set(frame.payload, HEADER_BYTES);
  return out;
}

export function decodeEdgeMuxFrame(raw: Uint8Array): EdgeMuxFrame {
  if (raw.byteLength < HEADER_BYTES) {
    throw new Error(`Truncated mux frame (${raw.byteLength} bytes).`);
  }
  const version = raw[0]!;
  if (version !== EDGE_MUX_VERSION) {
    throw new Error(`Unsupported mux protocol version: ${version}`);
  }
  const type = raw[1]! as EdgeMuxFrameType;
  const flags = raw[2]!;
  const channelId = (raw[3]! << 8) | raw[4]!;
  const hi = ((raw[5]! << 24) >>> 0) + (raw[6]! << 16) + (raw[7]! << 8) + raw[8]!;
  if (hi > MAX_SAFE_SEQ_HI) {
    throw new Error("Mux frame sequence number out of safe range.");
  }
  const lo = ((raw[9]! << 24) >>> 0) + (raw[10]! << 16) + (raw[11]! << 8) + raw[12]!;
  const seq = hi * 0x100000000 + lo;
  return {
    version,
    type,
    flags,
    channelId,
    seq,
    payload: raw.subarray(HEADER_BYTES),
  };
}

/** Length-prefixed batch packing ([4B len][bytes]...) for 16ms frame coalescing. */
export function packBatchPayloads(items: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0;
  for (let i = 0; i < items.length; i++) total += 4 + items[i]!.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const len = item.byteLength;
    out[offset] = (len >>> 24) & 0xff;
    out[offset + 1] = (len >>> 16) & 0xff;
    out[offset + 2] = (len >>> 8) & 0xff;
    out[offset + 3] = len & 0xff;
    offset += 4;
    out.set(item, offset);
    offset += len;
  }
  return out;
}

export function unpackBatchPayloads(packed: Uint8Array): ReadonlyArray<Uint8Array> {
  const result: Array<Uint8Array> = [];
  const total = packed.byteLength;
  let offset = 0;
  while (offset < total) {
    if (offset + 4 > total) {
      throw new Error("Corrupt batched mux payload: truncated length prefix.");
    }
    const len =
      ((packed[offset]! << 24) >>> 0) +
      (packed[offset + 1]! << 16) +
      (packed[offset + 2]! << 8) +
      packed[offset + 3]!;
    offset += 4;
    if (offset + len > total) {
      throw new Error("Corrupt batched mux payload: truncated item.");
    }
    result.push(packed.subarray(offset, offset + len));
    offset += len;
  }
  return result;
}

export interface EdgeE2eeCryptoProvider {
  readonly randomBytes: (length: number) => Uint8Array;
  readonly sha256: (data: Uint8Array) => Promise<Uint8Array>;
  readonly generateP256KeyPair: () => Promise<{
    readonly privateKeyRaw: Uint8Array;
    readonly publicKeyRaw: Uint8Array;
  }>;
  readonly p256Ecdh: (privateKeyRaw: Uint8Array, peerPublicRaw: Uint8Array) => Promise<Uint8Array>;
  readonly hkdfSha256: (
    ikm: Uint8Array,
    salt: Uint8Array,
    info: Uint8Array,
    length: number,
  ) => Promise<Uint8Array>;
  readonly aes256GcmEncrypt: (
    key: Uint8Array,
    nonce: Uint8Array,
    aad: Uint8Array,
    plaintext: Uint8Array,
  ) => Promise<Uint8Array>;
  readonly aes256GcmDecrypt: (
    key: Uint8Array,
    nonce: Uint8Array,
    aad: Uint8Array,
    ciphertextWithTag: Uint8Array,
  ) => Promise<Uint8Array>;
  readonly verifyEd25519Spki: (
    spkiDer: Uint8Array,
    signature: Uint8Array,
    message: Uint8Array,
  ) => Promise<boolean>;
  readonly deflateRaw: (data: Uint8Array) => Promise<Uint8Array>;
  readonly inflateRaw: (data: Uint8Array, maxOutputBytes: number) => Promise<Uint8Array>;
}

let customCryptoProvider: EdgeE2eeCryptoProvider | null = null;

export function registerEdgeE2eeCryptoProvider(provider: EdgeE2eeCryptoProvider | null): void {
  customCryptoProvider = provider;
}

export function getEdgeE2eeCryptoProvider(): EdgeE2eeCryptoProvider | null {
  return customCryptoProvider;
}

export function hasEdgeE2eeCryptoSupport(): boolean {
  if (customCryptoProvider !== null) {
    return true;
  }
  const subtle = globalThis.crypto?.subtle;
  return (
    subtle !== undefined &&
    typeof subtle.generateKey === "function" &&
    typeof subtle.deriveBits === "function" &&
    typeof subtle.importKey === "function" &&
    typeof subtle.encrypt === "function" &&
    typeof subtle.decrypt === "function" &&
    typeof globalThis.DecompressionStream === "function"
  );
}

export async function maybeCompressPayload(
  payload: Uint8Array,
  thresholdBytes = EDGE_MUX_COMPRESS_THRESHOLD_BYTES,
  cryptoProvider?: EdgeE2eeCryptoProvider | null,
): Promise<{ readonly bytes: Uint8Array; readonly compressed: boolean }> {
  if (payload.byteLength < thresholdBytes) {
    return { bytes: payload, compressed: false };
  }
  const provider = cryptoProvider ?? customCryptoProvider;
  if (provider !== null) {
    const compressed = await provider.deflateRaw(payload);
    if (compressed.byteLength >= payload.byteLength) {
      return { bytes: payload, compressed: false };
    }
    return { bytes: compressed, compressed: true };
  }
  if (typeof CompressionStream === "undefined") {
    return { bytes: payload, compressed: false };
  }
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(toBufferSource(payload)).then(() => writer.close());
  const readPromise = new Response(stream.readable).arrayBuffer();
  const [, compressedBuf] = await Promise.all([writePromise, readPromise]);
  const compressed = new Uint8Array(compressedBuf);
  if (compressed.byteLength >= payload.byteLength) {
    return { bytes: payload, compressed: false };
  }
  return { bytes: compressed, compressed: true };
}

export async function decompressPayload(
  payload: Uint8Array,
  maxOutputBytes = EDGE_MUX_MAX_AGGREGATE_BUFFER_BYTES,
  cryptoProvider?: EdgeE2eeCryptoProvider | null,
): Promise<Uint8Array> {
  const provider = cryptoProvider ?? customCryptoProvider;
  if (provider !== null) {
    return provider.inflateRaw(payload, maxOutputBytes);
  }
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream is unavailable in this runtime.");
  }
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  void writer
    .write(toBufferSource(payload))
    .then(() => writer.close())
    .catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxOutputBytes) {
      await reader.cancel();
      throw new Error(`Decompressed payload exceeds max limit (${maxOutputBytes} bytes).`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** 16ms burst coalescer that batches small outgoing messages into one binary mux frame. */
export class EdgeFrameCoalescer {
  private queue: Array<Uint8Array> = [];
  private queuedBytes = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly flushWindowMs: number;
  private readonly maxBatchBytes: number;
  private readonly onFlush: (items: ReadonlyArray<Uint8Array>) => void;

  constructor(options: {
    readonly flushWindowMs?: number;
    readonly maxBatchBytes?: number;
    readonly onFlush: (items: ReadonlyArray<Uint8Array>) => void;
  }) {
    this.flushWindowMs = options.flushWindowMs ?? EDGE_MUX_DEFAULT_COALESCE_MS;
    this.maxBatchBytes = options.maxBatchBytes ?? EDGE_MUX_MAX_CHUNK_BYTES;
    this.onFlush = options.onFlush;
  }

  push(item: Uint8Array): void {
    this.queue.push(item);
    this.queuedBytes += item.byteLength;
    if (this.queuedBytes >= this.maxBatchBytes) {
      this.flushNow();
      return;
    }
    if (this.timer === null) {
      // oxlint-disable-next-line effecttsgo/global-timers -- Coalescer is shared across plain WebSocket/Worker runtimes outside Effect fibers.
      this.timer = setTimeout(() => {
        this.flushNow();
      }, this.flushWindowMs);
    }
  }

  flushNow(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.queue.length === 0) return;
    const batch = this.queue;
    this.queue = [];
    this.queuedBytes = 0;
    this.onFlush(batch);
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.queue = [];
    this.queuedBytes = 0;
  }
}

export interface EdgeE2eeInitMessage {
  readonly suite: typeof EDGE_E2EE_SUITE_V1;
  readonly environmentId: string;
  readonly clientEphemeralPubRaw: string; // base64url 65B uncompressed P-256 point
  readonly clientNonce: string; // base64url 16B
  readonly clientDpopThumbprint?: string;
}

export interface EdgeE2eeAckMessage {
  readonly suite: typeof EDGE_E2EE_SUITE_V1;
  readonly environmentId: string;
  readonly serverEphemeralPubRaw: string; // base64url 65B uncompressed P-256 point
  readonly serverNonce: string; // base64url 16B
  readonly hostSignature: string; // base64url Ed25519 signature over canonical transcript
}

function buildHandshakeTranscript(input: {
  readonly suite: string;
  readonly environmentId: string;
  readonly clientEphemeralPubRaw: string;
  readonly serverEphemeralPubRaw: string;
  readonly clientNonce: string;
  readonly serverNonce: string;
}): Uint8Array {
  return textEncoder.encode(
    [
      "openconnect-e2ee-v1",
      input.suite,
      input.environmentId,
      input.clientEphemeralPubRaw,
      input.serverEphemeralPubRaw,
      input.clientNonce,
      input.serverNonce,
    ].join("\n"),
  );
}

function normalizePemToDer(pem: string): Uint8Array {
  const b64 = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const bin = globalThis.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

type WebCryptoKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

async function importEd25519PrivateKey(pkcs8Pem: string): Promise<WebCryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "pkcs8",
    toBufferSource(normalizePemToDer(pkcs8Pem)),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
}

async function importEd25519PublicKey(spkiPem: string): Promise<WebCryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "spki",
    toBufferSource(normalizePemToDer(spkiPem)),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
}

async function deriveSessionKeys(input: {
  readonly localPrivateKey: WebCryptoKey;
  readonly peerPublicRaw: Uint8Array;
  readonly transcript: Uint8Array;
  readonly role: "client" | "server";
}): Promise<{ readonly sendKey: WebCryptoKey; readonly recvKey: WebCryptoKey }> {
  const peerKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toBufferSource(input.peerPublicRaw),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: "ECDH", public: peerKey },
    input.localPrivateKey,
    256,
  );
  const hkdfKey = await globalThis.crypto.subtle.importKey("raw", sharedBits, "HKDF", false, [
    "deriveKey",
  ]);
  const salt = await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(input.transcript));

  const c2sKey = await globalThis.crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: toBufferSource(C2S_INFO) },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    input.role === "client" ? ["encrypt"] : ["decrypt"],
  );
  const s2cKey = await globalThis.crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: toBufferSource(S2C_INFO) },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    input.role === "server" ? ["encrypt"] : ["decrypt"],
  );
  return input.role === "client"
    ? { sendKey: c2sKey, recvKey: s2cKey }
    : { sendKey: s2cKey, recvKey: c2sKey };
}

function makeCounterNonce(directionByte: number, seq: number): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(12);
  nonce[3] = directionByte & 0xff;
  const hi = Math.floor(seq / 0x100000000);
  const lo = seq >>> 0;
  nonce[4] = (hi >>> 24) & 0xff;
  nonce[5] = (hi >>> 16) & 0xff;
  nonce[6] = (hi >>> 8) & 0xff;
  nonce[7] = hi & 0xff;
  nonce[8] = (lo >>> 24) & 0xff;
  nonce[9] = (lo >>> 16) & 0xff;
  nonce[10] = (lo >>> 8) & 0xff;
  nonce[11] = lo & 0xff;
  return nonce;
}

/**
 * 6-digit Short Authentication String (SAS) for out-of-band active-MITM key pinning verification.
 */
type SessionCipher =
  | {
      readonly kind: "webcrypto";
      readonly sendKey: WebCryptoKey;
      readonly recvKey: WebCryptoKey;
    }
  | {
      readonly kind: "provider";
      readonly provider: EdgeE2eeCryptoProvider;
      readonly sendKey: Uint8Array;
      readonly recvKey: Uint8Array;
    };

export async function computeEnvironmentSasCode(
  environmentPublicKeyPem: string,
  clientDpopThumbprint: string,
): Promise<string> {
  const input = textEncoder.encode(`${environmentPublicKeyPem.trim()}\n${clientDpopThumbprint}`);
  const provider = customCryptoProvider;
  const digest =
    provider !== null
      ? await provider.sha256(input)
      : new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(input)));
  const value =
    (((digest[0]! << 24) >>> 0) + (digest[1]! << 16) + (digest[2]! << 8) + digest[3]!) % 1_000_000;
  return String(value).padStart(6, "0");
}

/**
 * Bidirectional blind-E2EE session cipher (`e2ee_v1: p256-hkdf-aes256gcm`) with strictly monotonic
 * sequence numbers preventing replay and frame-reordering attacks.
 */
export class EdgeE2eeSession {
  private sendSeq = 0;
  private lastRecvSeq = -1;
  private readonly sendDir: number;
  private readonly recvDir: number;
  private readonly cipher: SessionCipher;
  private readonly aadPrefix: Uint8Array;
  readonly environmentId: string;

  private constructor(options: {
    readonly environmentId: string;
    readonly role: "client" | "server";
    readonly cipher: SessionCipher;
  }) {
    this.environmentId = options.environmentId;
    this.aadPrefix = textEncoder.encode(`${options.environmentId}:`);
    this.cipher = options.cipher;
    this.sendDir = options.role === "client" ? 1 : 2;
    this.recvDir = options.role === "client" ? 2 : 1;
  }

  static async createClientHandshake(input: {
    readonly environmentId: string;
    readonly clientDpopThumbprint?: string;
    readonly cryptoProvider?: EdgeE2eeCryptoProvider | null;
  }): Promise<{
    readonly init: EdgeE2eeInitMessage;
    readonly complete: (input: {
      readonly ack: EdgeE2eeAckMessage;
      readonly expectedEnvironmentPublicKeyPem: string;
    }) => Promise<EdgeE2eeSession>;
  }> {
    const provider = input.cryptoProvider ?? customCryptoProvider;
    if (provider !== null) {
      const ephemeral = await provider.generateP256KeyPair();
      const clientNonceBytes = provider.randomBytes(16);
      const init: EdgeE2eeInitMessage = {
        suite: EDGE_E2EE_SUITE_V1,
        environmentId: input.environmentId,
        clientEphemeralPubRaw: Base64Url.encode(ephemeral.publicKeyRaw),
        clientNonce: Base64Url.encode(clientNonceBytes),
        ...(input.clientDpopThumbprint ? { clientDpopThumbprint: input.clientDpopThumbprint } : {}),
      };
      return {
        init,
        complete: async ({ ack, expectedEnvironmentPublicKeyPem }) => {
          if (ack.suite !== EDGE_E2EE_SUITE_V1 || ack.environmentId !== input.environmentId) {
            throw new Error("E2EE handshake suite or environmentId mismatch.");
          }
          const transcript = buildHandshakeTranscript({
            suite: ack.suite,
            environmentId: input.environmentId,
            clientEphemeralPubRaw: init.clientEphemeralPubRaw,
            serverEphemeralPubRaw: ack.serverEphemeralPubRaw,
            clientNonce: init.clientNonce,
            serverNonce: ack.serverNonce,
          });
          const sigBytes = Base64Url.decode(ack.hostSignature);
          if (sigBytes._tag !== "Success") {
            throw new Error("Invalid E2EE host signature encoding.");
          }
          const spkiDer = normalizePemToDer(expectedEnvironmentPublicKeyPem);
          const verified = await provider.verifyEd25519Spki(spkiDer, sigBytes.success, transcript);
          if (!verified) {
            throw new Error("E2EE host Ed25519 identity signature verification failed.");
          }
          const serverPubRaw = Base64Url.decode(ack.serverEphemeralPubRaw);
          if (serverPubRaw._tag !== "Success") {
            throw new Error("Invalid server ephemeral public key encoding.");
          }
          const sharedBits = await provider.p256Ecdh(ephemeral.privateKeyRaw, serverPubRaw.success);
          const salt = await provider.sha256(transcript);
          const c2sKey = await provider.hkdfSha256(sharedBits, salt, C2S_INFO, 32);
          const s2cKey = await provider.hkdfSha256(sharedBits, salt, S2C_INFO, 32);
          return new EdgeE2eeSession({
            environmentId: input.environmentId,
            role: "client",
            cipher: { kind: "provider", provider, sendKey: c2sKey, recvKey: s2cKey },
          });
        },
      };
    }

    const ephemeral = await globalThis.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const pubRaw = new Uint8Array(
      await globalThis.crypto.subtle.exportKey("raw", ephemeral.publicKey),
    );
    const clientNonceBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const init: EdgeE2eeInitMessage = {
      suite: EDGE_E2EE_SUITE_V1,
      environmentId: input.environmentId,
      clientEphemeralPubRaw: Base64Url.encode(pubRaw),
      clientNonce: Base64Url.encode(clientNonceBytes),
      ...(input.clientDpopThumbprint ? { clientDpopThumbprint: input.clientDpopThumbprint } : {}),
    };

    return {
      init,
      complete: async ({ ack, expectedEnvironmentPublicKeyPem }) => {
        if (ack.suite !== EDGE_E2EE_SUITE_V1 || ack.environmentId !== input.environmentId) {
          throw new Error("E2EE handshake suite or environmentId mismatch.");
        }
        const transcript = buildHandshakeTranscript({
          suite: ack.suite,
          environmentId: input.environmentId,
          clientEphemeralPubRaw: init.clientEphemeralPubRaw,
          serverEphemeralPubRaw: ack.serverEphemeralPubRaw,
          clientNonce: init.clientNonce,
          serverNonce: ack.serverNonce,
        });
        const sigBytes = Base64Url.decode(ack.hostSignature);
        if (sigBytes._tag !== "Success") {
          throw new Error("Invalid E2EE host signature encoding.");
        }
        const hostKey = await importEd25519PublicKey(expectedEnvironmentPublicKeyPem);
        const verified = await globalThis.crypto.subtle.verify(
          { name: "Ed25519" },
          hostKey,
          toBufferSource(sigBytes.success),
          toBufferSource(transcript),
        );
        if (!verified) {
          throw new Error("E2EE host Ed25519 identity signature verification failed.");
        }
        const serverPubRaw = Base64Url.decode(ack.serverEphemeralPubRaw);
        if (serverPubRaw._tag !== "Success") {
          throw new Error("Invalid server ephemeral public key encoding.");
        }
        const keys = await deriveSessionKeys({
          localPrivateKey: ephemeral.privateKey,
          peerPublicRaw: serverPubRaw.success,
          transcript,
          role: "client",
        });
        return new EdgeE2eeSession({
          environmentId: input.environmentId,
          role: "client",
          cipher: { kind: "webcrypto", ...keys },
        });
      },
    };
  }

  static async acceptClientHandshake(input: {
    readonly init: EdgeE2eeInitMessage;
    readonly environmentId: string;
    readonly environmentPrivateKeyPem: string;
    readonly cryptoProvider?: EdgeE2eeCryptoProvider | null;
  }): Promise<{ readonly ack: EdgeE2eeAckMessage; readonly session: EdgeE2eeSession }> {
    if (
      input.init.suite !== EDGE_E2EE_SUITE_V1 ||
      input.init.environmentId !== input.environmentId
    ) {
      throw new Error("E2EE init suite or environmentId mismatch.");
    }
    const clientPubRaw = Base64Url.decode(input.init.clientEphemeralPubRaw);
    if (clientPubRaw._tag !== "Success" || clientPubRaw.success.byteLength !== 65) {
      throw new Error("Invalid client ephemeral public key.");
    }

    const provider = input.cryptoProvider ?? null;
    if (provider !== null) {
      const ephemeral = await provider.generateP256KeyPair();
      const serverNonce = Base64Url.encode(provider.randomBytes(16));
      const serverEphemeralPubRaw = Base64Url.encode(ephemeral.publicKeyRaw);
      const transcript = buildHandshakeTranscript({
        suite: EDGE_E2EE_SUITE_V1,
        environmentId: input.environmentId,
        clientEphemeralPubRaw: input.init.clientEphemeralPubRaw,
        serverEphemeralPubRaw,
        clientNonce: input.init.clientNonce,
        serverNonce,
      });
      const signingKey = await importEd25519PrivateKey(input.environmentPrivateKeyPem);
      const sigBuf = await globalThis.crypto.subtle.sign(
        { name: "Ed25519" },
        signingKey,
        toBufferSource(transcript),
      );
      const ack: EdgeE2eeAckMessage = {
        suite: EDGE_E2EE_SUITE_V1,
        environmentId: input.environmentId,
        serverEphemeralPubRaw,
        serverNonce,
        hostSignature: Base64Url.encode(new Uint8Array(sigBuf)),
      };
      const sharedBits = await provider.p256Ecdh(ephemeral.privateKeyRaw, clientPubRaw.success);
      const salt = await provider.sha256(transcript);
      const c2sKey = await provider.hkdfSha256(sharedBits, salt, C2S_INFO, 32);
      const s2cKey = await provider.hkdfSha256(sharedBits, salt, S2C_INFO, 32);
      return {
        ack,
        session: new EdgeE2eeSession({
          environmentId: input.environmentId,
          role: "server",
          cipher: { kind: "provider", provider, sendKey: s2cKey, recvKey: c2sKey },
        }),
      };
    }

    const ephemeral = await globalThis.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const serverPubRaw = new Uint8Array(
      await globalThis.crypto.subtle.exportKey("raw", ephemeral.publicKey),
    );
    const serverNonce = Base64Url.encode(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    const serverEphemeralPubRaw = Base64Url.encode(serverPubRaw);

    const transcript = buildHandshakeTranscript({
      suite: EDGE_E2EE_SUITE_V1,
      environmentId: input.environmentId,
      clientEphemeralPubRaw: input.init.clientEphemeralPubRaw,
      serverEphemeralPubRaw,
      clientNonce: input.init.clientNonce,
      serverNonce,
    });
    const signingKey = await importEd25519PrivateKey(input.environmentPrivateKeyPem);
    const sigBuf = await globalThis.crypto.subtle.sign(
      { name: "Ed25519" },
      signingKey,
      toBufferSource(transcript),
    );
    const ack: EdgeE2eeAckMessage = {
      suite: EDGE_E2EE_SUITE_V1,
      environmentId: input.environmentId,
      serverEphemeralPubRaw,
      serverNonce,
      hostSignature: Base64Url.encode(new Uint8Array(sigBuf)),
    };
    const keys = await deriveSessionKeys({
      localPrivateKey: ephemeral.privateKey,
      peerPublicRaw: clientPubRaw.success,
      transcript,
      role: "server",
    });
    return {
      ack,
      session: new EdgeE2eeSession({
        environmentId: input.environmentId,
        role: "server",
        cipher: { kind: "webcrypto", ...keys },
      }),
    };
  }

  async encryptFrame(
    channelId: number,
    plaintext: Uint8Array,
    additionalFlags: number = EdgeMuxFlags.NONE,
  ): Promise<EdgeMuxFrame> {
    assertValidChannelId(channelId);
    const seq = this.sendSeq++;
    const nonce = makeCounterNonce(this.sendDir, seq);
    const aad = buildFrameAad(this.aadPrefix, channelId, seq);
    const ciphertext =
      this.cipher.kind === "provider"
        ? await this.cipher.provider.aes256GcmEncrypt(this.cipher.sendKey, nonce, aad, plaintext)
        : new Uint8Array(
            await globalThis.crypto.subtle.encrypt(
              { name: "AES-GCM", iv: nonce, additionalData: aad },
              this.cipher.sendKey,
              toBufferSource(plaintext),
            ),
          );
    return {
      version: EDGE_MUX_VERSION,
      type: EdgeMuxFrameType.RPC_DATA,
      flags: additionalFlags | EdgeMuxFlags.ENCRYPTED_E2EE_V1,
      channelId,
      seq,
      payload: ciphertext,
    };
  }

  async decryptFrame(frame: EdgeMuxFrame): Promise<Uint8Array> {
    if ((frame.flags & EdgeMuxFlags.ENCRYPTED_E2EE_V1) === 0) {
      throw new Error("Expected encrypted E2EE frame.");
    }
    assertValidChannelId(frame.channelId);
    if (!Number.isSafeInteger(frame.seq) || frame.seq < 0) {
      throw new RangeError(`Invalid mux seq: ${frame.seq}`);
    }
    if (frame.seq <= this.lastRecvSeq) {
      throw new Error(
        `Replayed or out-of-order E2EE frame seq ${frame.seq} <= ${this.lastRecvSeq}.`,
      );
    }
    const nonce = makeCounterNonce(this.recvDir, frame.seq);
    const aad = buildFrameAad(this.aadPrefix, frame.channelId, frame.seq);
    const plaintext =
      this.cipher.kind === "provider"
        ? await this.cipher.provider.aes256GcmDecrypt(
            this.cipher.recvKey,
            nonce,
            aad,
            frame.payload,
          )
        : new Uint8Array(
            await globalThis.crypto.subtle.decrypt(
              { name: "AES-GCM", iv: nonce, additionalData: aad },
              this.cipher.recvKey,
              toBufferSource(frame.payload),
            ),
          );
    this.lastRecvSeq = frame.seq;
    return plaintext;
  }
}

export function encodeJsonPayload(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value));
}

export function decodeJsonPayload<T>(bytes: Uint8Array): T {
  return JSON.parse(textDecoder.decode(bytes)) as T;
}
