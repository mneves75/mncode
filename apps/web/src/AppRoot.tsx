import { RouterProvider } from "@tanstack/react-router";
import { Fragment, type ComponentType, type ReactNode } from "react";

import { ElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { QuitHoldOverlay } from "./components/QuitHoldOverlay";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

// Keep webviews outside the router but inside its atom registry so route changes preserve them.
export function AppRoot({
  router,
  ManagedAuthShell = Fragment,
}: {
  readonly router: AppRouter;
  readonly ManagedAuthShell?: ComponentType<{ readonly children: ReactNode }>;
}) {
  return (
    <I18nProvider>
      <ManagedAuthShell>
        <AppAtomRegistryProvider>
          <RouterProvider router={router} />
          <ElectronBrowserHost />
          <QuitHoldOverlay />
        </AppAtomRegistryProvider>
      </ManagedAuthShell>
    </I18nProvider>
  );
}
