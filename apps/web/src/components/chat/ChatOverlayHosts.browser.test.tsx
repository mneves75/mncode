import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { DeviceSetupDialogHost, openDeviceSetupDialog } from "./ChatOverlayHosts";

vi.mock("../device/DeviceSetup", () => new Promise(() => {}));

describe("DeviceSetupDialogHost", () => {
  it("names the dialog while the setup wizard loads", async () => {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <DeviceSetupDialogHost
          threadKey="thread-1"
          threadRef={{
            environmentId: EnvironmentId.make("environment-1"),
            threadId: ThreadId.make("thread-1"),
          }}
        />
      </AppAtomRegistryProvider>,
    );
    await act(() => openDeviceSetupDialog("thread-1"));
    await expect.element(page.getByRole("dialog", { name: "Set up devices" })).toBeVisible();
  });
});
