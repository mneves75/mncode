import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
/** The input counter includes cache reads and writes; reasoning is part of output. */
export function turnTokenCounts(usage: TurnTokenUsage | undefined) {
  const measured = usage?.usageStatus === "unavailable" || usage?.localCommand ? undefined : usage;
  const cachedInputTokens = Math.min(
    measured?.inputTokens ?? Infinity,
    measured?.cachedInputTokens ?? 0,
  );
  const cacheCreationTokens = Math.min(
    Math.max(0, (measured?.inputTokens ?? Infinity) - cachedInputTokens),
    measured?.cacheCreationTokens ?? 0,
  );
  const uncachedInputTokens = Math.max(
    0,
    (measured?.inputTokens ?? 0) - cachedInputTokens - cacheCreationTokens,
  );
  const outputTokens = measured?.outputTokens ?? 0;
  return {
    cachedInputTokens,
    cacheCreationTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens: Math.min(outputTokens, measured?.reasoningTokens ?? 0),
    totalTokens: uncachedInputTokens + cacheCreationTokens + cachedInputTokens + outputTokens,
    // If cache reads are unknown, only explicit writes and output can be charged with certainty.
    budgetTokens:
      (measured?.cachedInputTokens === undefined ? 0 : uncachedInputTokens) +
      cacheCreationTokens +
      outputTokens,
  };
}

/** Only previously billed run states retain the fallback for providers without a turn meter. */
export function turnBudgetTokens(
  usage: TurnTokenUsage | undefined,
  legacyEstimate: number | undefined,
  status: OrchestrationV2Run["status"],
) {
  if (usage?.localCommand) return 0;
  if (
    usage === undefined ||
    usage.usageStatus === "unavailable" ||
    (usage.inputTokens === undefined &&
      usage.outputTokens === undefined &&
      usage.cacheCreationTokens === undefined &&
      usage.cachedInputTokens === undefined)
  ) {
    return status === "completed" || status === "failed" ? Math.max(0, legacyEstimate ?? 0) : 0;
  }
  return turnTokenCounts(usage).budgetTokens;
}
