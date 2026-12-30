import { ManagedRelay } from "@t3tools/client-runtime/relay";
import {
  decodePushDismissalLedger,
  encodePushDismissalLedger,
  mergePushDismissals,
  recordPushDismissal,
} from "@t3tools/client-runtime/state/push-dismissal-ledger";
import { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { RelayPushDismissalRecord, RelayPushDismissRequest } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";

const dismissNotificationCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:push:dismiss-notification",
  execute: (input: { readonly clerkToken: string; readonly payload: RelayPushDismissRequest }) =>
    ManagedRelay.ManagedRelayClient.pipe(
      Effect.flatMap((client) => client.dismissNotification(input)),
    ),
});

const listNotificationDismissalsCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:push:list-notification-dismissals",
  execute: (input: { readonly clerkToken: string }) =>
    ManagedRelay.ManagedRelayClient.pipe(
      Effect.flatMap((client) => client.listNotificationDismissals(input)),
    ),
});

export async function syncPushDismissals(
  readClerkToken: () => Promise<string | null>,
): Promise<void> {
  const clerkToken = await readClerkToken().catch(() => null);
  if (!clerkToken) return;
  const result = await runAtomCommand(
    appAtomRegistry,
    listNotificationDismissalsCommand,
    { clerkToken },
    { reportFailure: false },
  );
  if (result._tag !== "Success") return;
  const platform = t3Platform();
  const local = decodePushDismissalLedger(platform.readPushDismissalLedgerJson());
  const merged = mergePushDismissals(local, result.value.dismissals, Date.now());
  platform.writePushDismissalLedgerJson(encodePushDismissalLedger(merged));
}

export async function dismissNotificationEverywhere(
  record: Omit<RelayPushDismissalRecord, "dismissedAt"> & { readonly dismissedAt?: string },
  readClerkToken: () => Promise<string | null>,
): Promise<void> {
  const nowMs = Date.now();
  const fullRecord: RelayPushDismissalRecord = {
    environmentId: record.environmentId,
    notificationId: record.notificationId,
    notificationEpoch: record.notificationEpoch,
    notificationSeq: record.notificationSeq,
    dismissedAt: record.dismissedAt ?? new Date(nowMs).toISOString(),
  };
  const platform = t3Platform();
  const current = decodePushDismissalLedger(platform.readPushDismissalLedgerJson());
  const next = recordPushDismissal(current, fullRecord, nowMs);
  platform.writePushDismissalLedgerJson(encodePushDismissalLedger(next));

  const clerkToken = await readClerkToken().catch(() => null);
  if (!clerkToken) return;
  await runAtomCommand(
    appAtomRegistry,
    dismissNotificationCommand,
    {
      clerkToken,
      payload: {
        environmentId: fullRecord.environmentId,
        notificationId: fullRecord.notificationId,
        notificationEpoch: fullRecord.notificationEpoch,
        notificationSeq: fullRecord.notificationSeq,
      },
    },
    { reportFailure: false },
  );
}
