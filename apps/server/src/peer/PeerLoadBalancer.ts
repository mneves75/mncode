import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf, type RepositoryIdentity } from "@t3tools/contracts/environment";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import type { ProjectListRow } from "../mcp/toolkits/project/tools.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";

type Machine = Effect.Success<ReturnType<typeof HostResources.readMachine>>;

function score(machine: Machine) {
  const levels = Object.values(machine.pressure);
  if (levels.includes("severe")) return Infinity;
  // Memory below 4 GB adds up to one full CPU load. Pressure always takes precedence.
  const cpu = (machine.cpuUsedPercent ?? 100) / 100;
  const memory = Math.max(0, 1 - machine.memoryAvailableGb / 4);
  return (levels.includes("elevated") ? 3 : 0) + cpu + memory;
}

export const make = Effect.fn("PeerLoadBalancer.make")(function* (
  localIdentity: (id: ProjectId) => Effect.Effect<RepositoryIdentity | null>,
  listProjects: (
    scope: McpThreadInvocationScope,
    id: EnvironmentId,
  ) => Effect.Effect<ReadonlyArray<ProjectListRow>, OrchestratorMcpFailure>,
) {
  const resources = yield* HostResources.HostResources;
  const links = yield* PeerLinks.PeerLinks;
  const forwarding = yield* PeerForwarding.PeerForwarding;

  return Effect.fn("PeerLoadBalancer.choose")(
    function* (
      scope: McpThreadInvocationScope,
      projectId: ProjectId,
      mode: RuntimeMode,
      explicit: boolean,
    ) {
      const local = yield* HostResources.readMachine(resources);
      const { cpu, memory, io } = local.pressure;
      if (!explicit && cpu === "none" && memory === "none" && io === "none") return undefined;
      const identity = yield* localIdentity(projectId);
      if (identity === null || links.disabled !== undefined) return undefined;
      const group = repositoryGroupingKeyOf(identity);
      const probe = Effect.fn("PeerLoadBalancer.probe")(function* (environmentId: EnvironmentId) {
        if (environmentId === scope.environmentId) return undefined;
        const link = Option.getOrUndefined(yield* links.get(environmentId));
        if (
          link === undefined ||
          link.access === "read-only" ||
          runtimeModeRank(link.access) < runtimeModeRank(mode)
        )
          return undefined;
        const projects = yield* listProjects(scope, environmentId);
        // Manual targeting can fall back to a shared upstream. Automatic routing must match the fork.
        const matches = projects.filter(
          (row) =>
            row.archivedAt == null &&
            row.deletedAt == null &&
            row.repositoryIdentity != null &&
            repositoryGroupingKeyOf(row.repositoryIdentity) === group,
        );
        if (matches.length !== 1) return undefined;
        const result = yield* forwarding.call(
          scope,
          EnvironmentToolkit.tools.mn_environment_read,
          environmentId,
          {},
        );
        const machine = result.machine;
        if (
          result.environmentId !== environmentId ||
          machine === undefined ||
          (machine.diskFreeGb !== null && machine.diskFreeGb < 10) ||
          (machine.cpuUsedPercent !== null &&
            (machine.cpuUsedPercent < 0 || machine.cpuUsedPercent > 100)) ||
          machine.memoryAvailableGb < 0 ||
          machine.memoryAvailableGb > machine.memoryTotalGb
        )
          return undefined;
        return { environmentId, projectId: matches[0]!.id, load: score(machine) };
      });
      // A successful forwarded read proves reachability. A separate links.list would wait
      // for the slowest peer before any healthy peer could even start.
      const candidates = yield* Effect.forEach(
        yield* links.names,
        ({ environmentId }) =>
          probe(environmentId).pipe(
            Effect.timeout("3 seconds"),
            Effect.orElseSucceed(() => undefined),
          ),
        { concurrency: "unbounded" },
      );
      let best: (typeof candidates)[number];
      let load = score(local);
      for (const candidate of candidates) {
        if (candidate !== undefined && candidate.load < load) {
          best = candidate;
          load = candidate.load;
        }
      }
      return best;
    },
    Effect.timeout("3500 millis"),
    Effect.orElseSucceed(() => undefined),
  );
});
