import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import {
  createDiskRequire,
  findDiskPackageJson,
  getNodeSea,
  isBunRuntime,
  isBunStandaloneExecutable,
  isStandaloneExecutable,
  runtimeBaseDir,
  runtimeModuleUrl,
} from "./standaloneExecutable.ts";

describe("standaloneExecutable", () => {
  it("reports non-standalone host environment and resolves runtime paths safely", () => {
    expect(typeof isBunRuntime()).toBe("boolean");
    expect(isBunStandaloneExecutable()).toBe(false);
    if (!isBunRuntime()) {
      const sea = getNodeSea();
      expect(sea === undefined || typeof sea.isSea === "function").toBe(true);
    } else {
      expect(getNodeSea()).toBeUndefined();
    }
    expect(isStandaloneExecutable()).toBe(false);
    expect(runtimeBaseDir("/repo/apps/server/dist")).toBe("/repo/apps/server/dist");
    const sampleUrl = NodeURL.pathToFileURL(import.meta.filename).href;
    expect(runtimeModuleUrl(sampleUrl)).toBe(sampleUrl);
  });

  it("creates disk require and finds package.json on disk", () => {
    const req = createDiskRequire(import.meta.url);
    expect(typeof req.resolve).toBe("function");
    const pkgPath = findDiskPackageJson("effect", import.meta.url);
    expect(pkgPath).toBeDefined();
    expect(pkgPath!.endsWith("package.json")).toBe(true);
  });
});
