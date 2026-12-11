// oxlint-disable effecttsgo/node-builtin-import -- exercises synchronous pre-ready file cleanup against a real temp folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, assert, it } from "vite-plus/test";

import { removeOwnLegacyDesktopEntries } from "./DesktopLegacyLinuxEntries.ts";
import { renderUrlHandlerDesktopEntry } from "./DesktopLinuxUrlHandler.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

function share() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mncode-legacy-entries-"));
  roots.push(root);
  const applications = NodePath.join(root, "applications");
  const icons = NodePath.join(root, "icons");
  NodeFS.mkdirSync(applications);
  NodeFS.mkdirSync(icons);
  const write = (name: string, execTarget: string) => {
    NodeFS.writeFileSync(
      NodePath.join(applications, name),
      renderUrlHandlerDesktopEntry({ displayName: "x", execTarget, scheme: "t3code" }),
    );
    NodeFS.writeFileSync(NodePath.join(icons, `${name}.png`), "png");
  };
  return { applications, icons, write };
}

it("removes the launcher mncode wrote under upstream's name, with its icon", () => {
  const { applications, icons, write } = share();
  write("com.t3tools.T3Code.desktop", "/opt/My Apps/mncode.AppImage");

  removeOwnLegacyDesktopEntries(applications, "/opt/My Apps/mncode.AppImage");

  assert.isFalse(NodeFS.existsSync(NodePath.join(applications, "com.t3tools.T3Code.desktop")));
  assert.isFalse(NodeFS.existsSync(NodePath.join(icons, "com.t3tools.T3Code.desktop.png")));
});

it("keeps a T3 Code install's own launcher", () => {
  const { applications, icons, write } = share();
  write("com.t3tools.T3Code.desktop", "/opt/T3 Code.AppImage");

  removeOwnLegacyDesktopEntries(applications, "/opt/My Apps/mncode.AppImage");

  assert.isTrue(NodeFS.existsSync(NodePath.join(applications, "com.t3tools.T3Code.desktop")));
  assert.isTrue(NodeFS.existsSync(NodePath.join(icons, "com.t3tools.T3Code.desktop.png")));
});
