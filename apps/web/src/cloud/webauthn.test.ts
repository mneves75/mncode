import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  base64UrlToUint8Array,
  bufferSourceToBase64Url,
  getWebAuthnCapabilities,
  isOriginCompatibleWithRpId,
  isValidBase64Url,
  serializeRegistrationCredential,
  signalAllAcceptedWebAuthnCredentials,
} from "./webauthn";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("webauthn helpers", () => {
  it("extracts capabilities via PublicKeyCredential.getClientCapabilities", async () => {
    vi.stubGlobal(
      "PublicKeyCredential",
      Object.assign(function MockPublicKeyCredential() {}, {
        getClientCapabilities: vi.fn(async () => ({
          conditionalGet: true,
          immediateGet: true,
          userVerifyingPlatformAuthenticator: true,
          signalUnknownCredential: true,
        })),
        signalUnknownCredential: vi.fn(async () => undefined),
      }),
    );
    vi.stubGlobal("navigator", { credentials: {} });

    const caps = await getWebAuthnCapabilities();
    expect(caps).toEqual({
      supported: true,
      conditionalGet: true,
      immediateGet: true,
      userVerifyingPlatformAuthenticator: true,
      signalUnknownCredential: true,
    });
  });

  it("checks WebAuthn RP ID compatibility with hostnames and IP literals", () => {
    expect(isOriginCompatibleWithRpId("relay.example.com", "example.com")).toBe(true);
    expect(isOriginCompatibleWithRpId("EXAMPLE.COM.", "example.com")).toBe(true);
    expect(isOriginCompatibleWithRpId("localhost", "example.com")).toBe(false);
    expect(isOriginCompatibleWithRpId("127.0.0.1", "127.0.0.1")).toBe(true);
    expect(isOriginCompatibleWithRpId("127.0.0.1", "example.com")).toBe(false);
    expect(isOriginCompatibleWithRpId("evil-example.com", "example.com")).toBe(false);
  });

  it("validates unpadded Base64URL identifiers per Signal API requirements", () => {
    expect(isValidBase64Url("Y3JlZC0x")).toBe(true);
    expect(isValidBase64Url("abc_DEF-09")).toBe(true);
    expect(isValidBase64Url("")).toBe(false);
    expect(isValidBase64Url("Y3JlZC0x=")).toBe(false);
    expect(isValidBase64Url("bad+char/id")).toBe(false);
    expect(isValidBase64Url("a")).toBe(false);
  });

  it("calls signalAllAcceptedCredentials only when every credential ID is valid Base64URL", async () => {
    const signalAllSpy = vi.fn(async () => undefined);
    vi.stubGlobal(
      "PublicKeyCredential",
      Object.assign(function MockPublicKeyCredential() {}, {
        getClientCapabilities: vi.fn(async () => ({ signalAllAcceptedCredentials: true })),
        signalAllAcceptedCredentials: signalAllSpy,
      }),
    );

    await signalAllAcceptedWebAuthnCredentials({
      rpId: "example.com",
      userId: "dXNyXzE",
      allAcceptedCredentialIds: ["Y3JlZC0x", "Y3JlZC0y"],
    });
    expect(signalAllSpy).toHaveBeenCalledTimes(1);
    expect(signalAllSpy).toHaveBeenCalledWith({
      rpId: "example.com",
      userId: "dXNyXzE",
      allAcceptedCredentialIds: ["Y3JlZC0x", "Y3JlZC0y"],
    });

    signalAllSpy.mockClear();
    await signalAllAcceptedWebAuthnCredentials({
      rpId: "example.com",
      userId: "dXNyXzE",
      allAcceptedCredentialIds: ["Y3JlZC0x", "bad+id="],
    });
    expect(signalAllSpy).not.toHaveBeenCalled();
  });

  it("serializes registration credential and extracts ES256 publicKeyJwk when getPublicKey is present", async () => {
    const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
    const rawId = base64UrlToUint8Array("Y3JlZC0x").buffer;

    const fakeRegCredential = {
      id: "Y3JlZC0x",
      rawId,
      type: "public-key",
      authenticatorAttachment: "platform",
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: new Uint8Array([10, 11]).buffer,
        attestationObject: new Uint8Array([12, 13]).buffer,
        getAuthenticatorData: () => new Uint8Array([20, 21]).buffer,
        getPublicKey: () => spki,
        getPublicKeyAlgorithm: () => -7,
        getTransports: () => ["internal"],
      },
    } as unknown as PublicKeyCredential;

    const serialized = await serializeRegistrationCredential(fakeRegCredential);
    const resp = serialized.response as Record<string, unknown>;
    expect(serialized.id).toBe("Y3JlZC0x");
    expect(resp.transports).toEqual(["internal"]);
    expect(resp.authenticatorData).toBe(bufferSourceToBase64Url(new Uint8Array([20, 21])));
    expect(resp.publicKey).toBe(bufferSourceToBase64Url(spki));
    expect(resp.publicKeyAlgorithm).toBe(-7);
    expect((resp.publicKeyJwk as JsonWebKey).kty).toBe("EC");
    expect((resp.publicKeyJwk as JsonWebKey).crv).toBe("P-256");
  });
});
