import { CommandId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ThreadWorkspaceDestination } from "@t3tools/contracts/rpc";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  OrchestratorDispatchError,
  threadHasUnfinishedWork,
  UNFINISHED_WORK_RECORD_FILTER,
} from "../orchestration-v2/Orchestrator.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { isUnreachableFolder } from "../workspace/WorkspacePaths.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

export class ThreadWorkspaceError extends Schema.TaggedError<ThreadWorkspaceError>()(
  "ThreadWorkspaceError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

// Project refusals and the orchestrator's own string rejections are written for users;
// wrapped lower-level failures are not.
const isProjectInvalid = Schema.is(ProjectService.ProjectInvalidError);
const isProjectOperationError = Schema.is(ProjectService.ProjectOperationError);
const isWorkspaceRootNotExists = Schema.is(WorkspacePaths.WorkspaceRootNotExistsError);
const isDispatchError = Schema.is(OrchestratorDispatchError);
const workspaceFailure = (fallback: string) => (cause: unknown) => {
  if (
    isProjectOperationError(cause) &&
    cause.operation === "normalize-workspace" &&
    isWorkspaceRootNotExists(cause.cause)
  ) {
    return new ThreadWorkspaceError({
      reason: "This thread's folder does not exist on disk.",
    });
  }
  return new ThreadWorkspaceError({
    reason: isProjectInvalid(cause)
      ? cause.detail
      : isDispatchError(cause) && typeof cause.cause === "string"
        ? (userFacingDispatchErrorMessage(cause.cause) ?? fallback)
        : fallback,
    cause,
  });
};

export class ThreadWorkspaceService extends Context.Service<
  ThreadWorkspaceService,
  {
    readonly moveWorkspace: (input: {
      readonly threadId: ThreadId;
      readonly target: ThreadWorkspaceDestination;
      readonly expectedProjectId?: ProjectId | undefined;
      readonly expectedWorktreePath?: string | null | undefined;
      readonly preservePendingDeferredMove?: boolean | undefined;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly cwd: string },
      ThreadWorkspaceError
    >;
    readonly moveWorkspaceForAgent: (input: {
      readonly threadId: ThreadId;
      readonly target: ThreadWorkspaceDestination;
      readonly byOwnAgent?: boolean | undefined;
    }) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly cwd: string | null;
        readonly movesWhenTurnEnds: boolean;
      },
      ThreadWorkspaceError
    >;
    /**
     * Turns a No project thread's folder into a project, in place, and moves the other
     * threads in that folder with it, except side chats. Running it again finishes a partial move.
     */
    readonly promote: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<{ readonly projectId: ProjectId }, ThreadWorkspaceError>;
    readonly promoteForAgent: (input: {
      readonly threadId: ThreadId;
      readonly byOwnAgent?: boolean | undefined;
    }) => Effect.Effect<
      {
        readonly projectId: ProjectId | null;
        readonly promotesWhenTurnEnds: boolean;
      },
      ThreadWorkspaceError
    >;
  }
>()("t3/project/ThreadWorkspaceService") {}

const DEFERRED_WORKSPACE_WAIT = Duration.minutes(10);

const make = Effect.gen(function* () {
  const layerScope = yield* Effect.scope;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;

  const fail = (reason: string) => (cause: unknown) => new ThreadWorkspaceError({ reason, cause });
  const moves = yield* KeyedLock.make<ThreadId>();
  let nextDeferredToken = 0;
  const deferredTokens = new Map<ThreadId, number>();
  const issueDeferredToken = (threadId: ThreadId) => {
    const token = ++nextDeferredToken;
    deferredTokens.set(threadId, token);
    return token;
  };
  const invalidateDeferredToken = (threadId: ThreadId) => {
    ++nextDeferredToken;
    deferredTokens.delete(threadId);
  };
  const clearDeferredToken = (threadId: ThreadId, token: number) => {
    if (deferredTokens.get(threadId) === token) {
      deferredTokens.delete(threadId);
    }
  };
  const isCurrentDeferredToken = (threadId: ThreadId, token: number) =>
    deferredTokens.get(threadId) === token;

  const validatePromote = Effect.fn("ThreadWorkspaceService.validatePromote")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* threads.getThreadShell(threadId).pipe(
      Effect.mapError(fail("Could not read the thread.")),
      Effect.filterOrFail(
        (shell) => shell !== null,
        () => new ThreadWorkspaceError({ reason: "Thread not found." }),
      ),
    );
    if (thread.lineage.sideChat) {
      return yield* new ThreadWorkspaceError({ reason: "Side chats cannot change projects." });
    }
    const project = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.mapError(fail("Could not read the thread's project.")));
    const folder = thread.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot;
    const scratchRoot = Option.getOrUndefined(yield* managedFolders.scratchRoot);
    const isScratch = yield* managedFolders.isScratchProject(thread.projectId);
    // A thread already rooted at its folder is a partial earlier promotion; finish it.
    const alreadyPromoted =
      Option.isSome(project) &&
      folder !== undefined &&
      normalizeProjectPathForComparison(project.value.workspaceRoot) ===
        normalizeProjectPathForComparison(folder) &&
      !isScratch;
    if (folder === undefined || scratchRoot === undefined || !(isScratch || alreadyPromoted)) {
      return yield* new ThreadWorkspaceError({
        reason: "Only a No project thread with its own folder can become a project.",
      });
    }
    const trimmedFolder = folder.replace(/[/\\]+$/, "");
    const leaf = path.basename(trimmedFolder);
    if (
      leaf === "" ||
      leaf === "." ||
      leaf === ".." ||
      normalizeProjectPathForComparison(path.resolve(folder)) !==
        normalizeProjectPathForComparison(path.resolve(scratchRoot, leaf))
    ) {
      return yield* new ThreadWorkspaceError({
        reason: "Only a No project thread with its own folder can become a project.",
      });
    }
    const folderStat = yield* fileSystem
      .lstat(trimmedFolder)
      .pipe(
        Effect.mapError((error) =>
          isUnreachableFolder(error)
            ? new ThreadWorkspaceError({ reason: "This thread's folder does not exist on disk." })
            : new ThreadWorkspaceError({ reason: "Could not inspect this thread's folder." }),
        ),
      );
    if (folderStat.type !== "Directory") {
      return yield* new ThreadWorkspaceError({
        reason: "Only a No project thread with its own folder can become a project.",
      });
    }
    const canonicalScratchRoot = yield* fileSystem.realPath(scratchRoot).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("thread-workspace.scratch-root-realpath-failed", {
          errorTag: cause.reason._tag,
        }),
      ),
      Effect.mapError(
        () => new ThreadWorkspaceError({ reason: "Could not inspect this thread's folder." }),
      ),
    );
    const canonicalFolder = yield* fileSystem
      .realPath(trimmedFolder)
      .pipe(
        Effect.mapError((error) =>
          error.reason._tag === "NotFound"
            ? new ThreadWorkspaceError({ reason: "This thread's folder does not exist on disk." })
            : new ThreadWorkspaceError({ reason: "Could not inspect this thread's folder." }),
        ),
      );
    if (
      canonicalFolder === canonicalScratchRoot ||
      path.dirname(canonicalFolder) !== canonicalScratchRoot
    ) {
      return yield* new ThreadWorkspaceError({
        reason: "Only a No project thread with its own folder can become a project.",
      });
    }

    const snapshot = yield* Effect.flatten(
      threads.readShellSnapshot({ worktreePath: folder }),
    ).pipe(Effect.mapError(fail("Could not read the threads in this folder.")));
    const moveSet = new Map<ThreadId, OrchestrationV2ThreadShell>();
    if (isScratch) moveSet.set(thread.id, thread);
    const scratchByProjectId = new Map<ProjectId, boolean>([[thread.projectId, isScratch]]);
    for (const candidate of [...snapshot.threads, ...snapshot.archivedThreads]) {
      if (candidate.lineage.sideChat) continue;
      let candidateIsScratch = scratchByProjectId.get(candidate.projectId);
      if (candidateIsScratch === undefined) {
        candidateIsScratch = yield* managedFolders.isScratchProject(candidate.projectId);
        scratchByProjectId.set(candidate.projectId, candidateIsScratch);
      }
      if (candidateIsScratch) {
        moveSet.set(candidate.id, candidate);
      }
    }
    return { thread, folder, moveSet };
  });

  const executePromoteUnlocked = Effect.fn("ThreadWorkspaceService.executePromoteUnlocked")(
    function* (
      thread: OrchestrationV2ThreadShell,
      folder: string,
      moveSet: Map<ThreadId, OrchestrationV2ThreadShell>,
    ) {
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const projectId = yield* createProject(thread.title, folder);
          for (const candidate of moveSet.values()) {
            const commandId = CommandId.make(`scratch-promotion:${yield* randomId}`);
            yield* threads
              .dispatch({
                type: "thread.project.adopt-folder",
                commandId,
                threadId: candidate.id,
                projectId,
              })
              .pipe(Effect.mapError(fail(`Could not move "${candidate.title}". Try again.`)));
          }
          const [activeProjectThreads, archivedProjectThreads] = yield* Effect.all([
            threads.listProjectThreads({ projectId, includeSubagents: true }),
            threads.listProjectThreads({ projectId, includeSubagents: true, archived: true }),
          ]).pipe(Effect.mapError(fail("Could not read the project's threads.")));
          const taskThreadIds = new Set<ThreadId>(moveSet.keys());
          for (const entry of [...activeProjectThreads, ...archivedProjectThreads]) {
            taskThreadIds.add(entry.id);
          }
          yield* scheduledTasks
            .moveThreadTasks({ threadIds: [...taskThreadIds], projectId })
            .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));
          return { projectId };
        }),
      );
    },
  );

  const promoteUnlocked = Effect.fn("ThreadWorkspaceService.promoteUnlocked")(function* (
    threadId: ThreadId,
  ) {
    const { thread, folder, moveSet } = yield* validatePromote(threadId);
    for (const candidate of moveSet.values()) {
      const records = yield* threads
        .getThreadRecords(candidate.id, ["runs", "runtimeRequests"], UNFINISHED_WORK_RECORD_FILTER)
        .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
      if (threadHasUnfinishedWork(records)) {
        return yield* new ThreadWorkspaceError({
          reason: `"${candidate.title}" is still working. Finish or stop it first.`,
        });
      }
    }
    return yield* executePromoteUnlocked(thread, folder, moveSet);
  });

  const promote: ThreadWorkspaceService["Service"]["promote"] = Effect.fn(
    "ThreadWorkspaceService.promote",
  )(
    (input) => {
      invalidateDeferredToken(input.threadId);
      return promoteUnlocked(input.threadId);
    },
    (effect, input) => moves.withLock(input.threadId, effect),
  );

  const promoteAfterTurnEnds = (threadId: ThreadId, afterSequence: number) => {
    const token = issueDeferredToken(threadId);
    const tryPromote = Effect.fn("ThreadWorkspaceService.tryDeferredPromote")(function* () {
      if (!isCurrentDeferredToken(threadId, token)) return true;
      const records = yield* threads
        .getThreadRecords(threadId, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(Effect.orElseSucceed(() => null));
      if (records === null) return true;
      if (threadHasUnfinishedWork(records)) return false;
      if (!isCurrentDeferredToken(threadId, token)) return true;
      yield* promote({ threadId }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("thread-workspace.deferred-promote-failed", { threadId, cause }),
        ),
      );
      return true;
    });
    return Stream.fromEffect(tryPromote()).pipe(
      Stream.concat(
        threads
          .streamStoredEventsFrom({ threadId, afterSequence })
          .pipe(Stream.mapEffect(() => tryPromote())),
      ),
      Stream.filter((done) => done),
      Stream.runHead,
      Effect.timeoutOption(DEFERRED_WORKSPACE_WAIT),
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(Effect.sync(() => clearDeferredToken(threadId, token))),
      Effect.forkIn(layerScope),
    );
  };

  const promoteForAgent: ThreadWorkspaceService["Service"]["promoteForAgent"] = Effect.fn(
    "ThreadWorkspaceService.promoteForAgent",
  )(
    function* (input) {
      const { thread, folder, moveSet } = yield* validatePromote(input.threadId);
      invalidateDeferredToken(input.threadId);
      let selfBusy = false;
      for (const candidate of moveSet.values()) {
        const records = yield* threads
          .getThreadRecords(candidate.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
          .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
        if (threadHasUnfinishedWork(records)) {
          if (candidate.id === input.threadId && input.byOwnAgent === true) {
            selfBusy = true;
            continue;
          }
          return yield* new ThreadWorkspaceError({
            reason: `"${candidate.title}" is still working. Finish or stop it first.`,
          });
        }
      }
      if (!selfBusy) {
        const result = yield* executePromoteUnlocked(thread, folder, moveSet);
        return { projectId: result.projectId, promotesWhenTurnEnds: false };
      }
      const existing = yield* projects
        .getByWorkspaceRoot(folder)
        .pipe(Effect.mapError(fail("Could not read the destination project.")));
      const afterSequence = yield* threads
        .getThreadEventSequence(input.threadId)
        .pipe(Effect.mapError(fail("Could not watch the thread for turn completion.")));
      yield* promoteAfterTurnEnds(input.threadId, afterSequence);
      return {
        projectId: Option.isSome(existing) ? existing.value.id : null,
        promotesWhenTurnEnds: true,
      };
    },
    (effect, input) => moves.withLock(input.threadId, effect),
  );

  const randomId = random.uuidV4();

  // bootstrap returns the project that already owns the folder, so retries reuse it.
  const createProject = Effect.fn("ThreadWorkspaceService.createProject")(function* (
    title: string,
    workspaceRoot: string,
  ) {
    const id = yield* randomId;
    const normalizedRoot = path.resolve(workspaceRoot);
    const { projectId, archived } = yield* projects
      .bootstrap({
        commandId: CommandId.make(`scratch-promotion-project:${id}`),
        projectId: ProjectId.make(id),
        title,
        workspaceRoot: normalizedRoot,
      })
      .pipe(
        Effect.map(({ project }) => ({
          projectId: project.id,
          archived: project.archivedAt != null,
        })),
        // bootstrap reads before locking; racing creates return the winner in a conflict.
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            projects.getById(conflict.conflictingProjectId).pipe(
              Effect.flatMap((existing) => {
                if (
                  Option.isNone(existing) ||
                  existing.value.deletedAt !== null ||
                  normalizeProjectPathForComparison(existing.value.workspaceRoot) !==
                    normalizeProjectPathForComparison(normalizedRoot)
                ) {
                  return Effect.fail(
                    new ProjectService.ProjectInvalidError({
                      projectId: conflict.conflictingProjectId,
                      detail: "The destination project is no longer available. Try again.",
                    }),
                  );
                }
                return Effect.succeed({
                  projectId: conflict.conflictingProjectId,
                  archived: existing.value.archivedAt != null,
                });
              }),
            ),
        }),
        Effect.mapError(workspaceFailure("Could not create the project.")),
      );
    if (archived) {
      yield* projects
        .update({
          commandId: CommandId.make(`scratch-promotion-unarchive:${id}`),
          projectId,
          archived: false,
          expectedWorkspaceRoot: normalizedRoot,
        })
        .pipe(Effect.mapError(workspaceFailure("Could not restore the existing project.")));
    }
    return projectId;
  });

  const folderExists = (folder: string) =>
    fileSystem.stat(folder).pipe(
      Effect.map((stat) => stat.type === "Directory"),
      Effect.catch((error) =>
        isUnreachableFolder(error)
          ? Effect.succeed(false)
          : Effect.fail(
              new ThreadWorkspaceError({
                reason: `Could not check the thread's folder: ${folder}`,
                cause: error,
              }),
            ),
      ),
    );

  const planMove = Effect.fn("ThreadWorkspaceService.planMove")(function* ({
    threadId,
    target,
  }: {
    readonly threadId: ThreadId;
    readonly target: ThreadWorkspaceDestination;
  }) {
    const thread = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(fail("Could not read the thread.")));
    if (thread === null || thread.deletedAt !== null || thread.archivedAt !== null) {
      return yield* new ThreadWorkspaceError({ reason: "Thread is unavailable." });
    }
    if (
      thread.lineage.relationshipToParent === "subagent" ||
      thread.handoff?.state === "pending" ||
      thread.handoff?.state === "departing" ||
      thread.handoff?.state === "departed"
    ) {
      return yield* new ThreadWorkspaceError({
        reason: "This thread cannot change workspace.",
      });
    }
    if (thread.lineage.sideChat && target.type === "project") {
      return yield* new ThreadWorkspaceError({ reason: "Side chats cannot change projects." });
    }
    // A retry after a failed task update is already in No project. Reuse its folder below.
    const recoverToScratch =
      thread.lineage.sideChat &&
      target.type === "scratch" &&
      !(yield* managedFolders.isScratchProject(thread.projectId));
    if (recoverToScratch) {
      const folder =
        thread.worktreePath ??
        Option.getOrUndefined(
          yield* projects
            .getById(thread.projectId)
            .pipe(Effect.mapError(fail("Could not read the thread's project."))),
        )?.workspaceRoot;
      if (folder === undefined || (yield* folderExists(folder))) {
        return yield* new ThreadWorkspaceError({ reason: "Side chats cannot change projects." });
      }
    }
    const blocker = yield* threads
      .getThreadRecords(threadId, ["runs", "runtimeRequests"], UNFINISHED_WORK_RECORD_FILTER)
      .pipe(
        Effect.flatMap(threads.getWorkspaceMoveBlocker),
        Effect.mapError(fail("Could not read the thread's activity.")),
      );
    const projectId =
      target.type === "scratch"
        ? (yield* managedFolders.ensureScratchProject.pipe(
            Effect.mapError(fail("Could not open No project.")),
          )).projectId
        : target.type === "project"
          ? target.projectId
          : thread.projectId;
    const project = Option.getOrUndefined(
      yield* projects.getById(projectId).pipe(Effect.mapError(fail("Could not read the project."))),
    );
    if (project === undefined || project.archivedAt != null) {
      return yield* new ThreadWorkspaceError({
        reason: "The destination project is unavailable.",
      });
    }
    const isScratch = yield* managedFolders.isScratchProject(projectId);
    const directoryTarget =
      target.type === "directory" || target.type === "project-directory"
        ? {
            type: target.type,
            path: expandHomePath(target.path, yield* HostProcess.HomeDirectory),
          }
        : null;
    if (directoryTarget !== null && !path.isAbsolute(directoryTarget.path)) {
      return yield* new ThreadWorkspaceError({
        reason: "Enter an absolute path on the thread's machine.",
      });
    }
    let rooted: ReadonlyArray<OrchestrationV2ThreadShell> = [];
    if (directoryTarget?.type === "project-directory") {
      if (isScratch || thread.worktreePath !== null) {
        return yield* new ThreadWorkspaceError({
          reason: "This thread does not use the project directory.",
        });
      }
      // A capture can still read the project's tracked folders after its thread is archived.
      rooted = yield* threads.getShellSnapshot({ projectId }).pipe(
        Effect.map(({ threads: activeThreads, archivedThreads }) =>
          [...activeThreads, ...archivedThreads].filter(
            (candidate) =>
              candidate.worktreePath === null &&
              candidate.lineage.relationshipToParent !== "subagent",
          ),
        ),
        Effect.mapError(fail("Could not read the project's threads.")),
      );
      for (const candidate of rooted) {
        if (candidate.id === threadId) continue;
        const candidateBlocker = yield* (
          candidate.archivedAt === null
            ? threads
                .getThreadRecords(candidate.id, ["runs", "runtimeRequests"], {
                  turnItemTypes: [],
                })
                .pipe(Effect.flatMap(threads.getWorkspaceMoveBlocker))
            : threads
                .hasUnsettledCheckpointCapture(candidate.id)
                .pipe(Effect.map((pending) => (pending ? "checkpoint-capture" : null)))
        ).pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
        if (candidateBlocker !== null) {
          return yield* new ThreadWorkspaceError({
            reason:
              candidateBlocker === "unfinished-work"
                ? `"${candidate.title}" is still working in this project. Finish or stop it first.`
                : `"${candidate.title}" is still saving a checkpoint. Try again after it finishes.`,
          });
        }
      }
    }
    let resolvedDirectoryPath: string | null = null;
    if (directoryTarget?.type === "directory") {
      resolvedDirectoryPath = yield* fileSystem
        .realPath(directoryTarget.path)
        .pipe(
          Effect.mapError(
            fail(`The destination directory is unavailable: ${directoryTarget.path}`),
          ),
        );
    }
    let existingScratchPath: string | null = null;
    if (resolvedDirectoryPath === null && directoryTarget === null && isScratch) {
      if (thread.projectId === projectId && thread.worktreePath !== null) {
        const existingPath = thread.worktreePath;
        const exists = yield* folderExists(existingPath);
        if (exists) existingScratchPath = existingPath;
      }
    }
    return {
      thread,
      projectId,
      project,
      isScratch,
      recoverToScratch,
      directoryTarget,
      rooted,
      resolvedDirectoryPath,
      existingScratchPath,
      blocker,
    };
  });

  const executePlannedMove = Effect.fn("ThreadWorkspaceService.executePlannedMove")(function* (
    plan: Effect.Success<ReturnType<typeof planMove>>,
  ) {
    const {
      thread,
      projectId,
      project,
      isScratch,
      recoverToScratch,
      directoryTarget,
      rooted,
      resolvedDirectoryPath,
      existingScratchPath,
    } = plan;
    if (directoryTarget?.type === "project-directory") {
      const repaired = yield* projects
        .update({
          commandId: CommandId.make(`repair-project-directory:${yield* randomId}`),
          projectId,
          workspaceRoot: directoryTarget.path,
          expectedMissingWorkspaceRoot: project.workspaceRoot,
        })
        .pipe(Effect.mapError(workspaceFailure("Could not change the project folder.")));
      for (const candidate of rooted) {
        if (candidate.archivedAt !== null) continue;
        yield* threads
          .dispatch({
            type: "thread.workspace.move",
            commandId: CommandId.make(`repair-project-directory-session:${yield* randomId}`),
            threadId: candidate.id,
            projectId,
            worktreePath: null,
            expectedProjectId: projectId,
            expectedWorktreePath: null,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("thread-workspace.repair-session-detach-failed", {
                threadId: candidate.id,
                cause,
              }),
            ),
          );
      }
      return { projectId, cwd: repaired.workspaceRoot };
    }
    let worktreePath: string | null = resolvedDirectoryPath;
    if (worktreePath === null && isScratch) {
      worktreePath =
        existingScratchPath ??
        (yield* managedFolders
          .folderForThread({ threadId: thread.id, projectId, text: thread.title })
          .pipe(
            Effect.map(Option.getOrNull),
            Effect.filterOrFail(
              (folder) => folder !== null,
              () => new ThreadWorkspaceError({ reason: "Could not create a No project folder." }),
            ),
            Effect.mapError(fail("Could not create a No project folder.")),
          ));
    }
    const commandId = CommandId.make(`thread-workspace-move:${yield* randomId}`);
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* threads
          .dispatch({
            type: "thread.workspace.move",
            commandId,
            threadId: thread.id,
            projectId,
            worktreePath,
            expectedProjectId: thread.projectId,
            expectedWorktreePath: thread.worktreePath,
            ...(recoverToScratch ? { recoverToScratch: true } : {}),
          })
          .pipe(Effect.mapError(workspaceFailure("Could not change the thread's workspace.")));
        // Read after the commit, which a retry no longer repeats for the threads that followed.
        // A folder change moved the thread alone, and a child can be in another project.
        const followed =
          directoryTarget === null
            ? threads.getThreadIdsMovingWith(thread.id).pipe(
                Effect.flatMap(Effect.forEach((id) => threads.getThreadShell(id))),
                Effect.map((shells) =>
                  shells.flatMap((shell) => (shell?.projectId === projectId ? [shell.id] : [])),
                ),
              )
            : Effect.succeed([]);
        yield* followed.pipe(
          Effect.flatMap((nested) =>
            scheduledTasks.moveThreadTasks({ threadIds: [thread.id, ...nested], projectId }),
          ),
          Effect.mapError(
            fail("The thread moved, but its scheduled tasks could not be updated. Retry the move."),
          ),
        );
      }),
    );
    return { projectId, cwd: worktreePath ?? project.workspaceRoot };
  });

  const moveBlockerError = (blocker: "unfinished-work" | "checkpoint-capture") =>
    new ThreadWorkspaceError({
      reason:
        blocker === "unfinished-work"
          ? "Finish or stop the thread's current work before moving it."
          : "This thread is still saving a checkpoint. Try again after it finishes.",
    });

  const moveWorkspace: ThreadWorkspaceService["Service"]["moveWorkspace"] = Effect.fn(
    "ThreadWorkspaceService.moveWorkspace",
  )(
    function* (input) {
      if (input.preservePendingDeferredMove === true) {
        if (deferredTokens.has(input.threadId)) {
          return yield* new ThreadWorkspaceError({
            reason: "A workspace change is already pending for this thread.",
          });
        }
      } else {
        invalidateDeferredToken(input.threadId);
      }
      const plan = yield* planMove(input);
      if (
        (input.expectedProjectId !== undefined &&
          plan.thread.projectId !== input.expectedProjectId) ||
        (input.expectedWorktreePath !== undefined &&
          plan.thread.worktreePath !== input.expectedWorktreePath)
      ) {
        return yield* new ThreadWorkspaceError({
          reason: "This thread's workspace already changed.",
        });
      }
      if (plan.blocker !== null) {
        return yield* moveBlockerError(plan.blocker);
      }
      return yield* executePlannedMove(plan);
    },
    (effect, input) => moves.withLock(input.threadId, effect),
  );

  const readWorkspaceMoveBlocker = (threadId: ThreadId) =>
    threads.getThreadRecords(threadId, ["runs", "runtimeRequests"], { turnItemTypes: [] }).pipe(
      Effect.flatMap(threads.getWorkspaceMoveBlocker),
      Effect.orElseSucceed(() => null),
    );

  const moveAfterTurnEnds = (
    threadId: ThreadId,
    target: ThreadWorkspaceDestination,
    afterSequence: number,
  ) => {
    const token = issueDeferredToken(threadId);
    const tryMove = Effect.fn("ThreadWorkspaceService.tryDeferredMove")(function* () {
      if (!isCurrentDeferredToken(threadId, token)) return true;
      let blocker = yield* readWorkspaceMoveBlocker(threadId);
      while (blocker === "checkpoint-capture") {
        // Checkpoint capture settles in the outbox after events commit without emitting a later thread event.
        const settled = yield* threads.awaitUnsettledCheckpointCaptures(threadId).pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("thread-workspace.deferred-move-failed", { threadId, cause }).pipe(
              Effect.as(false),
            ),
          ),
        );
        if (!settled || !isCurrentDeferredToken(threadId, token)) return true;
        blocker = yield* readWorkspaceMoveBlocker(threadId);
      }
      if (blocker === "unfinished-work") {
        return false;
      }
      if (!isCurrentDeferredToken(threadId, token)) return true;
      yield* moveWorkspace({ threadId, target }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("thread-workspace.deferred-move-failed", { threadId, cause }),
        ),
      );
      return true;
    });
    return Stream.fromEffect(tryMove()).pipe(
      Stream.concat(
        threads
          .streamStoredEventsFrom({ threadId, afterSequence })
          .pipe(Stream.mapEffect(() => tryMove())),
      ),
      Stream.filter((done) => done),
      Stream.runHead,
      Effect.timeoutOption(DEFERRED_WORKSPACE_WAIT),
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(Effect.sync(() => clearDeferredToken(threadId, token))),
      Effect.forkIn(layerScope),
    );
  };

  const moveWorkspaceForAgent: ThreadWorkspaceService["Service"]["moveWorkspaceForAgent"] =
    Effect.fn("ThreadWorkspaceService.moveWorkspaceForAgent")(
      function* (input) {
        const plan = yield* planMove(input);
        invalidateDeferredToken(input.threadId);
        if (plan.blocker === null) {
          const moved = yield* executePlannedMove(plan);
          return { ...moved, movesWhenTurnEnds: false };
        }
        if (input.byOwnAgent !== true || plan.blocker !== "unfinished-work") {
          return yield* moveBlockerError(plan.blocker);
        }
        const afterSequence = yield* threads
          .getThreadEventSequence(input.threadId)
          .pipe(Effect.mapError(fail("Could not watch the thread for turn completion.")));
        yield* moveAfterTurnEnds(input.threadId, input.target, afterSequence);
        const plannedCwd =
          plan.directoryTarget?.type === "project-directory"
            ? plan.directoryTarget.path
            : plan.isScratch &&
                plan.resolvedDirectoryPath === null &&
                plan.existingScratchPath === null
              ? null
              : (plan.resolvedDirectoryPath ??
                plan.existingScratchPath ??
                plan.project.workspaceRoot);
        return { projectId: plan.projectId, cwd: plannedCwd, movesWhenTurnEnds: true };
      },
      (effect, input) => moves.withLock(input.threadId, effect),
    );

  return ThreadWorkspaceService.of({
    promote,
    promoteForAgent,
    moveWorkspace,
    moveWorkspaceForAgent,
  });
});

export const layer = Layer.effect(ThreadWorkspaceService, make);
