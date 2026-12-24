import {
  type ProjectId,
  type ProviderThreadId,
  type RunId,
  ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

/** Text a thread's agent must always hold, such as the role of the bot the thread belongs to. */
export interface StandingContext {
  readonly text: string;
  /** Changes when the agent has to be told again. */
  readonly revision: string;
}

/** The turn does not start without it: an agent must never act outside its role unnoticed. */
export class StandingContextError extends Schema.TaggedError<StandingContextError>()(
  "StandingContextError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not load the standing context of thread ${this.threadId}.`;
  }
}

export type StandingContextSource = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}) => Effect.Effect<StandingContext | null, StandingContextError>;

/**
 * Domains built on top of orchestration register here what a thread's turns carry, because
 * orchestration cannot depend on them.
 */
export class ThreadTurnContext extends Context.Service<
  ThreadTurnContext,
  {
    readonly register: (source: StandingContextSource) => Effect.Effect<void, never, Scope.Scope>;
    readonly resolve: StandingContextSource;
  }
>()("t3/orchestration-v2/ThreadTurnContext") {}

const make = Effect.gen(function* () {
  const sources = yield* Ref.make<ReadonlyArray<StandingContextSource>>([]);

  const register: ThreadTurnContext["Service"]["register"] = Effect.fn(
    "ThreadTurnContext.register",
  )(function* (source) {
    yield* Effect.acquireRelease(
      Ref.update(sources, (current) => [...current, source]),
      () => Ref.update(sources, (current) => current.filter((entry) => entry !== source)),
    );
  });

  const resolve: ThreadTurnContext["Service"]["resolve"] = Effect.fn("ThreadTurnContext.resolve")(
    function* (input) {
      for (const source of yield* Ref.get(sources)) {
        const context = yield* source(input);
        if (context !== null) return context;
      }
      return null;
    },
  );

  return ThreadTurnContext.of({ register, resolve });
});

export const layer = Layer.effect(ThreadTurnContext, make);

const MAX_TOLD_CONTEXTS = 1_024;

interface ToldContext {
  readonly revision: string;
  readonly nativeThreadId: string | undefined;
  /** The last compaction before it was told; a later one can drop it from the agent's context. */
  readonly compactionId: TurnItemId | undefined;
  /** The run that carried it. */
  readonly runId: RunId;
}

/**
 * What each provider thread was last told. Kept in memory only: after a restart the agent is told
 * once more, which costs one repeat and needs no stored state.
 */
export const makeToldContexts = () => {
  const told = new Map<ProviderThreadId, ToldContext>();
  return {
    holds: (
      providerThreadId: ProviderThreadId,
      now: Omit<ToldContext, "runId"> & { readonly wasLost: (runId: RunId) => boolean },
    ): boolean => {
      const last = told.get(providerThreadId);
      if (
        last === undefined ||
        last.revision !== now.revision ||
        last.compactionId !== now.compactionId ||
        now.wasLost(last.runId)
      ) {
        return false;
      }
      // Some agents name their session only once its first turn runs.
      const nativeThreadId = last.nativeThreadId ?? now.nativeThreadId;
      if (nativeThreadId !== now.nativeThreadId) return false;
      // Moves it to the end, so a conversation still in use is the last to be forgotten.
      told.delete(providerThreadId);
      told.set(providerThreadId, { ...last, nativeThreadId });
      return true;
    },
    record: (providerThreadId: ProviderThreadId, context: ToldContext): void => {
      told.delete(providerThreadId);
      told.set(providerThreadId, context);
      if (told.size <= MAX_TOLD_CONTEXTS) return;
      const oldest = told.keys().next().value;
      if (oldest !== undefined) told.delete(oldest);
    },
  };
};
