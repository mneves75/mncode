import { canTurnThreadIntoProject as canTurnThreadShellIntoProject } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as Haptics from "expo-haptics";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";

const turningThreadIntoProjectKeys = new Set<string>();

function threadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return `${thread.environmentId}:${thread.id}`;
}

export function isTurningThreadIntoProject(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
): boolean {
  return turningThreadIntoProjectKeys.has(threadKey(thread));
}

/** A No project thread that already has its own folder, on a server that can promote it. */
export function canTurnThreadIntoProject(thread: EnvironmentThreadShell): boolean {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId);
  const project = appAtomRegistry.get(
    environmentProjects.projectAtom({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
    }),
  );
  return canTurnThreadShellIntoProject({
    thread,
    project,
    capabilities: config?.environment.capabilities,
    scratchWorkspaceRoot: config?.scratchWorkspaceRoot,
  });
}

export async function turnThreadIntoProject(thread: EnvironmentThreadShell): Promise<void> {
  const m = await getMessages();
  const title = m(msg("Could not turn thread into a project"));
  if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) {
    Dialog.alert(title, m(msg("This connection cannot change threads.")));
    return;
  }
  const key = threadKey(thread);
  if (turningThreadIntoProjectKeys.has(key)) return;
  turningThreadIntoProjectKeys.add(key);
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const result = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.createFromThread,
      { environmentId: thread.environmentId, input: { threadId: thread.id } },
      { reportFailure: false },
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(title, errorDisplayMessage(error, m) ?? m(msg("Try again.")));
    }
  } finally {
    turningThreadIntoProjectKeys.delete(key);
  }
}
