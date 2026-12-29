import { useAtomValue } from "@effect/atom-react";
import { createBotEnvironmentAtoms } from "@t3tools/client-runtime/state/bots";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotTodayDigestResult } from "@t3tools/contracts/botAutomation";
import type { BotListInput, BotSummary } from "@t3tools/contracts/bots";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { workspaceConnections } from "./threadList.ts";

const EMPTY_BOT_SUMMARIES: ReadonlyArray<BotSummary> = [];
const EMPTY_BOT_LIST_ATOM = Atom.make<ReadonlyArray<BotSummary>>(EMPTY_BOT_SUMMARIES).pipe(
  Atom.withLabel("mobile-nitro:bots:summaries:empty"),
);
const NULL_QUERY_ATOM = Atom.make<AsyncResult.AsyncResult<null, never>>(
  AsyncResult.success(null),
).pipe(Atom.withLabel("mobile-nitro:bots:query:null"));

export const botEnvironment = createBotEnvironmentAtoms(connectionAtomRuntime, {
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export function useBotQuery<A, E>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
): {
  readonly data: A | null;
  readonly isPending: boolean;
} {
  const target = (atom ?? NULL_QUERY_ATOM) as Atom.Atom<AsyncResult.AsyncResult<A, E>>;
  const result = useAtomValue(target);
  return {
    data: atom === null ? null : AsyncResult.getOrElse(result, () => null),
    isPending: atom !== null && AsyncResult.isInitial(result),
  };
}

export function runBotCommand<Input, Output, Error>(
  command: Parameters<typeof runAtomCommand<Input, Output, Error>>[1],
  input: Input,
) {
  return runAtomCommand(appAtomRegistry, command, input);
}

export const botsEnabledEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>> = Atom.make(
  (get) => {
    const environments = get(workspaceConnections.environmentsAtom);
    const enabledIds: EnvironmentId[] = [];
    for (const environment of environments) {
      if (!environment.isEnabled || environment.connectionState !== "connected") continue;
      if (get(botEnvironment.botsEnabledAtom(environment.environmentId))) {
        enabledIds.push(environment.environmentId);
      }
    }
    return enabledIds;
  },
).pipe(Atom.withLabel("mobile-nitro:bots-enabled-environment-ids"));

export function useBotsEnabledEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(botsEnabledEnvironmentIdsAtom);
}

export function useEnvironmentBots(
  environmentId: EnvironmentId | null,
  input: BotListInput = { includeArchived: true },
): ReadonlyArray<BotSummary> {
  return useAtomValue(
    environmentId === null
      ? EMPTY_BOT_LIST_ATOM
      : botEnvironment.summariesAtom(environmentId, input),
  );
}

export function useEnvironmentBotsPending(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(botEnvironment.summariesPendingAtom(environmentId));
}

export const unifiedBotsByEnvironmentAtom: Atom.Atom<
  ReadonlyMap<EnvironmentId, ReadonlyArray<BotSummary>>
> = Atom.make((get) => {
  const enabledIds = get(botsEnabledEnvironmentIdsAtom);
  const map = new Map<EnvironmentId, ReadonlyArray<BotSummary>>();
  for (const environmentId of enabledIds) {
    map.set(
      environmentId,
      get(botEnvironment.summariesAtom(environmentId, { includeArchived: true })),
    );
  }
  return map;
}).pipe(Atom.withLabel("mobile-nitro:unified-bots-by-environment"));

export const unifiedDigestsByEnvironmentAtom: Atom.Atom<
  ReadonlyMap<EnvironmentId, BotTodayDigestResult>
> = Atom.make((get) => {
  const enabledIds = get(botsEnabledEnvironmentIdsAtom);
  const map = new Map<EnvironmentId, BotTodayDigestResult>();
  for (const environmentId of enabledIds) {
    const result = get(
      botEnvironment.todayGet({
        environmentId,
        input: { limit: 3, includeSnoozed: false },
      }),
    );
    if (AsyncResult.isSuccess(result)) {
      map.set(environmentId, result.value);
    }
  }
  return map;
}).pipe(Atom.withLabel("mobile-nitro:unified-digests-by-environment"));
