import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isProtectedBotMemoryFile,
  isValidBotRoutineTime,
  isValidTelegramPairingCode,
  normalizePlaybookSlug,
  normalizeTelegramPairingCode,
  normalizeTopicFilePath,
} from "@t3tools/client-runtime/state/bots";
import type { BotId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotChannelKind } from "@t3tools/contracts/botAutomation";
import type { BotSummary } from "@t3tools/contracts/bots";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { botEnvironment, runBotCommand, useBotQuery } from "../../state/bots.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ButtonChip, ChipRow } from "../../ui/MenuChips.tsx";
import { SecureTextField } from "../../ui/SecureTextField.tsx";
import { useTheme } from "../../ui/theme.ts";

export function BotMemorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const m = useMessages();
  const theme = useTheme();
  const listQuery = useBotQuery(
    botEnvironment.memoryList({
      environmentId: props.environmentId,
      input: { botId: props.botId },
    }),
  );
  const canWrite = useAtomValue(botEnvironment.memoryWrite.permissionAtom(props.environmentId));
  const canDelete = useAtomValue(botEnvironment.memoryDelete.permissionAtom(props.environmentId));

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [newTopicName, setNewTopicName] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [loadedSha, setLoadedSha] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileQuery = useBotQuery(
    selectedPath === null
      ? null
      : botEnvironment.memoryRead({
          environmentId: props.environmentId,
          input: { botId: props.botId, relativePath: selectedPath },
        }),
  );

  const files = listQuery.data?.files ?? [];
  const activeFile = fileQuery.data?.file ?? null;

  const openFile = (path: string) => {
    setSelectedPath(path);
    const existing = files.find((f) => f.relativePath === path);
    setDraftContent(existing?.content ?? "");
    setLoadedSha(existing?.sha256 ?? null);
    setError(null);
  };

  const handleSave = async () => {
    if (!selectedPath || !canWrite || busy) return;
    setBusy(true);
    setError(null);
    const res = await runBotCommand(botEnvironment.memoryWrite, {
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        relativePath: selectedPath,
        content: draftContent,
        ...((loadedSha ?? activeFile?.sha256)
          ? { expectedSha256: loadedSha ?? activeFile?.sha256 ?? undefined }
          : {}),
      },
    });
    setBusy(false);
    if (res._tag === "Success") {
      setLoadedSha(res.value.file.sha256);
      return;
    }
    setError(m(msg("Could not save memory file (check for concurrent edits).")));
  };

  const handleDelete = async (path: string) => {
    if (!canDelete || busy || isProtectedBotMemoryFile(path)) return;
    setBusy(true);
    setError(null);
    const res = await runBotCommand(botEnvironment.memoryDelete, {
      environmentId: props.environmentId,
      input: { botId: props.botId, relativePath: path },
    });
    setBusy(false);
    if (res._tag === "Success") {
      if (selectedPath === path) setSelectedPath(null);
    } else {
      setError(m(msg("Could not delete memory file.")));
    }
  };

  const handleCreateTopic = () => {
    const path = normalizeTopicFilePath(newTopicName);
    if (!path) return;
    setNewTopicName("");
    setSelectedPath(path);
    setDraftContent("");
    setLoadedSha(null);
  };

  return (
    <>
      <GroupedSection key="memory-list" separated title={m(msg("Memory files"))}>
        {files.length === 0 ? (
          <GroupedRow title={m(msg("No memory files yet"))} />
        ) : (
          files.map((file) => (
            <GroupedRow
              key={file.relativePath}
              title={file.relativePath}
              subtitle={`${file.byteLength} B`}
              chevron
              onPress={() => openFile(file.relativePath)}
            />
          ))
        )}
      </GroupedSection>
      <View
        key="memory-new-topic"
        style={{ background: theme.groupedCard, cornerRadius: 14 }}
        layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
      >
        <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
          {m(msg("New topic file"))}
        </Text>
        <View
          style={{ background: theme.screen, cornerRadius: 10 }}
          layout={{ paddingLeft: 10, paddingRight: 10 }}
        >
          <TextInput
            defaultValue={newTopicName}
            placeholder={m(msg("Topic name (e.g. deploy-rules)"))}
            onTextChanged={(c) => setNewTopicName(c.text)}
            layout={{ minHeight: 44 }}
          />
        </View>
        <Button
          compact
          tone="secondary"
          label={m(msg("Open topic draft"))}
          disabled={!canWrite || normalizeTopicFilePath(newTopicName).length === 0}
          onPress={handleCreateTopic}
        />
      </View>
      {selectedPath !== null ? (
        <View
          key="memory-editor"
          style={{ background: theme.groupedCard, cornerRadius: 14 }}
          layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
        >
          <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
            {selectedPath}
          </Text>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
          >
            <TextInput
              defaultValue={activeFile?.content ?? draftContent}
              placeholder={m(msg("Markdown notes..."))}
              onTextChanged={(c) => setDraftContent(c.text)}
              layout={{ minHeight: 120 }}
            />
          </View>
          {error ? (
            <Text fontSize={12} color={theme.danger}>
              {error}
            </Text>
          ) : null}
          <View layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button
              compact
              tone="primary"
              label={m(msg("Save"))}
              disabled={!canWrite || busy}
              onPress={() => void handleSave()}
            />
            {!isProtectedBotMemoryFile(selectedPath) ? (
              <Button
                compact
                tone="secondary"
                label={m(msg("Delete"))}
                disabled={!canDelete || busy}
                onPress={() => void handleDelete(selectedPath)}
              />
            ) : null}
            <Button
              compact
              tone="secondary"
              label={m(msg("Close"))}
              onPress={() => setSelectedPath(null)}
            />
          </View>
        </View>
      ) : null}
    </>
  );
}

export function BotPlaybooksSection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const m = useMessages();
  const theme = useTheme();
  const listQuery = useBotQuery(
    botEnvironment.playbooksList({
      environmentId: props.environmentId,
      input: { botId: props.botId },
    }),
  );
  const canSave = useAtomValue(botEnvironment.playbooksSave.permissionAtom(props.environmentId));
  const canDelete = useAtomValue(
    botEnvironment.playbooksDelete.permissionAtom(props.environmentId),
  );
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const playbooks = listQuery.data?.playbooks ?? [];

  const handleSave = async () => {
    const cleanSlug = normalizePlaybookSlug(slug || title);
    if (!cleanSlug || !title.trim() || !content.trim() || !canSave || busy) return;
    setBusy(true);
    setError(null);
    const res = await runBotCommand(botEnvironment.playbooksSave, {
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        slug: cleanSlug,
        title: title.trim(),
        content: content.trim(),
      },
    });
    setBusy(false);
    if (res._tag === "Success") {
      setSlug("");
      setTitle("");
      setContent("");
      return;
    }
    const failure = squashAtomCommandFailure(res);
    setError(failure instanceof Error ? failure.message : m(msg("Could not save playbook.")));
  };

  return (
    <>
      <GroupedSection key="playbooks-list" separated title={m(msg("Playbooks"))}>
        {playbooks.length === 0 ? (
          <GroupedRow title={m(msg("No playbooks yet"))} />
        ) : (
          playbooks.map((pb) => (
            <View
              key={pb.id}
              layout={{
                gap: 6,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
                {pb.title}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {pb.slug}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Edit"))}
                  onPress={() => {
                    setSlug(pb.slug);
                    setTitle(pb.title);
                    setContent(pb.content);
                  }}
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Delete"))}
                  disabled={!canDelete || busy}
                  onPress={async () => {
                    setBusy(true);
                    setError(null);
                    const res = await runBotCommand(botEnvironment.playbooksDelete, {
                      environmentId: props.environmentId,
                      input: { botId: props.botId, slug: pb.slug },
                    });
                    setBusy(false);
                    if (res._tag === "Failure") {
                      const failure = squashAtomCommandFailure(res);
                      setError(
                        failure instanceof Error
                          ? failure.message
                          : m(msg("Could not delete playbook.")),
                      );
                    }
                  }}
                />
              </View>
            </View>
          ))
        )}
      </GroupedSection>
      <View
        key="playbook-editor"
        style={{ background: theme.groupedCard, cornerRadius: 14 }}
        layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
      >
        <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
          {m(msg("Save playbook"))}
        </Text>
        <View
          style={{ background: theme.screen, cornerRadius: 10 }}
          layout={{ paddingLeft: 10, paddingRight: 10 }}
        >
          <TextInput
            defaultValue={slug}
            placeholder={m(msg("Slug (e.g. deploy-check)"))}
            onTextChanged={(c) => setSlug(c.text)}
            layout={{ minHeight: 44 }}
          />
        </View>
        <View
          style={{ background: theme.screen, cornerRadius: 10 }}
          layout={{ paddingLeft: 10, paddingRight: 10 }}
        >
          <TextInput
            defaultValue={title}
            placeholder={m(msg("Title"))}
            onTextChanged={(c) => setTitle(c.text)}
            layout={{ minHeight: 44 }}
          />
        </View>
        <View
          style={{ background: theme.screen, cornerRadius: 10 }}
          layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
        >
          <TextInput
            defaultValue={content}
            placeholder={m(msg("Playbook Markdown instructions..."))}
            onTextChanged={(c) => setContent(c.text)}
            layout={{ minHeight: 88 }}
          />
        </View>
        <Button
          compact
          tone="primary"
          label={m(msg("Save playbook"))}
          disabled={!canSave || busy || !title.trim() || !content.trim()}
          onPress={() => void handleSave()}
        />
        {error ? (
          <Text fontSize={12} color={theme.danger} numberOfLines={3}>
            {error}
          </Text>
        ) : null}
      </View>
    </>
  );
}

export function BotAppsSection(props: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const catalogQuery = useBotQuery(
    botEnvironment.connectedAppsCatalog({ environmentId: props.environmentId, input: {} }),
  );
  const canConfigure = useAtomValue(
    botEnvironment.connectedAppsConfigure.permissionAtom(props.environmentId),
  );
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
  const recipeQuery = useBotQuery(
    selectedAppId === null
      ? null
      : botEnvironment.connectedAppsSetupRecipe({
          environmentId: props.environmentId,
          input: { appId: selectedAppId },
        }),
  );

  const apps = catalogQuery.data?.apps ?? [];
  const recipe = recipeQuery.data?.recipe ?? null;

  return (
    <>
      <GroupedSection key="apps-list" separated title={m(msg("Connected apps"))}>
        {apps.length === 0 ? (
          <GroupedRow title={m(msg("No connected apps available"))} />
        ) : (
          apps.map((app) => (
            <GroupedRow
              key={app.id}
              title={app.name}
              subtitle={
                app.status === "connected"
                  ? m(msg("Connected"))
                  : app.status === "needs_config"
                    ? m(msg("Needs setup"))
                    : m(msg("Available"))
              }
              chevron
              onPress={() => setSelectedAppId(app.id)}
            />
          ))
        )}
      </GroupedSection>
      {selectedAppId !== null && recipe !== null ? (
        <View
          key="app-recipe"
          style={{ background: theme.groupedCard, cornerRadius: 14 }}
          layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {recipe.name}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {recipe.steps.join("\n")}
          </Text>
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="primary"
              label={m(msg("Mark enabled"))}
              disabled={!canConfigure}
              onPress={() =>
                void runBotCommand(botEnvironment.connectedAppsConfigure, {
                  environmentId: props.environmentId,
                  input: { appId: selectedAppId, enabled: true },
                })
              }
            />
            <Button
              compact
              tone="secondary"
              label={m(msg("Close"))}
              onPress={() => setSelectedAppId(null)}
            />
          </View>
        </View>
      ) : null}
    </>
  );
}

export function BotRoutinesWritableSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
}) {
  const m = useMessages();
  const theme = useTheme();
  const routinesQuery = useBotQuery(
    botEnvironment.routinesList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const canUpsert = useAtomValue(botEnvironment.routinesUpsert.permissionAtom(props.environmentId));
  const canDelete = useAtomValue(botEnvironment.routinesDelete.permissionAtom(props.environmentId));
  const canRun = useAtomValue(botEnvironment.routinesRunTest.permissionAtom(props.environmentId));

  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [timeOfDay, setTimeOfDay] = useState("09:00");
  const [gateScript, setGateScript] = useState("");
  const [escalateSeconds, setEscalateSeconds] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const routines = routinesQuery.data?.routines ?? [];
  const defaultProjectId = props.bot.assignedProjectIds[0] as ProjectId | undefined;

  const handleCreate = async () => {
    if (!title.trim() || !prompt.trim() || !defaultProjectId || !isValidBotRoutineTime(timeOfDay)) {
      return;
    }
    setBusyId("new");
    setError(null);
    const parsedEscalate = Number.parseInt(escalateSeconds.trim(), 10);
    const res = await runBotCommand(botEnvironment.routinesUpsert, {
      environmentId: props.environmentId,
      input: {
        botId: props.bot.id,
        title: title.trim(),
        prompt: prompt.trim(),
        projectId: defaultProjectId,
        schedule: { type: "fixed_time", timeOfDay: timeOfDay.trim() },
        enabled: true,
        ...(gateScript.trim() ? { gateScript: gateScript.trim() } : {}),
        ...(Number.isInteger(parsedEscalate) && parsedEscalate >= 30 && parsedEscalate <= 86_400
          ? { escalateAfterSeconds: parsedEscalate }
          : {}),
      },
    });
    setBusyId(null);
    if (res._tag === "Success") {
      setTitle("");
      setPrompt("");
      setGateScript("");
      setEscalateSeconds("");
      return;
    }
    const failure = squashAtomCommandFailure(res);
    setError(failure instanceof Error ? failure.message : m(msg("Could not save routine.")));
  };

  return (
    <>
      <GroupedSection key="routines-list" separated title={m(msg("Routines"))}>
        {routines.length === 0 ? (
          <GroupedRow title={m(msg("No routines yet"))} />
        ) : (
          routines.map((routine) => (
            <View
              key={routine.scheduledTaskId}
              layout={{
                gap: 6,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
                {routine.task.title}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {routine.task.enabled ? m(msg("Enabled")) : m(msg("Paused"))}
                {routine.gateScript ? ` · ${m(msg("gate"))}` : ""}
                {routine.escalateAfterSeconds ? ` · ${routine.escalateAfterSeconds}s` : ""}
              </Text>
              <View layout={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Run test"))}
                  disabled={!canRun || busyId === routine.scheduledTaskId}
                  onPress={async () => {
                    setBusyId(routine.scheduledTaskId);
                    setError(null);
                    const res = await runBotCommand(botEnvironment.routinesRunTest, {
                      environmentId: props.environmentId,
                      input: { botId: props.bot.id, scheduledTaskId: routine.scheduledTaskId },
                    });
                    setBusyId(null);
                    if (res._tag === "Failure") {
                      const failure = squashAtomCommandFailure(res);
                      setError(
                        failure instanceof Error
                          ? failure.message
                          : m(msg("Could not run routine test.")),
                      );
                    }
                  }}
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Delete"))}
                  disabled={!canDelete || busyId === routine.scheduledTaskId}
                  onPress={async () => {
                    setBusyId(routine.scheduledTaskId);
                    setError(null);
                    const res = await runBotCommand(botEnvironment.routinesDelete, {
                      environmentId: props.environmentId,
                      input: { botId: props.bot.id, scheduledTaskId: routine.scheduledTaskId },
                    });
                    setBusyId(null);
                    if (res._tag === "Failure") {
                      const failure = squashAtomCommandFailure(res);
                      setError(
                        failure instanceof Error
                          ? failure.message
                          : m(msg("Could not delete routine.")),
                      );
                    }
                  }}
                />
              </View>
            </View>
          ))
        )}
      </GroupedSection>
      {defaultProjectId ? (
        <View
          key="routine-create"
          style={{ background: theme.groupedCard, cornerRadius: 14 }}
          layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
        >
          <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
            {m(msg("New daily routine"))}
          </Text>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              defaultValue={title}
              placeholder={m(msg("Title"))}
              onTextChanged={(c) => setTitle(c.text)}
              layout={{ minHeight: 44 }}
            />
          </View>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
          >
            <TextInput
              defaultValue={prompt}
              placeholder={m(msg("Prompt"))}
              onTextChanged={(c) => setPrompt(c.text)}
              layout={{ minHeight: 60 }}
            />
          </View>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              defaultValue={timeOfDay}
              placeholder="09:00"
              onTextChanged={(c) => setTimeOfDay(c.text)}
              layout={{ minHeight: 44 }}
            />
          </View>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              defaultValue={gateScript}
              placeholder={m(msg("Optional pre-LLM gateScript"))}
              onTextChanged={(c) => setGateScript(c.text)}
              layout={{ minHeight: 44 }}
            />
          </View>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              defaultValue={escalateSeconds}
              placeholder={m(msg("Escalate after seconds (30-86400)"))}
              onTextChanged={(c) => setEscalateSeconds(c.text)}
              layout={{ minHeight: 44 }}
            />
          </View>
          <Button
            compact
            tone="primary"
            label={m(msg("Add routine"))}
            disabled={
              !canUpsert ||
              busyId === "new" ||
              !title.trim() ||
              !prompt.trim() ||
              !isValidBotRoutineTime(timeOfDay)
            }
            onPress={() => void handleCreate()}
          />
          {error ? (
            <Text fontSize={12} color={theme.danger} numberOfLines={3}>
              {error}
            </Text>
          ) : null}
        </View>
      ) : null}
    </>
  );
}

export function BotWorkAndHandoffsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotSummary;
  readonly onOpenThread: (threadId: ThreadId, title: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const handoffsQuery = useBotQuery(
    botEnvironment.handoffsList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, limit: 25 },
    }),
  );
  const workQuery = useBotQuery(
    botEnvironment.workList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, limit: 25 },
    }),
  );
  const canSpawn = useAtomValue(botEnvironment.workSpawn.permissionAtom(props.environmentId));
  const canCancelWork = useAtomValue(botEnvironment.workCancel.permissionAtom(props.environmentId));
  const canCancelHandoff = useAtomValue(
    botEnvironment.handoffsCancel.permissionAtom(props.environmentId),
  );
  const [workTitle, setWorkTitle] = useState("");
  const [workPrompt, setWorkPrompt] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handoffs = handoffsQuery.data?.handoffs ?? [];
  const workItems = workQuery.data?.items ?? [];
  const projectId = props.bot.assignedProjectIds[0] as ProjectId | undefined;
  const parentThreadId = props.bot.mainThreadId;

  return (
    <>
      <GroupedSection key="work-items" separated title={m(msg("Worktree workers"))}>
        {workItems.length === 0 ? (
          <GroupedRow title={m(msg("No worktree workers running"))} />
        ) : (
          workItems.map((item) => (
            <View
              key={item.id}
              layout={{
                gap: 6,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
                {item.title}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {item.branchName ? `${item.status} · ${item.branchName}` : item.status}
              </Text>
              <View layout={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Open"))}
                  onPress={() => props.onOpenThread(item.workerThreadId, item.title)}
                />
                {item.status === "running" || item.status === "waiting_approval" ? (
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Cancel"))}
                    disabled={!canCancelWork || busyId === item.id}
                    onPress={async () => {
                      setBusyId(item.id);
                      setError(null);
                      const res = await runBotCommand(botEnvironment.workCancel, {
                        environmentId: props.environmentId,
                        input: { workId: item.id },
                      });
                      setBusyId(null);
                      if (res._tag === "Failure") {
                        const failure = squashAtomCommandFailure(res);
                        setError(
                          failure instanceof Error
                            ? failure.message
                            : m(msg("Could not cancel work item.")),
                        );
                      }
                    }}
                  />
                ) : null}
              </View>
            </View>
          ))
        )}
      </GroupedSection>
      {projectId && parentThreadId ? (
        <View
          key="spawn-worker"
          style={{ background: theme.groupedCard, cornerRadius: 14 }}
          layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
        >
          <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Spawn worktree worker"))}
          </Text>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              defaultValue={workTitle}
              placeholder={m(msg("Task title"))}
              onTextChanged={(c) => setWorkTitle(c.text)}
              layout={{ minHeight: 44 }}
            />
          </View>
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
          >
            <TextInput
              defaultValue={workPrompt}
              placeholder={m(msg("Instructions for isolated worker"))}
              onTextChanged={(c) => setWorkPrompt(c.text)}
              layout={{ minHeight: 60 }}
            />
          </View>
          <Button
            compact
            tone="primary"
            label={m(msg("Spawn worker"))}
            disabled={!canSpawn || busyId === "spawn" || !workTitle.trim() || !workPrompt.trim()}
            onPress={async () => {
              setBusyId("spawn");
              setError(null);
              const res = await runBotCommand(botEnvironment.workSpawn, {
                environmentId: props.environmentId,
                input: {
                  botId: props.bot.id,
                  parentThreadId,
                  projectId,
                  title: workTitle.trim(),
                  prompt: workPrompt.trim(),
                },
              });
              setBusyId(null);
              if (res._tag === "Success") {
                setWorkTitle("");
                setWorkPrompt("");
                return;
              }
              const failure = squashAtomCommandFailure(res);
              setError(
                failure instanceof Error ? failure.message : m(msg("Could not spawn worker.")),
              );
            }}
          />
          {error ? (
            <Text fontSize={12} color={theme.danger} numberOfLines={3}>
              {error}
            </Text>
          ) : null}
        </View>
      ) : null}
      <GroupedSection key="handoffs" separated title={m(msg("Handoffs"))}>
        {handoffs.length === 0 ? (
          <GroupedRow title={m(msg("No handoffs yet"))} />
        ) : (
          handoffs.map((handoff) => (
            <View
              key={handoff.id}
              layout={{
                gap: 6,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={3}>
                {handoff.prompt}
              </Text>
              <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                {handoff.status}
              </Text>
              {handoff.status === "pending" || handoff.status === "working" ? (
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Cancel"))}
                  disabled={!canCancelHandoff || busyId === handoff.id}
                  onPress={async () => {
                    setBusyId(handoff.id);
                    setError(null);
                    const res = await runBotCommand(botEnvironment.handoffsCancel, {
                      environmentId: props.environmentId,
                      input: { handoffId: handoff.id },
                    });
                    setBusyId(null);
                    if (res._tag === "Failure") {
                      const failure = squashAtomCommandFailure(res);
                      setError(
                        failure instanceof Error
                          ? failure.message
                          : m(msg("Could not cancel handoff.")),
                      );
                    }
                  }}
                />
              ) : null}
            </View>
          ))
        )}
      </GroupedSection>
    </>
  );
}

export function BotMultiChannelSection(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [channelKind, setChannelKind] = useState<BotChannelKind>("telegram");
  const [botToken, setBotToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [pairingCodes, setPairingCodes] = useState<Record<string, string>>({});
  const [clearEpoch, setClearEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channelsQuery = useBotQuery(
    botEnvironment.channelsList({
      environmentId: props.environmentId,
      input: { botId: props.botId, channelKind },
    }),
  );
  const canConfigure = useAtomValue(
    botEnvironment.channelsUpsert.permissionAtom(props.environmentId),
  );
  const bindings = channelsQuery.data?.bindings ?? [];

  const handleSave = async () => {
    if (!canConfigure || busy) return;
    setBusy(true);
    setError(null);
    const res = await runBotCommand(botEnvironment.channelsUpsert, {
      environmentId: props.environmentId,
      input: {
        botId: props.botId,
        channelKind,
        ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
        ...(webhookSecret.trim()
          ? channelKind === "slack"
            ? { signingSecret: webhookSecret.trim() }
            : { webhookSecret: webhookSecret.trim() }
          : {}),
        ...(channelKind === "whatsapp" && phoneNumberId.trim()
          ? { phoneNumberId: phoneNumberId.trim() }
          : {}),
        ...(channelKind === "whatsapp" && verifyToken.trim()
          ? { verifyToken: verifyToken.trim() }
          : {}),
        ...(channelKind === "discord" && publicKey.trim()
          ? { applicationPublicKey: publicKey.trim() }
          : {}),
      },
    });
    // Clear secrets immediately from client component memory and native fields after submit.
    setBotToken("");
    setWebhookSecret("");
    setVerifyToken("");
    setClearEpoch((n) => n + 1);
    setBusy(false);
    if (res._tag === "Failure") {
      const failure = squashAtomCommandFailure(res);
      setError(
        failure instanceof Error ? failure.message : m(msg("Could not save channel credentials.")),
      );
    }
  };

  return (
    <>
      <ChipRow key="channel-kind" inset={0}>
        {(
          [
            ["telegram", m(msg("Telegram"))],
            ["whatsapp", m(msg("WhatsApp"))],
            ["slack", m(msg("Slack"))],
            ["discord", m(msg("Discord"))],
          ] as const
        ).map(([id, label]) => (
          <ButtonChip
            key={id}
            chip={{
              id,
              label,
              active: channelKind === id,
              onPress: () => setChannelKind(id),
            }}
          />
        ))}
      </ChipRow>
      <View
        key="channel-setup"
        style={{ background: theme.groupedCard, cornerRadius: 14 }}
        layout={{ gap: 8, paddingLeft: 12, paddingRight: 12, paddingTop: 12, paddingBottom: 12 }}
      >
        <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
          {channelsQuery.data?.configured ? m(msg("Configured")) : m(msg("Set up channel"))}
        </Text>
        <View
          style={{ background: theme.screen, cornerRadius: 10 }}
          layout={{ paddingLeft: 10, paddingRight: 6 }}
        >
          <SecureTextField
            key={`token-${channelKind}-${clearEpoch}`}
            placeholder={m(msg("Bot / Access token"))}
            onChangeText={setBotToken}
          />
        </View>
        {channelKind !== "discord" ? (
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 6 }}
          >
            <SecureTextField
              key={`secret-${channelKind}-${clearEpoch}`}
              placeholder={
                channelKind === "slack" ? m(msg("Signing secret")) : m(msg("Webhook / App secret"))
              }
              onChangeText={setWebhookSecret}
            />
          </View>
        ) : (
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              defaultValue={publicKey}
              placeholder={m(msg("Application public key (hex)"))}
              onTextChanged={(c) => setPublicKey(c.text)}
              layout={{ minHeight: 44 }}
            />
          </View>
        )}
        {channelKind === "whatsapp" ? (
          <>
            <View
              style={{ background: theme.screen, cornerRadius: 10 }}
              layout={{ paddingLeft: 10, paddingRight: 10 }}
            >
              <TextInput
                defaultValue={phoneNumberId}
                placeholder={m(msg("Phone number ID"))}
                onTextChanged={(c) => setPhoneNumberId(c.text)}
                layout={{ minHeight: 44 }}
              />
            </View>
            <View
              style={{ background: theme.screen, cornerRadius: 10 }}
              layout={{ paddingLeft: 10, paddingRight: 6 }}
            >
              <SecureTextField
                key={`verify-${channelKind}-${clearEpoch}`}
                placeholder={m(msg("Verify token"))}
                onChangeText={setVerifyToken}
              />
            </View>
          </>
        ) : null}
        <Button
          tone="primary"
          label={m(msg("Save credentials"))}
          disabled={!canConfigure || busy}
          onPress={() => void handleSave()}
        />
        {error ? (
          <Text fontSize={12} color={theme.danger} numberOfLines={3}>
            {error}
          </Text>
        ) : null}
      </View>
      <GroupedSection key="channel-bindings" separated title={m(msg("Paired chats"))}>
        {bindings.length === 0 ? (
          <GroupedRow title={m(msg("No chats paired yet"))} />
        ) : (
          bindings.map((binding) => {
            const code = normalizeTelegramPairingCode(pairingCodes[binding.id] ?? "");
            return (
              <View
                key={binding.id}
                layout={{
                  gap: 6,
                  paddingLeft: 14,
                  paddingRight: 14,
                  paddingTop: 10,
                  paddingBottom: 10,
                }}
              >
                <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={2}>
                  {binding.displayName ?? binding.externalChatId}
                </Text>
                <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                  {binding.pairingStatus}
                </Text>
                {binding.pairingStatus === "pending" ? (
                  <>
                    <View
                      style={{ background: theme.screen, cornerRadius: 10 }}
                      layout={{ paddingLeft: 10, paddingRight: 10 }}
                    >
                      <TextInput
                        defaultValue={pairingCodes[binding.id] ?? ""}
                        placeholder={m(msg("8-char pairing code"))}
                        onTextChanged={(c) =>
                          setPairingCodes((prev) => ({ ...prev, [binding.id]: c.text }))
                        }
                        layout={{ minHeight: 44 }}
                      />
                    </View>
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Approve"))}
                      disabled={!canConfigure || !isValidTelegramPairingCode(code)}
                      onPress={() =>
                        void runBotCommand(botEnvironment.channelsApprovePairing, {
                          environmentId: props.environmentId,
                          input: { bindingId: binding.id, pairingCode: code },
                        })
                      }
                    />
                  </>
                ) : binding.pairingStatus === "approved" ? (
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Revoke"))}
                    disabled={!canConfigure}
                    onPress={() =>
                      void runBotCommand(botEnvironment.channelsRevoke, {
                        environmentId: props.environmentId,
                        input: { bindingId: binding.id },
                      })
                    }
                  />
                ) : null}
              </View>
            );
          })
        )}
      </GroupedSection>
    </>
  );
}
