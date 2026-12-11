// oxlint-disable effecttsgo/node-builtin-import -- runs inside pre-ready Electron setup, before app services exist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { LEGACY_LINUX_DESKTOP_ENTRIES } from "@t3tools/shared/productIdentity";

import { parseUrlHandlerExecTarget } from "./DesktopLinuxUrlHandler.ts";

/** A real T3 Code install writes the same names; only entries that launch this executable go. */
export function removeOwnLegacyDesktopEntries(applicationsDir: string, execTarget: string): void {
  for (const name of LEGACY_LINUX_DESKTOP_ENTRIES) {
    const entryPath = NodePath.posix.join(applicationsDir, name);
    try {
      if (parseUrlHandlerExecTarget(NodeFS.readFileSync(entryPath, "utf8")) !== execTarget)
        continue;
      NodeFS.rmSync(entryPath, { force: true });
      NodeFS.rmSync(NodePath.posix.join(applicationsDir, "..", "icons", `${name}.png`), {
        force: true,
      });
    } catch {}
  }
}
