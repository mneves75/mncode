# OpenConnect

OpenConnect (`infra/openconnect`) is mncode's 100% Cloudflare-native, zero-SaaS relay (Cloudflare Workers + thin D1 index + per-user SQLite `UserVaultDO` + per-environment SQLite Hibernatable WebSocket `EnvironmentEdgeDO`) with built-in WebAuthn/Passkeys, optional GitHub/Google/Apple OAuth, OAuth 2.1 PKCE, RFC 8628 Device Flow, WebCrypto P-256 DPoP verification, and blind-relay E2EE (`e2ee_v1:p256-hkdf-aes256gcm`) over a single binary multiplexed uplink (`t3-rpc-v2`).

Deployment and setup live in the [Connect setup runbook](../operations/02_connect-setup.md) and [infra/openconnect/README.md](../../infra/openconnect/README.md).

## Two-Origin Wildcard Topology

OpenConnect splits control-plane and environment origins:

- `relay.<domain>` serves auth, discovery (`GET /v1/environments?includeStatus=1`), link management, and webhook ingress (`UserVaultDO` + D1 index).
- `*.<envDomain>` routes `<endpointKey>.<envDomain>` directly to `EnvironmentEdgeDO` using Cloudflare's free 1st-level Universal SSL wildcard with zero per-environment DNS mutations. Keeping each environment on its own subdomain origin preserves root-scoped `/api/guest` `SameSite=Strict` cookies, `/api/assets/<token>/<name>` URLs, `/mcp` OAuth, and client endpoint normalization (`packages/shared/src/advertisedEndpoint.ts`).

## Blind-Relay E2EE & Hibernatable Edge (`EnvironmentEdgeDO`)

- Environments maintain an outbound multiplexed binary WebSocket uplink ([`EdgeTunnelUplink.ts`](../../apps/server/src/cloud/EdgeTunnelUplink.ts)) to [`EnvironmentEdgeDO`](../../infra/openconnect/src/do/EnvironmentEdgeDO.ts) instead of spawning `cloudflared`.
- `EnvironmentEdgeDO` uses Cloudflare's Hibernatable WebSocket API (`setWebSocketAutoResponse("ping", "pong")` + `ws.serializeAttachment()`), keeping idle Durable Object duration billing at `$0` while enforcing authoritative `channelId` rewriting on client frames.
- Guest live streams use Hibernatable WebSockets rather than long-lived SSE inside a DO (holding an open HTTP response prevents DO hibernation).
- Offline webhook holding (`HookInbox`) runs inside `EnvironmentEdgeDO`'s SQLite storage and DO Alarms rather than a separate Durable Object or paid Queue.
- In `t3-rpc-v2` blind-relay mode, `/ws` payloads are encrypted end-to-end between client and environment (`packages/shared/src/edgeMux.ts`, [`e2eeSocket.ts`](../../packages/client-runtime/src/rpc/e2eeSocket.ts)) with a 6-digit SAS verification code and monotonic replay protection; the edge routes opaque frames without decrypting user prompts or code.

  bound to the request nonce and client proof key so nothing on the edge can impersonate the
  [`EnvironmentEdgeDO.ts`](../../infra/openconnect/src/do/EnvironmentEdgeDO.ts)).
  Relinking is the fallback that needs no key the environment already trusts.
  pending credentials. Approving admits a device already signed in to the owner's OpenConnect account

- **Key agreement and signatures.** The blind relay encrypts supported RPC connections using
  ephemeral P-256 ECDH, HKDF, and AES-256-GCM. The environment signs the handshake transcript
  with its Ed25519 host key. DPoP request proofs use ES256 and relay/environment JWTs use
  Ed25519. Servers can also verify relay tokens signed with ML-DSA-65
  ([`relayJwt.ts`](../../packages/shared/src/relayJwt.ts)). Updating these algorithms would require
  compatible clients and servers.
- **Connect sessions never renew on the host while the relay answers.** They last at most an hour and every new one is minted
- **During an outage (upstream ConnectRenewal).** When enabled on a Clerk/managed relay, [`ConnectRenewal`](../../apps/server/src/cloud/ConnectRenewal.ts) issues the next session to a known device for up to a day after the relay last approved it (requires unreachable relay, active tunnel, unrevoked last session + DPoP key, and a live sign-in session token from the same sign-in).
- **Pairing directly needs no OpenConnect.** A device that wants a route independent of the relay pairs directly instead: over its
- **Linked hosts also listen on private networks.** While OpenConnect is on,
- **Anti-hijack and anti-SSRF rules.** Edge uplinks expose only the server's own loopback HTTP

## Link lifetimes

- CLI authorization, desired exposure, and a running uplink have separate lifetimes: linking can
- Unlink commits authorization revocation before tearing down the edge uplink so a delayed shutdown
  never leaves a revoked environment reachable.
