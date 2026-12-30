import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { BotMutationOrigin } from "../bots/BotFactoryPolicy.ts";
import * as BotStore from "../bots/BotStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";

const MAX_LINEAGE_DEPTH = 16;

export const resolveBotOrigin = Effect.fn("botsMcp.resolveBotOrigin")(
  function* (threadId: ThreadId | undefined) {
    if (threadId === undefined) {
      return { origin: "human_thread" as BotMutationOrigin, threadLink: null };
    }
    const store = yield* BotStore.BotStore;
    const orchestratorOpt = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
    let inheritedLink = yield* store.getThreadLink(threadId);
    let currentThreadId: ThreadId | null = threadId;
    let currentLink = inheritedLink;
    let origin: BotMutationOrigin = "human_thread";
    const visited = new Set<ThreadId>([threadId]);
    let reachedRoot = false;

    for (let step = 0; step < MAX_LINEAGE_DEPTH && currentThreadId !== null; step += 1) {
      if (currentLink !== null) {
        if (inheritedLink === null) {
          inheritedLink = currentLink;
        }
        if (currentLink.kind === "routine") {
          origin = "routine_run";
          reachedRoot = true;
          break;
        }
        if (currentLink.kind === "handoff") {
          origin = "bot_handoff";
        }
      }

      let nextParentId: ThreadId | null = currentLink?.parentThreadId ?? null;
      if (nextParentId === null && Option.isSome(orchestratorOpt)) {
        const lookupId: ThreadId = currentThreadId;
        const shellResult = yield* orchestratorOpt.value
          .getThreadShell(lookupId)
          .pipe(Effect.result);
        // Treat orchestrator lookup failures or missing shells as indeterminate lineage (fail closed),
        // never as a confirmed root human thread.
        if (shellResult._tag === "Failure" || shellResult.success === null) {
          break;
        }
        nextParentId = shellResult.success.lineage.parentThreadId;
      }

      if (nextParentId === null) {
        reachedRoot = true;
        break;
      }
      if (visited.has(nextParentId)) {
        break;
      }
      visited.add(nextParentId);
      currentThreadId = nextParentId;
      currentLink = yield* store.getThreadLink(nextParentId);
    }

    if (!reachedRoot && origin === "human_thread") {
      origin = "bot_handoff";
    }
    return { origin, threadLink: inheritedLink };
  },
  Effect.mapError(
    (error) => new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
  ),
);
