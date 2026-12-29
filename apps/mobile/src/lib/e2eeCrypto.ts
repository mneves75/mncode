import { registerEdgeE2eeCryptoProvider } from "@t3tools/shared/edgeMux";
import { requireOptionalNativeModule } from "expo";
import * as Base64 from "effect/encoding/Base64";

interface NativeT3E2eeCryptoModule {
  randomBytes(length: number): string;
  sha256(dataB64: string): string;
  generateP256KeyPair(): { privateKey: string; publicKey: string };
  p256Ecdh(privateKeyB64: string, peerPublicB64: string): string;
  hkdfSha256(ikmB64: string, saltB64: string, infoB64: string, length: number): string;
  aes256GcmEncrypt(keyB64: string, nonceB64: string, aadB64: string, plaintextB64: string): string;
  aes256GcmDecrypt(keyB64: string, nonceB64: string, aadB64: string, ciphertextB64: string): string;
  verifyEd25519Spki(spkiB64: string, sigB64: string, messageB64: string): boolean;
  deflateRaw(dataB64: string): string;
  inflateRaw(dataB64: string, maxOutputBytes: number): string;
}

function decodeB64(b64: string): Uint8Array {
  const result = Base64.decode(b64);
  if (result._tag !== "Success") {
    throw new Error("Invalid base64 payload from native E2EE module.");
  }
  return result.success;
}

let installed = false;

export function installExpoE2eeCryptoProvider(): boolean {
  if (installed) return true;
  const native = requireOptionalNativeModule<NativeT3E2eeCryptoModule>("T3E2eeCrypto");
  if (!native) return false;
  installed = true;
  registerEdgeE2eeCryptoProvider({
    randomBytes: (length) => decodeB64(native.randomBytes(length)),
    sha256: async (data) => decodeB64(native.sha256(Base64.encode(data))),
    generateP256KeyPair: async () => {
      const pair = native.generateP256KeyPair();
      return {
        privateKeyRaw: decodeB64(pair.privateKey),
        publicKeyRaw: decodeB64(pair.publicKey),
      };
    },
    p256Ecdh: async (priv, peer) =>
      decodeB64(native.p256Ecdh(Base64.encode(priv), Base64.encode(peer))),
    hkdfSha256: async (ikm, salt, info, length) =>
      decodeB64(
        native.hkdfSha256(Base64.encode(ikm), Base64.encode(salt), Base64.encode(info), length),
      ),
    aes256GcmEncrypt: async (key, nonce, aad, plaintext) =>
      decodeB64(
        native.aes256GcmEncrypt(
          Base64.encode(key),
          Base64.encode(nonce),
          Base64.encode(aad),
          Base64.encode(plaintext),
        ),
      ),
    aes256GcmDecrypt: async (key, nonce, aad, ciphertext) =>
      decodeB64(
        native.aes256GcmDecrypt(
          Base64.encode(key),
          Base64.encode(nonce),
          Base64.encode(aad),
          Base64.encode(ciphertext),
        ),
      ),
    verifyEd25519Spki: async (spki, sig, message) =>
      native.verifyEd25519Spki(Base64.encode(spki), Base64.encode(sig), Base64.encode(message)),
    deflateRaw: async (data) => decodeB64(native.deflateRaw(Base64.encode(data))),
    inflateRaw: async (data, maxOutputBytes) =>
      decodeB64(native.inflateRaw(Base64.encode(data), maxOutputBytes)),
  });
  return true;
}
