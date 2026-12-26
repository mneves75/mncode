import {
  createHourlyCheck,
  fetchMobileAppUpdate,
  STORE_PAGE_URL,
} from "@t3tools/client-runtime/app-store";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { openUrl, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { appAtomRegistry } from "../../state/registry.ts";

/** The newer mncode app this device can run, or null. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:store-update"),
);

async function readStoreUpdate(): Promise<string | null> {
  const build = t3Platform().getAppBuild();
  return fetchMobileAppUpdate(Platform.OS === "ios" ? "ios" : "android", {
    appId: build.bundleId,
    appVersion: build.version,
    osVersion: build.systemVersion,
  });
}

export function installStoreUpdateChecks(): () => void {
  const check = createHourlyCheck(async () => {
    appAtomRegistry.set(storeUpdateAtom, await readStoreUpdate());
  });
  // The lookup is a network call, so it stays out of cold launch, also when the app turns active
  // before launch has settled.
  const checkAfterLaunch = () => void whenLaunchSettled().then(check);
  checkAfterLaunch();
  return onAppStateChange((state) => {
    if (state === "active") checkAfterLaunch();
  });
}

export function openStorePage(): void {
  openUrl(STORE_PAGE_URL);
}
