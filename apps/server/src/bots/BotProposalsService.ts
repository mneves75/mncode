import type { BotId } from "@t3tools/contracts/baseSchemas";
import type {
  BotInstructionProposal,
  BotInstructionProposalStatus,
} from "@t3tools/contracts/botAutomation";
import {
  BotOperationError,
  type BotProposalsCreateInput,
  type BotProposalsResolveInput,
} from "@t3tools/contracts/bots";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { detectSecretPattern } from "../memory/AgentMemoryService.ts";
import * as BotAutomationStore from "./BotAutomationStore.ts";
import * as BotMemoryService from "./BotMemoryService.ts";
import * as BotStore from "./BotStore.ts";

const IDENTITY_PATH_RE = /^IDENTITY\.md$/;
const MEMORY_PATH_RE = /^MEMORY\.md$/;
const PLAYBOOK_PATH_RE = /^playbooks\/[a-z0-9][a-z0-9-_]{0,63}\.md$/;

export class BotProposalsService extends Context.Service<
  BotProposalsService,
  {
    readonly list: (input: {
      readonly botId: BotId;
      readonly status?: BotInstructionProposalStatus | undefined;
    }) => Effect.Effect<ReadonlyArray<BotInstructionProposal>, BotOperationError>;
    readonly create: (
      input: BotProposalsCreateInput,
    ) => Effect.Effect<BotInstructionProposal, BotOperationError>;
    readonly resolve: (
      input: BotProposalsResolveInput,
    ) => Effect.Effect<BotInstructionProposal, BotOperationError>;
  }
>()("t3/bots/BotProposalsService") {}

const mapStoreError = (cause: BotAutomationStore.BotAutomationStoreError) =>
  new BotOperationError({ code: "io_error", message: cause.message });

function validateTargetPath(
  kind: BotProposalsCreateInput["targetKind"],
  targetPath: string,
): boolean {
  if (targetPath.includes("..") || targetPath.includes("\\") || targetPath.includes("\0")) {
    return false;
  }
  if (kind === "identity") return IDENTITY_PATH_RE.test(targetPath);
  if (kind === "memory") return MEMORY_PATH_RE.test(targetPath);
  return PLAYBOOK_PATH_RE.test(targetPath);
}

const make = Effect.gen(function* () {
  const automationStore = yield* BotAutomationStore.BotAutomationStore;
  const botStore = yield* BotStore.BotStore;
  const memory = yield* BotMemoryService.BotMemoryService;
  const random = yield* SecureRandom.SecureRandom;
  const inFlightProposals = new Set<string>();

  const list: BotProposalsService["Service"]["list"] = Effect.fn("BotProposalsService.list")(
    function* (input) {
      return yield* automationStore.listProposals(input).pipe(Effect.mapError(mapStoreError));
    },
  );

  const create: BotProposalsService["Service"]["create"] = Effect.fn("BotProposalsService.create")(
    function* (input) {
      if (!validateTargetPath(input.targetKind, input.targetPath)) {
        return yield* new BotOperationError({
          code: "invalid_request",
          message: "Proposal target path does not match the selected target kind.",
        });
      }
      const secretHit = detectSecretPattern(input.proposedContent);
      if (secretHit !== null) {
        return yield* new BotOperationError({
          code: "invalid_request",
          message: `Proposal rejected because content appears to contain a secret (${secretHit}).`,
        });
      }
      const bot = yield* botStore
        .getBot(input.botId)
        .pipe(
          Effect.mapError(
            (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
          ),
        );
      if (bot === null) {
        return yield* new BotOperationError({ code: "not_found", message: "Bot not found." });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const proposal: BotInstructionProposal = {
        id: `bp_${yield* random.uuidV4()}`,
        botId: input.botId,
        targetKind: input.targetKind,
        targetPath: input.targetPath,
        title: input.title,
        rationale: input.rationale,
        proposedContent: input.proposedContent,
        baseSha256: input.baseSha256 ?? null,
        status: "pending",
        createdAt: nowIso,
        resolvedAt: null,
      };
      yield* automationStore.createProposal(proposal).pipe(Effect.mapError(mapStoreError));
      yield* botStore.notifyChanged();
      return proposal;
    },
  );

  const resolve: BotProposalsService["Service"]["resolve"] = Effect.fn(
    "BotProposalsService.resolve",
  )(function* (input) {
    if (inFlightProposals.has(input.proposalId)) {
      return yield* new BotOperationError({
        code: "conflict",
        message: "Proposal resolution is already in progress.",
      });
    }
    inFlightProposals.add(input.proposalId);
    return yield* Effect.gen(function* () {
      const proposal = yield* automationStore
        .getProposal(input.proposalId)
        .pipe(Effect.mapError(mapStoreError));
      if (proposal === null) {
        return yield* new BotOperationError({ code: "not_found", message: "Proposal not found." });
      }
      if (proposal.status !== "pending") {
        return yield* new BotOperationError({
          code: "conflict",
          message: `Proposal is already ${proposal.status}.`,
        });
      }
      if (!validateTargetPath(proposal.targetKind, proposal.targetPath)) {
        return yield* new BotOperationError({
          code: "invalid_request",
          message: "Proposal target path does not match the selected target kind.",
        });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      if (input.decision === "reject") {
        const updated = yield* automationStore
          .updateProposalStatus({ id: proposal.id, status: "rejected", resolvedAt: nowIso })
          .pipe(Effect.mapError(mapStoreError));
        if (!updated) {
          return yield* new BotOperationError({
            code: "conflict",
            message: "Proposal was already resolved.",
          });
        }
        yield* botStore.notifyChanged();
        const rejected: BotInstructionProposal = {
          ...proposal,
          status: "rejected",
          resolvedAt: nowIso,
        };
        return rejected;
      }
      const secretHit = detectSecretPattern(proposal.proposedContent);
      if (secretHit !== null) {
        return yield* new BotOperationError({
          code: "invalid_request",
          message: `Proposal rejected because content appears to contain a secret (${secretHit}).`,
        });
      }
      const bot = yield* botStore
        .getBot(proposal.botId)
        .pipe(
          Effect.mapError(
            (cause) => new BotOperationError({ code: "io_error", message: cause.message }),
          ),
        );
      if (bot === null) {
        return yield* new BotOperationError({ code: "not_found", message: "Bot not found." });
      }
      yield* memory
        .writeFile(bot, {
          relativePath: proposal.targetPath,
          content: proposal.proposedContent,
          expectedSha256: proposal.baseSha256,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new BotOperationError({
                code: cause._tag === "BotMemoryConflictError" ? "conflict" : "io_error",
                message: cause.message,
              }),
          ),
        );
      const updated = yield* automationStore
        .updateProposalStatus({ id: proposal.id, status: "applied", resolvedAt: nowIso })
        .pipe(Effect.mapError(mapStoreError));
      if (!updated) {
        return yield* new BotOperationError({
          code: "conflict",
          message: "Proposal was already resolved.",
        });
      }
      yield* botStore.notifyChanged();
      const applied: BotInstructionProposal = {
        ...proposal,
        status: "applied",
        resolvedAt: nowIso,
      };
      return applied;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          inFlightProposals.delete(input.proposalId);
        }),
      ),
    );
  });

  return BotProposalsService.of({ list, create, resolve });
});

export const layer = Layer.effect(BotProposalsService, make);
