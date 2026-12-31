import type { AuthAccessTokenResult, AuthClientMetadata } from "@t3tools/contracts/auth";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import * as EnvironmentAuth from "./EnvironmentAuth.ts";

export interface ConnectRenewalRequest {
  /** The device's last OpenConnect session token, even an expired one. */
  readonly accessToken: string;
  /** Proves the device's account sign-in is live. */
  readonly accountToken: string;
  readonly proofKeyThumbprint: string;
  readonly consumeProof: Effect.Effect<
    void,
    EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
  >;
  readonly requestMetadata: AuthClientMetadata;
}

/**
 * Lets a device OpenConnect approved in again while OpenConnect is out. Refuses everyone: the
 * relay is also the account service here, so nothing else can prove a sign-in is still live.
 */
export class ConnectRenewal extends Context.Reference<{
  readonly renew: (
    request: ConnectRenewalRequest,
  ) => Effect.Effect<
    AuthAccessTokenResult,
    | EnvironmentAuth.ServerAuthInvalidCredentialError
    | EnvironmentAuth.ServerAuthInvalidRequestError
    | EnvironmentAuth.ServerAuthConnectApprovalPendingError
    | EnvironmentAuth.ServerAuthInternalError
  >;
}>("t3/auth/ConnectRenewal", {
  defaultValue: () => ({
    renew: () => Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({})),
  }),
}) {}
