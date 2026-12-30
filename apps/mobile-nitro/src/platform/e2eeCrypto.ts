import { registerEdgeE2eeCryptoProvider } from "@t3tools/shared/edgeMux";

import { t3Platform } from "./native.ts";

let installed = false;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function installNitroE2eeCryptoProvider(): void {
  if (installed) return;
  installed = true;
  const platform = t3Platform();
  registerEdgeE2eeCryptoProvider({
    randomBytes: (length) => new Uint8Array(platform.randomBytes(length)),
    sha256: async (data) => new Uint8Array(platform.digest("SHA-256", toArrayBuffer(data))),
    generateP256KeyPair: async () => {
      const packed = new Uint8Array(platform.generateDpopKey());
      return {
        privateKeyRaw: packed.slice(0, 32),
        publicKeyRaw: packed.slice(32, 97),
      };
    },
    p256Ecdh: async (privateKeyRaw, peerPublicRaw) =>
      new Uint8Array(platform.p256Ecdh(toArrayBuffer(privateKeyRaw), toArrayBuffer(peerPublicRaw))),
    hkdfSha256: async (ikm, salt, info, length) =>
      new Uint8Array(
        platform.hkdfSha256(toArrayBuffer(ikm), toArrayBuffer(salt), toArrayBuffer(info), length),
      ),
    aes256GcmEncrypt: async (key, nonce, aad, plaintext) =>
      new Uint8Array(
        platform.aes256GcmEncrypt(
          toArrayBuffer(key),
          toArrayBuffer(nonce),
          toArrayBuffer(aad),
          toArrayBuffer(plaintext),
        ),
      ),
    aes256GcmDecrypt: async (key, nonce, aad, ciphertextWithTag) =>
      new Uint8Array(
        platform.aes256GcmDecrypt(
          toArrayBuffer(key),
          toArrayBuffer(nonce),
          toArrayBuffer(aad),
          toArrayBuffer(ciphertextWithTag),
        ),
      ),
    verifyEd25519Spki: async (spkiDer, signature, message) =>
      platform.verifyEd25519Spki(
        toArrayBuffer(spkiDer),
        toArrayBuffer(signature),
        toArrayBuffer(message),
      ),
    deflateRaw: async (data) => new Uint8Array(platform.deflateRaw(toArrayBuffer(data))),
    inflateRaw: async (data, maxOutputBytes) =>
      new Uint8Array(platform.inflateRaw(toArrayBuffer(data), maxOutputBytes)),
  });
}
