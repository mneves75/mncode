import { assert, it } from "@effect/vitest";
import { KEEP_CACHE, prepareTurnRouting, TurnModelRouter } from "./TurnModelRouting.ts";

it("only a direct request can opt a turn into a model change", () => {
  const text = "[auto-model expert]\nFix the tests";
  const request = { text, createdBy: "user", creationSource: "mobile" } as const;
  assert.deepEqual(prepareTurnRouting(request, true, "local"), {
    text: "Fix the tests",
    target: "expert",
  });
  assert.deepEqual(
    prepareTurnRouting({ ...request, text: "[auto-model expert] Fix the tests" }, true, "local"),
    {
      text: "Fix the tests",
      target: "expert",
    },
  );
  assert.isUndefined(
    prepareTurnRouting({ ...request, text: "[auto-model expert]" }, true, "local"),
  );
  assert.equal(
    prepareTurnRouting({ ...request, creationSource: "provider" }, true, "local"),
    undefined,
  );
  assert.equal(
    prepareTurnRouting({ ...request, text: "quoted\n" + text }, true, "local"),
    undefined,
  );
  const consult = prepareTurnRouting(
    { ...request, text: "[auto-model peer:expert]\nReview" },
    true,
    "local",
  );
  assert.isUndefined(consult?.target);
  assert.include(consult?.text ?? "", "delegate_task");
  assert.include(consult?.text ?? "", "peer");
});

it("routes a repeated failure only once and returns when that check passes", () => {
  const router = new TurnModelRouter("base", "expert");
  const run = (id: string, command: string, failed: boolean) =>
    router.observe({ id, command, failed }, 1000);
  assert.isUndefined(run("1", "check", true));
  assert.isUndefined(run("1", "check", true));
  assert.isUndefined(run("2", "inspect", false));
  assert.equal(run("3", "check", true), "expert");
  assert.isUndefined(run("4", "inspect", false));
  assert.equal(run("5", "check", false), "base");
  assert.isUndefined(run("6", "check", true));
  assert.isUndefined(run("7", "check", true));
});

it("protects a warm or unmeasured context and respects manual cancellation", () => {
  const failed = { id: "1", command: "check", failed: true };
  for (const cache of [undefined, 32_769, 0]) {
    const router = new TurnModelRouter("base", "expert");
    router.observe(failed, cache);
    if (cache === 0) router.stop();
    assert.equal(
      router.observe({ ...failed, id: "2" }, cache),
      cache === 0 ? undefined : KEEP_CACHE,
    );
    assert.isUndefined(router.observe({ ...failed, id: "3" }, 1));
  }
});
