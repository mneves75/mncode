const assert = require("node:assert/strict");
const { test } = require("node:test");

const { decide, readWorkspace } = require("./ci-changes.cjs");

test("routes @t3tools/mobile edits to test_mobile and excludes it from test_packages", () => {
  const packages = readWorkspace();
  const result = decide(["apps/mobile/src/App.tsx"], packages, false);

  assert.equal(result.outputs.test_mobile, true);
  assert.equal(result.outputs.test, true);
  assert.equal(result.outputs.test_packages, "@t3tools/scripts");
  assert.equal(result.outputs.test_web, false);
  assert.equal(result.outputs.test_server, false);
});

test("excludes @t3tools/mobile from test_packages when a shared dependency changes", () => {
  const packages = readWorkspace();
  const result = decide(["packages/contracts/src/keybindings.ts"], packages, false);

  assert.equal(result.outputs.test_mobile, true);
  assert.equal(result.outputs.test_web, true);
  assert.equal(result.outputs.test_server, true);
  assert.equal(result.outputs.test, true);
  assert.ok(!result.outputs.test_packages.split(" ").includes("@t3tools/mobile"));
  assert.ok(!result.outputs.test_packages.split(" ").includes("@t3tools/web"));
  assert.ok(!result.outputs.test_packages.split(" ").includes("t3"));
});

test("enables test_mobile and clears test_packages on full runs", () => {
  const packages = readWorkspace();
  const result = decide(null, packages, true);

  assert.equal(result.outputs.test_mobile, true);
  assert.equal(result.outputs.test_web, true);
  assert.equal(result.outputs.test_server, true);
  assert.equal(result.outputs.test, true);
  assert.equal(result.outputs.test_packages, "");
});

test("keeps test_mobile false for server-only edits", () => {
  const packages = readWorkspace();
  const result = decide(["apps/server/src/keybindings.ts"], packages, false);

  assert.equal(result.outputs.test_server, true);
  assert.equal(result.outputs.test_mobile, false);
  assert.equal(result.outputs.test_web, false);
});

test("treats specs/tla and inert GitHub templates/workflows as inert", () => {
  const packages = readWorkspace();
  for (const file of [
    "specs/tla/Orchestration.tla",
    ".github/ISSUE_TEMPLATE/bug.yml",
    ".github/pull_request_template.md",
    ".github/workflows/deploy-relay.yml",
    ".github/workflows/windows-tests.yml",
  ]) {
    const result = decide([file], packages, false);
    assert.deepEqual(result.affected, [], file);
    assert.equal(result.outputs.typecheck, false, file);
    assert.equal(result.outputs.build, false, file);
    assert.equal(result.outputs.test, false, file);
    assert.equal(result.outputs.test_server, false, file);
  }
});

test("scopes infra/openconnect edits to t3code-openconnect without desktop/server/web/mobile", () => {
  const packages = readWorkspace();
  const result = decide(["infra/openconnect/src/worker.ts"], packages, false);

  assert.deepEqual(result.affected, ["t3code-openconnect"]);
  assert.equal(result.outputs.typecheck, true);
  assert.equal(result.outputs.typecheck_packages, "t3code-openconnect");
  assert.equal(result.outputs.test, true);
  assert.equal(result.outputs.test_packages, "t3code-openconnect");
  assert.equal(result.outputs.build, false);
  assert.equal(result.outputs.desktop_launch, false);
  assert.equal(result.outputs.test_web, false);
  assert.equal(result.outputs.test_mobile, false);
  assert.equal(result.outputs.test_server, false);
  assert.equal(result.outputs.rust, false);
  assert.equal(result.outputs.release_smoke, false);
  assert.equal(result.outputs.mobile_native, false);
});

test("scopes release/preview workflow edits to @t3tools/scripts and release_smoke", () => {
  const packages = readWorkspace();
  const result = decide([".github/workflows/release.yml"], packages, false);

  assert.deepEqual(result.affected, ["@t3tools/scripts"]);
  assert.equal(result.outputs.test, true);
  assert.equal(result.outputs.test_packages, "@t3tools/scripts");
  assert.equal(result.outputs.release_smoke, true);
  assert.equal(result.outputs.build, false);
  assert.equal(result.outputs.test_server, false);
  assert.equal(result.outputs.test_web, false);
  assert.equal(result.outputs.test_mobile, false);
  assert.equal(result.outputs.rust, false);
});

test("fails open on unknown root/unmapped files", () => {
  const packages = readWorkspace();
  const result = decide(["unknown/file.txt"], packages, false);

  assert.equal(result.outputs.typecheck, true);
  assert.equal(result.outputs.typecheck_packages, "");
  assert.equal(result.outputs.test, true);
  assert.equal(result.outputs.test_packages, "");
  assert.equal(result.outputs.build, true);
  assert.equal(result.outputs.test_server, true);
  assert.equal(result.outputs.test_web, true);
  assert.equal(result.outputs.test_mobile, true);
  assert.equal(result.outputs.rust, true);
});
