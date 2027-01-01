# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds). Changing the label strands macOS installs older than `keepMacAppName` in `DesktopUpdates.ts`: they are renamed and do not relaunch, so wait until few remain.

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit: the label approves only the PR head it was applied to (a later push needs a new label), and is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Publishing is all or nothing:** `.github/scripts/publish-release.cjs` uploads every file to a draft, then makes it public. A re-run reuses the draft a failed attempt left. A release that is already public is never changed; to replace its files, delete the release first.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## mncode site

[mneves75.github.io/mncode](https://mneves75.github.io/mncode/) is the public page of this fork. Every mncode release updates it, once the tag is on GitHub, because the page tells people which tag to check out. Edit `index.html` (Portuguese) and `en/index.html` (English) on the `gh-pages` branch, and push there:

- Add the release to **Novidades** and **What's new**, saying what changed for the user.
- Move every mention of the newest version. Leave the version of the newest download alone until its GitHub release exists.
- When there is a new mobile app, set its version in `mobile/ios.json` or `mobile/android.json`, under the app's own id. Installed apps read that file to show **Update available**, so change it only once the new app can be installed. An id that is not listed gets no notice.
- Open both languages on the live site and check the new version there.

## mncode Mac release

- Push the release commit to `main` and wait for its CI run to pass before you tag it. Check with `gh run list -R mneves75/mncode --workflow CI`.
- Run `build-exe` before `build-cli-archive.ts`. The archive packs whatever program is in `apps/server/dist-exe`, even one from an older version, and only its smoke test compares versions.
- Pass `-R mneves75/mncode` to every `gh` command. In this checkout `gh` defaults to the upstream repository.
- Installed apps show the release body's bullets as what is new, so keep bullets to what users notice and write the rest as plain paragraphs.
- Notarize the DMG and the Mac CLI archive before publishing. Installed apps are offered whatever release is marked Latest.
- Run `scripts/smoke-desktop-app.ts` on a Mac where the desktop app is closed. They share an instance lock, so an open app can cause exit 130. On macOS the test opens the fixture thread with Enter because a locked display can stop producing frames. It uses a mock keychain and must still show the seeded message.
- Build the Linux program on the Mac, but pack it with `build-cli-archive.ts --platform linux` on Linux x64. An `ubuntu:24.04` amd64 container works. On macOS the packing stops with `spawn ldd ENOENT`.
- If the build stops after signing, keep the signed `mncode.app` from the build stage. `electron-builder --prepackaged <path>/mncode.app` makes the DMG, ZIP and `latest-mac.yml` from it, with the same settings as `createBuildConfig` in `scripts/build-desktop-artifact.ts`, without building or signing the app again. Set `DEBUG=electron-builder` to see progress, because this step is silent and can take half an hour on a busy Mac.
- Keep the release scripts and output out of `/private/tmp`. A restart clears it.

## mncode on an iPhone or iPad

`xcrun devicectl device install app` needs the device unlocked, and fails with CoreDeviceError 12040 and 10003 when it is not. `ideviceinstaller` can install the same signed `.app` on a locked device that is already paired with the Mac:

```bash
ideviceinstaller -n -u <udid> install <path>/mncode.app
ideviceinstaller -n -u <udid> list -b dev.mvneves.mncode --xml
```

Without `-n` it looks only at USB and reports that no device was found. `Mux error` is often temporary: run the command again. `Password protected` means the locked device refuses this route too: unlock it first. The same locked iPad accepted an install one day and refused two days later. Read `CFBundleVersion` in the second command's output to confirm the build. An app that is not installed prints only the column header without `--xml`, and still exits 0.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment (upstream only)

mncode has no `infra/relay`. It runs [OpenConnect](../../infra/openconnect/README.md), and these steps do not apply to it.

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](https://github.com/pingdotgg/t3code/blob/main/infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

### mncode for iOS

The Mobile EAS Production workflow runs only in `pingdotgg/t3code`. Merging this fork does not submit an iOS build. Check the signing team's App Store Connect app record for the exact production bundle ID before archiving. Registering an identifier alone does not create that record.

Use the fork's signing configuration from the [mobile setup guide](../../apps/mobile/README.md). Set `T3CODE_MOBILE_VERSION` for the iOS build and choose a new build number for the app and its extensions. Verify the version and build number on the paired device. For distribution, validate the signed archive, upload it once, wait for processing, test it in TestFlight and select the same build for App Review. Update the [site and mobile update notice](#mncode-site) only after the release is available.

### Upstream automation

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm the commit `Preflight` reports matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.
