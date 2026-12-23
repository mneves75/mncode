import { useState } from "react";
import { Pressable, View } from "react-native";
import { useGT } from "gt-react-native";
import {
  AGENT_RULES_CATALOG,
  AGENT_RULE_GROUPS,
  DEFAULT_AGENT_RULES_SETTINGS,
  resolveAgentRule,
  utf8ByteLength,
  type AgentRuleDefinition,
  type AgentRuleId,
  type AgentRulesSettings,
  type AgentRulesSettingsPatch,
} from "@t3tools/contracts/agentRules";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { StatusPill } from "../../components/StatusPill";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const RULES_BY_GROUP = new Map(
  AGENT_RULE_GROUPS.map((group) => [
    group.id,
    AGENT_RULES_CATALOG.filter((rule) => rule.group === group.id),
  ]),
);

export function AgentRulesSettingsSection() {
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.agentRules === true,
  );
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "agentRules update",
    reportFailure: true,
  });

  if (supported.length === 0) return null;

  return (
    <View className="gap-6">
      {supported.map((environment) => {
        const policy = environment.serverConfig?.managedPolicy;
        const managed = isManagedSettingPath(policy, "agentRules");
        const canWrite = !managed && writable.has(environment.environmentId);
        const settings =
          environment.serverConfig?.settings.agentRules ?? DEFAULT_AGENT_RULES_SETTINGS;

        return (
          <EnvironmentAgentRulesSection
            key={environment.environmentId}
            environmentId={environment.environmentId}
            label={environment.label}
            showEnvironmentLabel={supported.length > 1}
            settings={settings}
            canWrite={canWrite}
            managedOrganization={managed ? policy?.organization : undefined}
            onPatch={(patch) =>
              void updateSettings({
                environmentId: environment.environmentId,
                input: { patch: { agentRules: patch } },
              })
            }
          />
        );
      })}
    </View>
  );
}

function EnvironmentAgentRulesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly showEnvironmentLabel: boolean;
  readonly settings: AgentRulesSettings;
  readonly canWrite: boolean;
  readonly managedOrganization: string | undefined;
  readonly onPatch: (patch: AgentRulesSettingsPatch) => void;
}) {
  const gt = useGT();
  const [editingRuleId, setEditingRuleId] = useState<AgentRuleId | null>(null);
  const [draftText, setDraftText] = useState("");

  const resolvedRules = AGENT_RULES_CATALOG.map((rule) =>
    resolveAgentRule(rule.id, props.settings),
  );
  const resolvedById = new Map(resolvedRules.map((resolved) => [resolved.definition.id, resolved]));
  const overrideIds = Object.keys(props.settings.overrides);
  const enabledCount = resolvedRules.filter((resolved) => resolved.enabled).length;
  const totalBytes = resolvedRules.reduce((sum, resolved) => sum + resolved.bytes, 0);

  const handleResetAll = () => {
    if (overrideIds.length === 0) return;
    const overrides: Record<string, null> = {};
    for (const ruleId of overrideIds) {
      overrides[ruleId] = null;
    }
    setEditingRuleId(null);
    props.onPatch({ overrides });
  };

  return (
    <View className="gap-6">
      <SettingsSection
        title={
          props.showEnvironmentLabel ? gt`Agent rules · ${{ label: props.label }}` : gt`Agent rules`
        }
        {...(props.managedOrganization !== undefined
          ? { footer: gt`Managed by ${{ organization: props.managedOrganization }}.` }
          : {})}
      >
        <SettingsSwitchRow
          icon="slider.horizontal.3"
          label={gt`Strict T3 rules`}
          subtitle={gt`Enforce the full upstream T3 instruction set instead of curated defaults.`}
          value={props.settings.strictMode}
          disabled={!props.canWrite}
          onValueChange={(strictMode) => {
            setEditingRuleId(null);
            props.onPatch({ strictMode });
          }}
        />
        <View className="flex-row flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-4 py-3">
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`${{ enabled: enabledCount }} of ${{ total: AGENT_RULES_CATALOG.length }} active · ${{ bytes: totalBytes }} B`}
          </Text>
          {overrideIds.length > 0 ? (
            <Button
              label={gt`Reset all overrides`}
              tone="secondary"
              size="compact"
              disabled={!props.canWrite}
              onPress={handleResetAll}
            />
          ) : null}
        </View>
      </SettingsSection>

      {AGENT_RULE_GROUPS.map((group) => {
        const rules = RULES_BY_GROUP.get(group.id) ?? [];
        if (rules.length === 0) return null;

        return (
          <SettingsSection key={group.id} title={group.title} footer={group.description}>
            {rules.map((rule, index) => {
              const resolved = resolvedById.get(rule.id);
              if (!resolved) return null;
              const isEditing = editingRuleId === rule.id;
              const hasOverride = props.settings.overrides[rule.id] !== undefined;

              return (
                <AgentRuleRow
                  key={rule.id}
                  rule={rule}
                  enabled={resolved.enabled}
                  text={resolved.text}
                  defaultEnabled={resolved.defaultEnabled}
                  defaultText={resolved.defaultText}
                  isEnabledOverridden={resolved.isEnabledOverridden}
                  isTextOverridden={resolved.isTextOverridden}
                  isCustomized={resolved.isCustomized}
                  hasOverride={hasOverride}
                  bytes={resolved.bytes}
                  hasCustomTextOverride={
                    props.settings.overrides[rule.id]?.customText !== undefined
                  }
                  hasEnabledOverride={props.settings.overrides[rule.id]?.enabled !== undefined}
                  separated={index > 0}
                  canWrite={props.canWrite}
                  isEditing={isEditing}
                  draftText={isEditing ? draftText : resolved.text}
                  onToggle={(enabled) => {
                    const keepTextOverride =
                      resolved.isTextOverridden ||
                      props.settings.overrides[rule.id]?.customText !== undefined;
                    if (enabled === resolved.defaultEnabled && !keepTextOverride) {
                      props.onPatch({ overrides: { [rule.id]: null } });
                    } else {
                      props.onPatch({ overrides: { [rule.id]: { enabled } } });
                    }
                  }}
                  onStartEdit={() => {
                    setEditingRuleId(rule.id);
                    setDraftText(resolved.text);
                  }}
                  onCancelEdit={() => {
                    setEditingRuleId(null);
                  }}
                  onChangeDraft={setDraftText}
                  onSaveEdit={() => {
                    const isBackToDefault = draftText === resolved.defaultText;
                    const keepEnabledOverride =
                      resolved.isEnabledOverridden ||
                      props.settings.overrides[rule.id]?.enabled !== undefined;
                    if (isBackToDefault && !keepEnabledOverride) {
                      props.onPatch({ overrides: { [rule.id]: null } });
                    } else {
                      props.onPatch({ overrides: { [rule.id]: { customText: draftText } } });
                    }
                    setEditingRuleId(null);
                  }}
                  onReset={() => {
                    if (isEditing) setEditingRuleId(null);
                    props.onPatch({ overrides: { [rule.id]: null } });
                  }}
                />
              );
            })}
          </SettingsSection>
        );
      })}
    </View>
  );
}

function AgentRuleRow(props: {
  readonly rule: AgentRuleDefinition;
  readonly enabled: boolean;
  readonly text: string;
  readonly defaultEnabled: boolean;
  readonly defaultText: string;
  readonly isEnabledOverridden: boolean;
  readonly isTextOverridden: boolean;
  readonly isCustomized: boolean;
  readonly hasOverride: boolean;
  readonly bytes: number;
  readonly hasCustomTextOverride: boolean;
  readonly hasEnabledOverride: boolean;
  readonly separated: boolean;
  readonly canWrite: boolean;
  readonly isEditing: boolean;
  readonly draftText: string;
  readonly onToggle: (enabled: boolean) => void;
  readonly onStartEdit: () => void;
  readonly onCancelEdit: () => void;
  readonly onChangeDraft: (text: string) => void;
  readonly onSaveEdit: () => void;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  const isEdited = props.isCustomized || props.hasOverride;
  const draftBytes = utf8ByteLength(props.draftText);
  const canSave = props.canWrite && props.draftText !== props.text;

  return (
    <View className={cn("gap-3 px-4 py-3.5", props.separated && "border-t border-border-subtle")}>
      <View className="flex-row items-start justify-between gap-3">
        <View className="min-w-0 flex-1 gap-1">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {`${props.rule.id} · ${props.rule.title}`}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {props.rule.summary}
          </Text>
          <View className="flex-row flex-wrap items-center gap-1.5 pt-1">
            {props.rule.category === "structural" ? (
              <StatusPill
                size="compact"
                label={gt`Structural`}
                pillClassName="bg-update"
                textClassName="text-update-foreground"
              />
            ) : (
              <StatusPill
                size="compact"
                label={gt`Policy`}
                pillClassName="bg-subtle"
                textClassName="text-foreground-secondary"
              />
            )}
            {props.isCustomized ? (
              <StatusPill
                size="compact"
                label={gt`Edited`}
                pillClassName="bg-warning"
                textClassName="text-warning-foreground"
              />
            ) : null}
            <Text className="text-xs text-foreground-muted">{gt`${{ bytes: props.bytes }} B`}</Text>
            <Text className="text-xs text-foreground-muted">{props.rule.providers}</Text>
          </View>
        </View>
        <ThemedSwitch
          accessibilityLabel={gt`Enable rule ${{ id: props.rule.id }}: ${{ title: props.rule.title }}`}
          value={props.enabled}
          disabled={!props.canWrite}
          onValueChange={props.onToggle}
        />
      </View>

      <View className="flex-row flex-wrap items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            props.isEditing
              ? gt`Cancel editing rule ${{ id: props.rule.id }}`
              : props.canWrite
                ? gt`Edit rule ${{ id: props.rule.id }}`
                : gt`View rule ${{ id: props.rule.id }}`
          }
          onPress={props.isEditing ? props.onCancelEdit : props.onStartEdit}
          className="min-h-9 items-center justify-center rounded-full bg-subtle px-3.5 py-1.5 active:opacity-70"
        >
          <Text className="text-xs font-t3-medium text-foreground">
            {props.isEditing ? gt`Cancel` : props.canWrite ? gt`Edit` : gt`View`}
          </Text>
        </Pressable>

        {isEdited ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Reset rule ${{ id: props.rule.id }}`}
            accessibilityState={{ disabled: !props.canWrite }}
            disabled={!props.canWrite}
            onPress={props.onReset}
            className={cn(
              "min-h-9 items-center justify-center rounded-full bg-subtle px-3.5 py-1.5 active:opacity-70",
              !props.canWrite && "opacity-45",
            )}
          >
            <Text className="text-xs font-t3-medium text-foreground">{gt`Reset`}</Text>
          </Pressable>
        ) : null}
      </View>

      {props.isEditing ? (
        <View className="gap-2.5 pt-1">
          <AppTextInput
            accessibilityLabel={gt`Rule ${{ id: props.rule.id }} instruction text`}
            value={props.draftText}
            onChangeText={props.onChangeDraft}
            multiline
            editable={props.canWrite}
            maxLength={16_000}
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={gt`Enter instruction text`}
            className="max-h-64 min-h-28 rounded-xl px-3 py-2.5 font-mono text-sm leading-5"
          />
          <View className="flex-row items-center justify-between gap-3">
            <Text className="text-xs text-foreground-muted">{gt`${{ bytes: draftBytes }} B`}</Text>
            <View className="flex-row items-center gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Cancel editing rule ${{ id: props.rule.id }}`}
                onPress={props.onCancelEdit}
                className="min-h-9 items-center justify-center rounded-full bg-subtle px-4 py-1.5 active:opacity-70"
              >
                <Text className="text-xs font-t3-medium text-foreground">{gt`Cancel`}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Save rule ${{ id: props.rule.id }}`}
                accessibilityState={{ disabled: !canSave }}
                disabled={!canSave}
                onPress={props.onSaveEdit}
                className={cn(
                  "min-h-9 items-center justify-center rounded-full px-4 py-1.5 active:opacity-70",
                  canSave ? "bg-primary" : "bg-subtle-strong",
                )}
              >
                <Text
                  className={cn(
                    "text-xs font-t3-medium",
                    canSave ? "text-primary-foreground" : "text-foreground-muted",
                  )}
                >
                  {gt`Save`}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}
