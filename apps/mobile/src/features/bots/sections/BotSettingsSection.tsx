import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotWithLiveState } from "@t3tools/contracts/bots";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ErrorBanner } from "../../../components/ui/ErrorBanner";
import { ListSection } from "../../../components/ui/ListSection";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";
import {
  cycleExecutionControlMode,
  executionControlModeFromValue,
  executionControlValueFromMode,
  type BotExecutionControlMode,
} from "@t3tools/client-runtime/state/bots";
import { botEnvironment } from "../../../state/bots";
import { BotAutonomyMobileSection } from "./BotAutomationMobileSection";
import { useProjects } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";

export function BotSettingsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotWithLiveState;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === props.environmentId,
  );
  const globalSettingsQuery = useEnvironmentQuery(
    botEnvironment.settingsGet({ environmentId: props.environmentId, input: {} }),
  );
  const serverSettings = globalSettingsQuery.data?.settings ?? null;

  const canUpdateBot = useAtomValue(botEnvironment.update.permissionAtom(props.environmentId));
  const canArchive = useAtomValue(botEnvironment.archive.permissionAtom(props.environmentId));
  const canRestore = useAtomValue(botEnvironment.restore.permissionAtom(props.environmentId));
  const canDelete = useAtomValue(botEnvironment.delete.permissionAtom(props.environmentId));
  const canUpdateSettings = useAtomValue(
    botEnvironment.settingsUpdate.permissionAtom(props.environmentId),
  );

  const updateBot = useAtomCommand(botEnvironment.update);
  const archiveBot = useAtomCommand(botEnvironment.archive);
  const restoreBot = useAtomCommand(botEnvironment.restore);
  const deleteBot = useAtomCommand(botEnvironment.delete);
  const updateSettings = useAtomCommand(botEnvironment.settingsUpdate);

  const [syncedSettingsKey, setSyncedSettingsKey] = useState<string | null>(null);
  const [maxRunsInput, setMaxRunsInput] = useState("30");
  const [silentNoUpdate, setSilentNoUpdate] = useState(true);
  const [defaultUseWorkers, setDefaultUseWorkers] = useState(true);
  const [defaultTrackTasks, setDefaultTrackTasks] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const serverSettingsKey = serverSettings
    ? `${serverSettings.maxAutonomousRunsPerHour}:${serverSettings.silentNoUpdateEnabled}:${serverSettings.defaultUseWorkerAgents}:${serverSettings.defaultTrackTasksAndQuestions}`
    : null;
  if (serverSettings && serverSettingsKey !== null && syncedSettingsKey !== serverSettingsKey) {
    setSyncedSettingsKey(serverSettingsKey);
    setMaxRunsInput(String(serverSettings.maxAutonomousRunsPerHour));
    setSilentNoUpdate(serverSettings.silentNoUpdateEnabled);
    setDefaultUseWorkers(serverSettings.defaultUseWorkerAgents);
    setDefaultTrackTasks(serverSettings.defaultTrackTasksAndQuestions);
  }

  const updateExecutionControl = async (
    field: "useWorkerAgents" | "trackTasksAndQuestions",
    mode: BotExecutionControlMode,
  ) => {
    if (!canUpdateBot || saving) return;
    setSaving(true);
    setErrorMessage(null);
    const value = executionControlValueFromMode(mode);
    const result = await updateBot({
      environmentId: props.environmentId,
      input:
        field === "useWorkerAgents"
          ? { botId: props.bot.id, useWorkerAgents: value }
          : { botId: props.bot.id, trackTasksAndQuestions: value },
    });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(
        failure instanceof Error ? failure.message : gt`Failed to update bot execution settings.`,
      );
    }
  };

  const botWorkersMode = executionControlModeFromValue(props.bot.useWorkerAgents);
  const botTrackTasksMode = executionControlModeFromValue(props.bot.trackTasksAndQuestions);
  const modeLabel = (mode: BotExecutionControlMode, fallback: boolean) =>
    mode === "on"
      ? gt`On`
      : mode === "off"
        ? gt`Off`
        : fallback
          ? gt`Default (On)`
          : gt`Default (Off)`;

  const toggleProject = async (projectId: ProjectId) => {
    if (!canUpdateBot || saving) return;
    setSaving(true);
    setErrorMessage(null);
    const assigned = props.bot.assignedProjectIds.includes(projectId);
    const nextIds = assigned
      ? props.bot.assignedProjectIds.filter((id) => id !== projectId)
      : [...props.bot.assignedProjectIds, projectId];
    const result = await updateBot({
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        assignedProjectIds: nextIds,
      },
    });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(
        failure instanceof Error ? failure.message : gt`Failed to update assigned projects.`,
      );
    }
  };

  const handleSaveGlobalSettings = async () => {
    if (!canUpdateSettings || saving) return;
    const parsed = Number.parseInt(maxRunsInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500) {
      setErrorMessage(gt`Enter a value between 1 and 500 runs per hour.`);
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: {
        maxAutonomousRunsPerHour: parsed,
        silentNoUpdateEnabled: silentNoUpdate,
        defaultUseWorkerAgents: defaultUseWorkers,
        defaultTrackTasksAndQuestions: defaultTrackTasks,
      },
    });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(
        failure instanceof Error ? failure.message : gt`Failed to update bot settings.`,
      );
    }
  };

  const handleToggleArchive = async () => {
    if (saving) return;
    const isArchived = props.bot.archivedAt !== null;
    if (isArchived ? !canRestore : !canArchive) return;
    setSaving(true);
    setErrorMessage(null);
    const result = isArchived
      ? await restoreBot({ environmentId: props.environmentId, input: { botId: props.bot.id } })
      : await archiveBot({ environmentId: props.environmentId, input: { botId: props.bot.id } });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(
        failure instanceof Error
          ? failure.message
          : isArchived
            ? gt`Failed to restore bot.`
            : gt`Failed to archive bot.`,
      );
    }
  };

  const handleDelete = () => {
    if (!canDelete || saving) return;
    Dialog.alert(
      gt`Delete ${{ name: props.bot.name }}?`,
      gt`This removes the bot, its memory files, playbooks, and routines permanently.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: async () => {
            setSaving(true);
            setErrorMessage(null);
            const result = await deleteBot({
              environmentId: props.environmentId,
              input: { botId: props.bot.id },
            });
            setSaving(false);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setErrorMessage(
                failure instanceof Error ? failure.message : gt`Failed to delete bot.`,
              );
              return;
            }
            props.onDeleted();
          },
        },
      ],
    );
  };

  return (
    <View className="gap-4">
      {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
      {globalSettingsQuery.error ? <ErrorBanner message={globalSettingsQuery.error} /> : null}

      <ListSection title={gt`Assigned projects`}>
        {environmentProjects.length === 0 ? (
          <View className="p-4">
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`No projects in this environment.`}
            </Text>
          </View>
        ) : (
          environmentProjects.map((project, index) => {
            const assigned = props.bot.assignedProjectIds.includes(project.id);
            return (
              <Pressable
                key={project.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: assigned }}
                disabled={!canUpdateBot || saving}
                onPress={() => void toggleProject(project.id)}
                className={cn(
                  "flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70",
                  index > 0 && "border-t border-border",
                )}
              >
                <View className="min-w-0 flex-1">
                  <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
                    {project.title}
                  </Text>
                  <Text textRole="caption" className="text-foreground-muted" numberOfLines={1}>
                    {project.workspaceRoot}
                  </Text>
                </View>
                <SymbolView
                  name={assigned ? "checkmark.circle.fill" : "circle"}
                  size={20}
                  tintColorClassName={assigned ? "accent-primary" : "accent-icon-subtle"}
                />
              </Pressable>
            );
          })
        )}
      </ListSection>

      <ListSection
        title={gt`Execution mode`}
        footer={gt`Tap to cycle Default, On, or Off. Security approvals and blocking prompts always stay active.`}
      >
        <Pressable
          accessibilityRole="button"
          disabled={!canUpdateBot || saving}
          onPress={() =>
            void updateExecutionControl(
              "useWorkerAgents",
              cycleExecutionControlMode(botWorkersMode),
            )
          }
          className="min-h-11 flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70"
        >
          <View className="min-w-0 flex-1">
            <Text className="text-base font-t3-medium text-foreground">
              {gt`Use worker agents`}
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              {gt`When off, blocks mncode delegation and handoffs so this bot replies directly.`}
            </Text>
          </View>
          <Text textRole="footnote" className="shrink-0 font-t3-medium text-primary">
            {modeLabel(botWorkersMode, serverSettings?.defaultUseWorkerAgents ?? true)}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!canUpdateBot || saving}
          onPress={() =>
            void updateExecutionControl(
              "trackTasksAndQuestions",
              cycleExecutionControlMode(botTrackTasksMode),
            )
          }
          className="min-h-11 flex-row items-center justify-between gap-3 border-t border-border px-4 py-3 active:opacity-70"
        >
          <View className="min-w-0 flex-1">
            <Text className="text-base font-t3-medium text-foreground">
              {gt`Track tasks and questions`}
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              {gt`When off, skips completed-run inbox tracking and asks for inline replies.`}
            </Text>
          </View>
          <Text textRole="footnote" className="shrink-0 font-t3-medium text-primary">
            {modeLabel(botTrackTasksMode, serverSettings?.defaultTrackTasksAndQuestions ?? true)}
          </Text>
        </Pressable>
      </ListSection>

      <BotAutonomyMobileSection
        key={`${props.bot.id}:${props.bot.updatedAt}`}
        environmentId={props.environmentId}
        bot={props.bot}
      />

      <ListSection
        title={gt`Environment bot limits`}
        footer={gt`Applies to autonomous bot runs across this environment.`}
      >
        <View className="gap-3 p-4">
          <View className="gap-1.5">
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              {gt`Max autonomous runs per hour (1–500)`}
            </Text>
            <TextInput
              value={maxRunsInput}
              onChangeText={setMaxRunsInput}
              editable={canUpdateSettings && !saving}
              keyboardType="number-pad"
              style={{ fontVariant: ["tabular-nums"] }}
              className="rounded-xl border border-border bg-screen px-3.5 py-2.5 text-base text-foreground"
            />
          </View>
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text className="text-base font-t3-medium text-foreground">
                {gt`Silent no-update runs`}
              </Text>
              <Text textRole="caption" className="text-foreground-muted">
                {gt`Suppress notifications when a routine finds nothing to report.`}
              </Text>
            </View>
            <ThemedSwitch
              value={silentNoUpdate}
              disabled={!canUpdateSettings || saving}
              onValueChange={setSilentNoUpdate}
            />
          </View>
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text className="text-base font-t3-medium text-foreground">
                {gt`Use worker agents by default`}
              </Text>
              <Text textRole="caption" className="text-foreground-muted">
                {gt`Inherited by bots set to Default.`}
              </Text>
            </View>
            <ThemedSwitch
              value={defaultUseWorkers}
              disabled={!canUpdateSettings || saving}
              onValueChange={setDefaultUseWorkers}
            />
          </View>
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text className="text-base font-t3-medium text-foreground">
                {gt`Track tasks and questions by default`}
              </Text>
              <Text textRole="caption" className="text-foreground-muted">
                {gt`Inherited by bots set to Default.`}
              </Text>
            </View>
            <ThemedSwitch
              value={defaultTrackTasks}
              disabled={!canUpdateSettings || saving}
              onValueChange={setDefaultTrackTasks}
            />
          </View>
          <Button
            label={gt`Save limits`}
            tone="primary"
            size="compact"
            loading={saving}
            disabled={!canUpdateSettings || saving}
            onPress={() => void handleSaveGlobalSettings()}
          />
        </View>
      </ListSection>

      <ListSection title={gt`Lifecycle`}>
        <View className="gap-2.5 p-4">
          <Button
            label={props.bot.archivedAt !== null ? gt`Restore bot` : gt`Archive bot`}
            tone="secondary"
            fullWidth
            disabled={saving || (props.bot.archivedAt !== null ? !canRestore : !canArchive)}
            onPress={() => void handleToggleArchive()}
          />
          <Button
            label={gt`Delete bot`}
            tone="danger"
            fullWidth
            disabled={saving || !canDelete}
            onPress={handleDelete}
          />
        </View>
      </ListSection>
    </View>
  );
}
