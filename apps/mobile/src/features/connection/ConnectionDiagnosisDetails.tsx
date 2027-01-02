import { T, useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionDiagnosis,
  connectionDiagnosisText,
  connectionRoutes,
  hasRelayRoute,
  presentConnectionDiagnosis,
  summarizeLastKnownHost,
  type EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import Constants from "expo-constants";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { environmentCatalog } from "../../connection/catalog";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { environmentThreadShells } from "../../state/threads";

const HOP_MARK = { ok: "✓", failed: "✕", unchecked: "–" } as const;
const NO_THREADS_ATOM = Atom.make<ReadonlyArray<never>>([]).pipe(
  Atom.withLabel("mobile-connection-diagnosis:no-threads"),
);

/** Same model as the web Settings row; null while connected, off, or not failed. */
export function useConnectionDiagnosis(
  environmentId: EnvironmentId,
  presentation: EnvironmentPresentation | null,
) {
  const messages = useMessages();
  const state = AsyncResult.getOrElse(
    useAtomValue(environmentCatalog.stateAtom(environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );
  const phase = presentation?.connection.phase;
  const disconnected =
    presentation !== null &&
    presentation.entry.enabled &&
    phase !== "connected" &&
    phase !== "unsupported";
  const threads = useAtomValue(
    disconnected ? environmentThreadShells.environmentThreadsAtom(environmentId) : NO_THREADS_ATOM,
  );
  if (!disconnected) return { diagnosis: null, state };
  const relayOnly =
    connectionRoutes(presentation.entry).length === 1 && hasRelayRoute(presentation.entry);
  const lastKnownHost = summarizeLastKnownHost({
    hostPressure: presentation.serverConfig?.hostPressure,
    threads,
  });
  const diagnosis = presentConnectionDiagnosis(
    {
      hostLabel: presentation.entry.target.label,
      state,
      via: relayOnly ? "relay" : "direct",
      clientVersion: Constants.expoConfig?.version,
      serverVersion: presentation.serverConfig?.environment.serverVersion,
      lastKnownHost,
    },
    messages,
  );
  return { diagnosis, state };
}

export function ConnectionDiagnosisDetails(props: {
  readonly hostLabel: string;
  readonly diagnosis: ConnectionDiagnosis;
}) {
  const gt = useGT();
  const { diagnosis } = props;
  const { moreInfoUrl } = diagnosis;
  return (
    <View className="gap-3">
      {diagnosis.beforeDisconnectSummary !== null ? (
        <View className="rounded-lg border border-warning-border bg-warning-background px-3 py-2">
          <Text className="text-sm text-warning-foreground">
            {diagnosis.beforeDisconnectSummary}
          </Text>
        </View>
      ) : null}
      <View className="gap-0.5">
        {diagnosis.hops.map((hop) => (
          <Text
            key={hop.hop}
            className={cn(
              "text-sm",
              hop.result === "failed" ? "text-danger-foreground" : "text-foreground-muted",
            )}
          >
            {hop.result === "failed"
              ? gt`${{ mark: HOP_MARK[hop.result] }}  ${{ hop: hop.label }} · Failed`
              : hop.result === "unchecked"
                ? gt`${{ mark: HOP_MARK[hop.result] }}  ${{ hop: hop.label }} · Not checked`
                : `${HOP_MARK[hop.result]}  ${hop.label}`}
          </Text>
        ))}
      </View>
      <View className="gap-0.5">
        <Text className="text-sm font-t3-bold text-foreground">
          <T>What to try</T>
        </Text>
        {diagnosis.steps.map((step, index) => (
          <Text key={step} className="text-sm text-foreground-muted">
            {`${index + 1}. ${step}`}
          </Text>
        ))}
      </View>
      <Text selectable className="font-mono text-xs text-foreground-muted">
        {diagnosis.facts.map(([label, value]) => `${label}: ${value}`).join("\n")}
      </Text>
      <Button
        label={gt`Copy diagnostics`}
        icon="doc.on.doc"
        onPress={() => {
          copyTextWithHaptic(connectionDiagnosisText(props.hostLabel, diagnosis), {
            target: "connection-diagnostics",
          });
        }}
      />
      {moreInfoUrl ? (
        <Button
          label={gt`More info`}
          icon="safari"
          tone="secondary"
          onPress={() => void tryOpenExternalUrl(moreInfoUrl)}
        />
      ) : null}
    </View>
  );
}
