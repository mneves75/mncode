import { useAtomValue } from "@effect/atom-react";
import {
  type BotExecutionControlMode,
  executionControlModeFromValue,
  executionControlValueFromMode,
  formatNotificationModeLabel,
  parseQuietHourRange,
} from "@t3tools/client-runtime/state/bots";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotNotificationMode } from "@t3tools/contracts/botAutomation";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { botEnvironment, runBotCommand, useBotQuery } from "../../state/bots.ts";
import { environmentProjects } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";

export function BotEditorScreen() {
  const m = useMessages();
  const theme = useTheme();
  const route = useRoute<{
    readonly key: string;
    readonly name: "BotEditor";
    readonly params: DetailRoutes["BotEditor"];
  }>();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, botId } = route.params;

  const existingQuery = useBotQuery(
    botId === undefined ? null : botEnvironment.get({ environmentId, input: { botId } }),
  );
  const existing = existingQuery.data?.bot ?? null;
  const envProjects = useAtomValue(environmentProjects.projectsAtom).filter(
    (project) => project.environmentId === environmentId,
  );

  const canCreate = useAtomValue(botEnvironment.create.permissionAtom(environmentId));
  const canUpdate = useAtomValue(botEnvironment.update.permissionAtom(environmentId));

  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [rolePrompt, setRolePrompt] = useState("");
  const [assignedProjectIds, setAssignedProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [notificationMode, setNotificationMode] = useState<BotNotificationMode>("inbox_only");
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState("22");
  const [quietEnd, setQuietEnd] = useState("7");
  const [smartRouting, setSmartRouting] = useState(false);
  const [freezePrefix, setFreezePrefix] = useState(false);
  const [useWorkerAgentsMode, setUseWorkerAgentsMode] =
    useState<BotExecutionControlMode>("inherit");
  const [trackTasksMode, setTrackTasksMode] = useState<BotExecutionControlMode>("inherit");
  const [saving, setSaving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  if (existing !== null && initializedFor !== existing.id) {
    setInitializedFor(existing.id);
    setName(existing.name);
    setHandle(existing.handle);
    setRolePrompt(existing.rolePrompt);
    setAssignedProjectIds(existing.assignedProjectIds);
    setNotificationMode(existing.notificationMode ?? "inbox_only");
    setQuietEnabled(existing.quietHours?.enabled ?? false);
    setQuietStart(String(existing.quietHours?.startHour ?? 22));
    setQuietEnd(String(existing.quietHours?.endHour ?? 7));
    setSmartRouting(existing.allowSmartRouting ?? false);
    setFreezePrefix(existing.freezePromptPrefix ?? false);
    setUseWorkerAgentsMode(executionControlModeFromValue(existing.useWorkerAgents));
    setTrackTasksMode(executionControlModeFromValue(existing.trackTasksAndQuestions));
  }

  const toggleProject = (projectId: ProjectId) => {
    setAssignedProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId],
    );
  };

  const handleSave = async () => {
    if (saving) return;
    if (name.trim().length === 0 || rolePrompt.trim().length === 0) {
      setErrorText(m(msg("Name and instructions are required.")));
      return;
    }
    const normalizedHandle = handle.trim().replace(/^@+/, "").toLowerCase();
    if (normalizedHandle.length > 0 && !/^[a-z0-9][a-z0-9-_]{0,31}$/.test(normalizedHandle)) {
      setErrorText(m(msg("Handle must use lowercase letters, numbers, hyphens, or underscores.")));
      return;
    }
    const quietRange = parseQuietHourRange(quietStart, quietEnd);
    if (quietRange === null) {
      setErrorText(m(msg("Quiet hours must be between 0 and 23.")));
      return;
    }
    setSaving(true);
    setErrorText(null);
    const result =
      botId === undefined
        ? await runBotCommand(botEnvironment.create, {
            environmentId,
            input: {
              name: name.trim(),
              ...(normalizedHandle.length > 0 ? { handle: normalizedHandle } : {}),
              rolePrompt: rolePrompt.trim(),
              assignedProjectIds,
              notificationMode,
              quietHours: {
                enabled: quietEnabled,
                startHour: quietRange.startHour,
                endHour: quietRange.endHour,
                timezone: "UTC",
              },
              allowSmartRouting: smartRouting,
              freezePromptPrefix: freezePrefix,
              useWorkerAgents: executionControlValueFromMode(useWorkerAgentsMode),
              trackTasksAndQuestions: executionControlValueFromMode(trackTasksMode),
            },
          })
        : await runBotCommand(botEnvironment.update, {
            environmentId,
            input: {
              botId,
              name: name.trim(),
              ...(normalizedHandle.length > 0 ? { handle: normalizedHandle } : {}),
              rolePrompt: rolePrompt.trim(),
              assignedProjectIds,
              notificationMode,
              quietHours: {
                enabled: quietEnabled,
                startHour: quietRange.startHour,
                endHour: quietRange.endHour,
                timezone: existing?.quietHours?.timezone ?? "UTC",
              },
              allowSmartRouting: smartRouting,
              freezePromptPrefix: freezePrefix,
              useWorkerAgents: executionControlValueFromMode(useWorkerAgentsMode),
              trackTasksAndQuestions: executionControlValueFromMode(trackTasksMode),
            },
          });
    setSaving(false);
    if (result._tag === "Failure") {
      setErrorText(m(msg("Could not save bot.")));
      return;
    }
    navigation.goBack();
  };

  const canSave = botId === undefined ? canCreate : canUpdate;

  return (
    <ScrollPage gap={12} lazy paddingHorizontal={16} paddingTop={12} paddingBottom={32}>
      {errorText ? (
        <Text key="error" fontSize={13} color={theme.danger}>
          {errorText}
        </Text>
      ) : null}

      <View key="name" layout={{ gap: 6 }}>
        <Text fontSize={13} fontWeight="medium" color={theme.muted}>
          {m(msg("Name"))}
        </Text>
        <View
          style={{ background: theme.groupedCard, cornerRadius: 12 }}
          layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
        >
          <TextInput
            key={`name-${initializedFor ?? "new"}`}
            defaultValue={name}
            placeholder={m(msg("Ops assistant"))}
            onTextChanged={(change) => setName(change.text)}
            layout={{ minHeight: 36 }}
          />
        </View>
      </View>

      <View key="handle" layout={{ gap: 6 }}>
        <Text fontSize={13} fontWeight="medium" color={theme.muted}>
          {m(msg("Handle"))}
        </Text>
        <View
          style={{ background: theme.groupedCard, cornerRadius: 12 }}
          layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
        >
          <TextInput
            key={`handle-${initializedFor ?? "new"}`}
            defaultValue={handle}
            placeholder="ops-assistant"
            onTextChanged={(change) => setHandle(change.text)}
            layout={{ minHeight: 36 }}
          />
        </View>
      </View>

      <View key="role" layout={{ gap: 6 }}>
        <Text fontSize={13} fontWeight="medium" color={theme.muted}>
          {m(msg("Instructions"))}
        </Text>
        <View
          style={{ background: theme.groupedCard, cornerRadius: 12 }}
          layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8 }}
        >
          <TextInput
            key={`role-${initializedFor ?? "new"}`}
            multiline
            defaultValue={rolePrompt}
            placeholder={m(msg("Describe what this bot owns and how it should behave."))}
            onTextChanged={(change) => setRolePrompt(change.text)}
            layout={{ minHeight: 110, maxHeight: 220 }}
          />
        </View>
      </View>

      {envProjects.length > 0 ? (
        <View key="projects" layout={{ gap: 6 }}>
          <Text fontSize={13} fontWeight="medium" color={theme.muted}>
            {m(msg("Assigned projects"))}
          </Text>
          <View layout={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
            {envProjects.map((project) => (
              <Button
                key={project.id}
                compact
                tone={assignedProjectIds.includes(project.id) ? "primary" : "secondary"}
                label={project.title}
                onPress={() => toggleProject(project.id)}
              />
            ))}
          </View>
        </View>
      ) : null}

      <View key="notify" layout={{ gap: 6 }}>
        <Text fontSize={13} fontWeight="medium" color={theme.muted}>
          {m(msg("Notification mode"))}
        </Text>
        <SegmentedControl
          compact
          options={[
            { value: "push" as const, label: m(formatNotificationModeLabel("push")) },
            { value: "inbox_only" as const, label: m(formatNotificationModeLabel("inbox_only")) },
            { value: "silent" as const, label: m(formatNotificationModeLabel("silent")) },
          ]}
          selected={notificationMode}
          onSelect={setNotificationMode}
        />
      </View>

      <View key="execution-controls" layout={{ gap: 8 }}>
        <View layout={{ gap: 4 }}>
          <Text fontSize={13} fontWeight="medium" color={theme.muted}>
            {m(msg("Use worker agents"))}
          </Text>
          <SegmentedControl
            compact
            options={[
              { value: "inherit" as const, label: m(msg("Default")) },
              { value: "on" as const, label: m(msg("On")) },
              { value: "off" as const, label: m(msg("Off")) },
            ]}
            selected={useWorkerAgentsMode}
            onSelect={setUseWorkerAgentsMode}
          />
        </View>
        <View layout={{ gap: 4 }}>
          <Text fontSize={13} fontWeight="medium" color={theme.muted}>
            {m(msg("Track tasks and questions"))}
          </Text>
          <SegmentedControl
            compact
            options={[
              { value: "inherit" as const, label: m(msg("Default")) },
              { value: "on" as const, label: m(msg("On")) },
              { value: "off" as const, label: m(msg("Off")) },
            ]}
            selected={trackTasksMode}
            onSelect={setTrackTasksMode}
          />
        </View>
      </View>

      <View key="toggles" layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button
          compact
          tone={quietEnabled ? "primary" : "secondary"}
          label={quietEnabled ? m(msg("Quiet hours: On")) : m(msg("Quiet hours: Off"))}
          onPress={() => setQuietEnabled((v) => !v)}
        />
        <Button
          compact
          tone={smartRouting ? "primary" : "secondary"}
          label={smartRouting ? m(msg("Smart routing: On")) : m(msg("Smart routing: Off"))}
          onPress={() => setSmartRouting((v) => !v)}
        />
        <Button
          compact
          tone={freezePrefix ? "primary" : "secondary"}
          label={freezePrefix ? m(msg("Freeze prefix: On")) : m(msg("Freeze prefix: Off"))}
          onPress={() => setFreezePrefix((v) => !v)}
        />
      </View>

      {quietEnabled ? (
        <View key="quiet-hours" layout={{ flexDirection: "row", gap: 8 }}>
          <View
            style={{ background: theme.groupedCard, cornerRadius: 12 }}
            layout={{ flex: 1, paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
          >
            <TextInput
              key={`qs-${initializedFor ?? "new"}`}
              defaultValue={quietStart}
              placeholder="22"
              onTextChanged={(change) => setQuietStart(change.text)}
              layout={{ minHeight: 36 }}
            />
          </View>
          <View
            style={{ background: theme.groupedCard, cornerRadius: 12 }}
            layout={{ flex: 1, paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
          >
            <TextInput
              key={`qe-${initializedFor ?? "new"}`}
              defaultValue={quietEnd}
              placeholder="7"
              onTextChanged={(change) => setQuietEnd(change.text)}
              layout={{ minHeight: 36 }}
            />
          </View>
        </View>
      ) : null}

      <Button
        key="save"
        fullWidth
        tone="primary"
        label={
          saving
            ? m(msg("Saving..."))
            : botId === undefined
              ? m(msg("Create bot"))
              : m(msg("Save bot"))
        }
        disabled={!canSave || saving}
        onPress={() => void handleSave()}
      />
    </ScrollPage>
  );
}
