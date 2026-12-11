// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Synchronous macOS signing verification CLI.
// macOS keeps privacy grants and Keychain access only while a new build satisfies the designated
// requirement of the build that was granted, and an ad hoc signature's requirement is its own
// cdhash. Every Mach-O is checked: macOS judges a helper or sidecar on its own signature.
// Usage: node scripts/verify-mac-signing-identity.ts <new.app> [<previous.app>]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MACH_O_MAGICS = new Set(["cffaedfe", "cefaedfe", "cafebabe", "feedfacf", "feedface"]);

function isMachO(path: string): boolean {
  const fd = NodeFS.openSync(path, "r");
  try {
    const magic = Buffer.alloc(4);
    return NodeFS.readSync(fd, magic, 0, 4, 0) === 4 && MACH_O_MAGICS.has(magic.toString("hex"));
  } finally {
    NodeFS.closeSync(fd);
  }
}

function listMachOFiles(root: string, dir = root, found: string[] = []): string[] {
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const path = NodePath.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) listMachOFiles(root, path, found);
    else if (entry.isFile() && isMachO(path)) found.push(NodePath.relative(root, path));
  }
  return found;
}

function codesign(args: readonly string[]): { readonly ok: boolean; readonly output: string } {
  const result = NodeChildProcess.spawnSync("codesign", args, { encoding: "utf8" });
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

function designatedRequirement(path: string): string | undefined {
  const match = /^(?:# )?designated => (.+)$/mu.exec(codesign(["-d", "-r-", path]).output);
  return match?.[1];
}

const [bundle, previousBundle] = process.argv.slice(2).map((path) => NodePath.resolve(path));
if (!bundle) {
  console.error("Usage: verify-mac-signing-identity.ts <new.app> [<previous.app>]");
  process.exit(2);
}

const files = listMachOFiles(bundle).sort();
const failures: { readonly file: string; readonly reason: string }[] = [];
for (const file of files) {
  const requirement = designatedRequirement(NodePath.join(bundle, file));
  if (requirement === undefined) {
    failures.push({ file, reason: "not signed" });
  } else if (requirement.includes("cdhash")) {
    failures.push({ file, reason: "ad hoc: the requirement is a build-specific cdhash" });
  }
  if (!previousBundle) continue;
  const previousPath = NodePath.join(previousBundle, file);
  if (!NodeFS.existsSync(previousPath)) continue;
  const previousRequirement = designatedRequirement(previousPath);
  if (
    previousRequirement === undefined ||
    !codesign(["--verify", `-R=${previousRequirement}`, NodePath.join(bundle, file)]).ok
  ) {
    failures.push({ file, reason: "does not satisfy the previous build's requirement" });
  }
}

const sealed = codesign(["--verify", "--deep", "--strict", bundle]);
if (!sealed.ok) failures.push({ file: ".", reason: sealed.output.trim() });

console.log(
  JSON.stringify(
    {
      bundle,
      previousBundle: previousBundle ?? null,
      requirement: designatedRequirement(bundle) ?? null,
      machOFiles: files.length,
      failures,
    },
    null,
    2,
  ),
);
process.exit(failures.length === 0 ? 0 : 1);
