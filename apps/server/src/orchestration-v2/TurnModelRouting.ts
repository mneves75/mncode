import type { ProviderAdapterTurnMessage } from "@t3tools/provider-core/server/ProviderAdapter";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";

const isInstanceId = Schema.is(ProviderInstanceId);

type Request = Pick<
  ProviderAdapterTurnMessage,
  | "createdBy"
  | "creationSource"
  | "text"
  | "scheduledTaskId"
  | "senderThreadId"
  | "carriedSteerMessageIds"
>;
type RoutedPrompt = { readonly text: string; readonly target?: string };

// Parse only the author's message, before inserting portable history or any other context.
export function prepareTurnRouting(
  message: Request,
  native: boolean,
  instanceId: string,
): RoutedPrompt | undefined {
  if (
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    message.carriedSteerMessageIds?.length ||
    message.createdBy !== "user" ||
    (message.creationSource !== "web" && message.creationSource !== "mobile")
  )
    return;
  const match =
    /^\[auto-model (?:(?<instance>[\w.-]{1,100}):)?(?<model>[\w./-]{1,160})\](?:[ \t]*\r?\n|[ \t]+)/u.exec(
      message.text,
    );
  const target = match?.groups?.model;
  if (!match || !target) return;
  const text = message.text.slice(match[0].length);
  if (!text.trim() || text.trimStart().startsWith("/")) return;
  const instance = match.groups?.instance ?? instanceId;
  if (!isInstanceId(instance)) return;
  if (native && instance === instanceId) return { text, target };
  // Child sessions see only the brief. The existing delegate service still validates the target and permissions.
  const destination = JSON.stringify({ providerInstanceId: instance, model: target });
  return {
    text: `${text}\n\nFor this request only, if the same check fails twice, consult one specialist. Check orchestrator_capabilities and use delegate_task once with target ${destination}. Send only a short diagnosis question and relevant errors, no secrets. Ask for advice only, no edits or further delegation. Follow the returned next action. Continue the work yourself. If unavailable, stay on the current model and tell me.`,
  };
}

export interface CheckOutcome {
  readonly id: string;
  readonly command: string;
  readonly failed: boolean;
}

// Switching can turn the whole cached prefix back into full-price input. A guardrail,
// not a price estimate: providers do not report transferable cache entries.
const MAX_CACHED_TOKENS_AT_RISK = 32_768;
export const KEEP_CACHE = Symbol("keep-cache");
export const KEEP_CACHE_NOTICE =
  "Kept the current model because cache usage is unknown or exceeds 32,768 tokens.";

export function stepModelNotice(model: string, accepted: boolean) {
  return accepted
    ? `The provider accepted ${model} for upcoming steps in this turn.`
    : `The provider could not confirm the change to ${model} for this turn.`;
}

export class TurnModelRouter {
  readonly base: string;
  readonly target: string;
  private failure?: CheckOutcome;
  private phase: "base" | "specialist" | "returning" | "done" = "base";

  constructor(base: string, target: string) {
    this.base = base;
    this.target = target;
  }

  stop() {
    this.phase = "done";
  }

  wants(model: string) {
    return this.phase === "specialist"
      ? model === this.target
      : this.phase === "returning" && model === this.base;
  }

  observe(result: CheckOutcome, cachedTokens?: number): string | typeof KEEP_CACHE | undefined {
    if (
      this.phase === "done" ||
      this.phase === "returning" ||
      this.base === this.target ||
      !result.command.trim()
    )
      return;
    const sameCheck = this.failure?.command === result.command;
    if (this.phase === "specialist") {
      if (!sameCheck || result.failed) return;
      this.phase = "returning";
      return this.base;
    }
    if (!result.failed) {
      if (sameCheck) delete this.failure;
      return;
    }
    if (sameCheck && result.id !== this.failure?.id) {
      if (
        cachedTokens === undefined ||
        !Number.isSafeInteger(cachedTokens) ||
        cachedTokens < 0 ||
        cachedTokens > MAX_CACHED_TOKENS_AT_RISK
      ) {
        this.stop();
        return KEEP_CACHE;
      }
      this.phase = "specialist";
      return this.target;
    }
    this.failure = result;
    return;
  }
}
