// @effect-diagnostics nodeBuiltinImport:off -- Synchronous runtime/executable detection used before Effect services exist.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

interface NodeSeaModule {
  isSea(): boolean;
  getAssetKeys(): ReadonlyArray<string>;
  getRawAsset(key: string): ArrayBuffer;
}

let cachedNodeSea: NodeSeaModule | null | undefined;

/** True when running under Bun (source, bundle, or compiled standalone executable). */
export function isBunRuntime(): boolean {
  return "bun" in process.versions;
}

/** True only when running inside a `bun build --compile` (including `--aot`) executable. */
export function isBunStandaloneExecutable(): boolean {
  return Boolean(
    (globalThis as { readonly Bun?: { readonly isStandaloneExecutable?: boolean } }).Bun
      ?.isStandaloneExecutable,
  );
}

/** Loads `node:sea` lazily on Node; returns undefined on Bun (which has no `node:sea` builtin). */
export function getNodeSea(): NodeSeaModule | undefined {
  if (isBunRuntime()) return undefined;
  if (cachedNodeSea !== undefined) return cachedNodeSea ?? undefined;
  try {
    const sea = NodeModule.createRequire(import.meta.url)("node:" + "sea") as NodeSeaModule;
    cachedNodeSea = sea;
    return sea;
  } catch {
    cachedNodeSea = null;
    return undefined;
  }
}

/** True when running as either a Bun standalone executable or a Node SEA binary. */
export function isStandaloneExecutable(): boolean {
  return isBunStandaloneExecutable() || Boolean(getNodeSea()?.isSea());
}

/**
 * Inside a Bun compiled binary, `import.meta.dirname` lives inside `/$bunfs/root`.
 * Resolve sibling disk assets (`client/`, `resource-monitor/`, `node_modules/`) next to the real executable instead.
 */
export function runtimeBaseDir(fallbackDir: string): string {
  if (!isBunStandaloneExecutable()) return fallbackDir;
  try {
    return NodePath.dirname(NodeFS.realpathSync(process.execPath));
  } catch {
    return NodePath.dirname(process.execPath);
  }
}

/** File URL anchored beside the real executable on disk for Bun compiled binaries. */
export function runtimeModuleUrl(fallbackUrl: string): string {
  if (!isBunStandaloneExecutable()) return fallbackUrl;
  try {
    return NodeURL.pathToFileURL(NodeFS.realpathSync(process.execPath)).href;
  } catch {
    return NodeURL.pathToFileURL(process.execPath).href;
  }
}

/** Creates a CommonJS `require` anchored on disk next to the executable under Bun AOT. */
export function createDiskRequire(fallbackUrl: string): NodeRequire {
  return NodeModule.createRequire(runtimeModuleUrl(fallbackUrl));
}

/** Locates an external package's `package.json` on disk (working in both Node and Bun AOT). */
export function findDiskPackageJson(packageName: string, fallbackUrl: string): string | undefined {
  const anchorUrl = runtimeModuleUrl(fallbackUrl);
  const findPackageJSON = (
    NodeModule as unknown as {
      readonly findPackageJSON?: (specifier: string, parent: string) => string | undefined;
    }
  ).findPackageJSON;
  if (typeof findPackageJSON === "function") {
    try {
      const found = findPackageJSON(packageName, anchorUrl);
      if (found) return found;
    } catch {
      // Fall back to createRequire resolution below.
    }
  }
  try {
    return NodeModule.createRequire(anchorUrl).resolve(`${packageName}/package.json`);
  } catch {
    return undefined;
  }
}
