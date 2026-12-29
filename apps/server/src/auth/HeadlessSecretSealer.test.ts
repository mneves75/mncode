import { describe, expect, it } from "@effect/vitest";

import {
  isSealedHeadlessSecret,
  sealHeadlessSecret,
  unsealHeadlessSecret,
} from "./HeadlessSecretSealer.ts";

describe("HeadlessSecretSealer", () => {
  it("seals and unseals secrets bound to the host identity and rejects wrong host or tampering", () => {
    const masterKey = crypto.getRandomValues(new Uint8Array(32));
    const plaintext = new TextEncoder().encode("super-secret-token");
    const sealed = sealHeadlessSecret({
      plaintext,
      masterKey,
      hostBinding: "machine-id:host-a",
    });

    expect(isSealedHeadlessSecret(sealed)).toBe(true);
    expect(isSealedHeadlessSecret(plaintext)).toBe(false);

    const opened = unsealHeadlessSecret({
      sealed,
      masterKey,
      hostBinding: "machine-id:host-a",
    });
    expect(new TextDecoder().decode(opened)).toBe("super-secret-token");

    expect(() =>
      unsealHeadlessSecret({ sealed, masterKey, hostBinding: "machine-id:host-b" }),
    ).toThrow();

    const tampered = new Uint8Array(sealed);
    tampered[tampered.byteLength - 1] = (tampered[tampered.byteLength - 1] ?? 0) ^ 0xff;
    expect(() =>
      unsealHeadlessSecret({ sealed: tampered, masterKey, hostBinding: "machine-id:host-a" }),
    ).toThrow();
  });
});
