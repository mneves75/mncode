import {
  AGENT_RULES_CATALOG,
  AGENT_RULE_GROUPS,
  AGENT_RULE_IDS,
  DEFAULT_AGENT_RULES_SETTINGS,
  resolveAgentRule,
  utf8ByteLength,
  type AgentRuleId,
  type AgentRulesSettings,
  type ResolvedAgentRule,
} from "@t3tools/contracts/agentRules";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { T, Var, useGT } from "gt-react";
import { ChevronRightIcon, PencilIcon, RotateCcwIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { normalizeSearchText } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

type RuleFilter = "all" | "enabled" | "disabled" | "edited" | "policy" | "structural";

const MAX_RULE_TEXT_LENGTH = 16_000;

function buildAllRulesResetPatch(agentRules: AgentRulesSettings): Record<string, null> {
  const overrides: Record<string, null> = {};
  for (const id of AGENT_RULE_IDS) {
    overrides[id] = null;
  }
  for (const id of Object.keys(agentRules.overrides)) {
    overrides[id] = null;
  }
  return overrides;
}

function matchesRuleFilter(
  resolved: ResolvedAgentRule,
  filter: RuleFilter,
  hasDraft: boolean,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "enabled":
      return resolved.enabled;
    case "disabled":
      return !resolved.enabled;
    case "edited":
      return resolved.isCustomized || hasDraft;
    case "policy":
      return resolved.definition.category === "policy";
    case "structural":
      return resolved.definition.category === "structural";
  }
}

function matchesRuleSearch(
  resolved: ResolvedAgentRule,
  groupTitle: string,
  normalizedQuery: string,
): boolean {
  if (normalizedQuery.length === 0) return true;
  const tokens = normalizedQuery.split(" ");
  const haystack = normalizeSearchText(
    [
      resolved.definition.id,
      resolved.definition.title,
      resolved.definition.summary,
      resolved.definition.providers,
      resolved.definition.category,
      resolved.text,
      groupTitle,
    ].join(" "),
  );
  return tokens.every((token) => haystack.includes(token));
}

export function AgentRulesSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const canWriteSettings = useScopedSettingsWriteAllowed();

  const agentRules = settings.agentRules ?? DEFAULT_AGENT_RULES_SETTINGS;
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const managedBy = connectedEnvironments
    .map((environment) => environment.serverConfig?.managedPolicy)
    .find(
      (policy) => policy !== undefined && isManagedSettingPath(policy, "agentRules"),
    )?.organization;
  const canEditRules =
    !isProjectScope &&
    connectedEnvironments.length > 0 &&
    canWriteSettings &&
    managedBy === undefined;
  const readOnlyReason =
    managedBy !== undefined
      ? gt`Managed by ${{ organization: managedBy }}.`
      : connectedEnvironments.length === 0
        ? gt`Reconnect the selected environment to edit agent rules.`
        : !canWriteSettings
          ? gt`This connection lacks permission to change settings on the selected environment.`
          : isProjectScope
            ? gt`Agent rules apply to the whole environment. Select All projects to change them.`
            : undefined;

  const strictModeMixed =
    targets.length > 1 &&
    targets.some(
      (target) =>
        target.settings.agentRules.strictMode !== targets[0]?.settings.agentRules.strictMode,
    );

  const [filter, setFilter] = useState<RuleFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [editingRuleIds, setEditingRuleIds] = useState<ReadonlySet<AgentRuleId>>(() => new Set());
  const [drafts, setDrafts] = useState<Readonly<Partial<Record<AgentRuleId, string>>>>({});

  const resolvedRules = AGENT_RULES_CATALOG.map((rule) => resolveAgentRule(rule.id, agentRules));
  const resolvedByGroup = new Map<string, ResolvedAgentRule[]>();
  for (const resolved of resolvedRules) {
    const list = resolvedByGroup.get(resolved.definition.group);
    if (list) list.push(resolved);
    else resolvedByGroup.set(resolved.definition.group, [resolved]);
  }

  const enabledRules = resolvedRules.filter((resolved) => resolved.enabled);
  const overrideCount = resolvedRules.filter((resolved) => resolved.isCustomized).length;
  const hasStoredOverrides = overrideCount > 0 || Object.keys(agentRules.overrides).length > 0;
  const totalActiveBytes = enabledRules.reduce((sum, resolved) => sum + resolved.bytes, 0);
  const compiledPreviewText = enabledRules
    .map((resolved) => resolved.text.trim())
    .filter((text) => text.length > 0)
    .join("\n\n");
  const compiledPreviewBytes = utf8ByteLength(compiledPreviewText);

  const normalizedQuery = normalizeSearchText(searchQuery);
  const filteredGroups = AGENT_RULE_GROUPS.map((group) => {
    const groupRules = (resolvedByGroup.get(group.id) ?? []).filter(
      (resolved) =>
        matchesRuleFilter(resolved, filter, drafts[resolved.definition.id] !== undefined) &&
        matchesRuleSearch(resolved, group.title, normalizedQuery),
    );
    return { group, rules: groupRules };
  }).filter(({ rules }) => rules.length > 0);
  const matchingRuleCount = filteredGroups.reduce((sum, entry) => sum + entry.rules.length, 0);

  const toggleEditing = (rule: ResolvedAgentRule) => {
    const id = rule.definition.id;
    setEditingRuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    setDrafts((prev) => {
      if (id in prev) {
        const next = { ...prev };
        delete next[id];
        return next;
      }
      const initialText = rule.text.length > 0 ? rule.text : rule.definition.strictText;
      return { ...prev, [id]: initialText };
    });
  };

  const handleToggleRule = (resolved: ResolvedAgentRule, nextEnabled: boolean) => {
    const id = resolved.definition.id;
    if (!resolved.isTextOverridden && nextEnabled === resolved.defaultEnabled) {
      updateSettings({ agentRules: { overrides: { [id]: null } } });
      return;
    }
    updateSettings({ agentRules: { overrides: { [id]: { enabled: nextEnabled } } } });
  };

  const handleSaveRuleText = (resolved: ResolvedAgentRule) => {
    const id = resolved.definition.id;
    const draft = drafts[id];
    if (draft === undefined || draft.length > MAX_RULE_TEXT_LENGTH) return;

    const clearDraftAndClose = () => {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setEditingRuleIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    };

    const restoreDraftOnFailure = () => {
      setDrafts((prev) => ({ ...prev, [id]: draft }));
      setEditingRuleIds((prev) => new Set(prev).add(id));
    };

    if (!resolved.isEnabledOverridden && draft === resolved.defaultText) {
      updateSettings(
        { agentRules: { overrides: { [id]: null } } },
        { onFailed: restoreDraftOnFailure },
      );
    } else {
      updateSettings(
        { agentRules: { overrides: { [id]: { customText: draft } } } },
        { onFailed: restoreDraftOnFailure },
      );
    }
    clearDraftAndClose();
  };

  const handleCancelEdit = (id: AgentRuleId) => {
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setEditingRuleIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleResetRule = (id: AgentRuleId) => {
    updateSettings({ agentRules: { overrides: { [id]: null } } });
    handleCancelEdit(id);
  };

  const handleResetAllOverrides = () => {
    updateSettings({
      agentRules: { overrides: buildAllRulesResetPatch(agentRules) },
    });
    setDrafts({});
    setEditingRuleIds(new Set());
  };

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="agent-rules"
        title={gt`Agent rules`}
        description={gt`Changes apply to new sessions or restarted provider turns.`}
        headerAction={
          <Button
            size="sm"
            variant="outline"
            disabled={!canEditRules || (!hasStoredOverrides && Object.keys(drafts).length === 0)}
            onClick={handleResetAllOverrides}
          >
            <RotateCcwIcon aria-hidden />
            <T>Reset all overrides</T>
          </Button>
        }
      >
        <SettingsRow
          serverScoped
          {...searchableSetting("agent-rules-strict-mode")}
          settingKeys={["agentRules"]}
          description={
            strictModeMixed
              ? gt`The selected environments use different agent rule configurations.`
              : agentRules.strictMode
                ? gt`ON: upstream strict T3 rules.`
                : gt`OFF (default): mncode curated rules (7 disabled, 7 softened including transparent provider/CLI notice and 2-line neutral Device panel note, 10 structural kept).`
          }
          control={
            <Switch
              mixed={strictModeMixed}
              checked={strictModeMixed ? false : agentRules.strictMode}
              onCheckedChange={(checked) =>
                updateSettings({ agentRules: { strictMode: Boolean(checked) } })
              }
              aria-label={gt`Strict T3 rules`}
            />
          }
        />

        <div className="px-3 py-3 sm:px-4">
          <Collapsible open={previewOpen} onOpenChange={setPreviewOpen}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>
                <ChevronRightIcon
                  aria-hidden
                  className="size-4 text-muted-foreground transition-transform [[data-panel-open]_&]:rotate-90"
                />
                <T>Live compiled prompt preview</T>
              </CollapsibleTrigger>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" size="sm">
                  <T>
                    <Var>{enabledRules.length}</Var> / <Var>{AGENT_RULES_CATALOG.length}</Var>{" "}
                    active
                  </T>
                </Badge>
                <Badge variant="secondary" size="sm">
                  <T>
                    <Var>{totalActiveBytes}</Var> B
                  </T>
                </Badge>
              </div>
            </div>
            <CollapsiblePanel>
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    <T>Exact active rule text compiled with current mode and overrides.</T>
                  </span>
                  <span className="font-mono tabular-nums">
                    <T>
                      Compiled: <Var>{compiledPreviewBytes}</Var> B UTF-8 (rules sum:{" "}
                      <Var>{totalActiveBytes}</Var> B)
                    </T>
                  </span>
                </div>
                <pre className="max-h-80 overflow-auto rounded-lg border border-border/60 bg-background/80 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                  {compiledPreviewText.length > 0
                    ? compiledPreviewText
                    : gt`No active rules enabled.`}
                </pre>
              </div>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      </SettingsSection>

      {readOnlyReason ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">{readOnlyReason}</p>
      ) : null}

      <div className="space-y-3">
        <div className="flex flex-col gap-3 px-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-2">
            <InputGroup className="min-w-52 flex-1">
              <InputGroupAddon align="inline-start">
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                size="sm"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={gt`Search rules by ID, title, provider, or text…`}
                aria-label={gt`Search agent rules`}
              />
              {searchQuery.length > 0 ? (
                <InputGroupAddon align="inline-end">
                  <Button
                    size="icon-tiny"
                    variant="ghost-muted"
                    aria-label={gt`Clear rule search`}
                    onClick={() => setSearchQuery("")}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
            <span className="text-xs text-muted-foreground tabular-nums">
              <T>
                Showing <Var>{matchingRuleCount}</Var> of <Var>{AGENT_RULES_CATALOG.length}</Var>{" "}
                rules
              </T>
            </span>
          </div>

          <div className="max-w-full overflow-x-auto pb-1">
            <ToggleGroup
              aria-label={gt`Filter rules`}
              variant="segmented"
              value={[filter]}
              onValueChange={(values) => {
                const next = values[0];
                if (
                  next === "all" ||
                  next === "enabled" ||
                  next === "disabled" ||
                  next === "edited" ||
                  next === "policy" ||
                  next === "structural"
                ) {
                  setFilter(next);
                }
              }}
            >
              <Toggle value="all">
                <T>All</T>
              </Toggle>
              <Toggle value="enabled">
                <T>Enabled</T>
              </Toggle>
              <Toggle value="disabled">
                <T>Disabled</T>
              </Toggle>
              <Toggle value="edited">
                {overrideCount > 0 ? (
                  <T>
                    Edited (<Var>{overrideCount}</Var>)
                  </T>
                ) : (
                  <T>Edited</T>
                )}
              </Toggle>
              <Toggle value="policy">
                <T>Policy</T>
              </Toggle>
              <Toggle value="structural">
                <T>Structural</T>
              </Toggle>
            </ToggleGroup>
          </div>
        </div>
      </div>

      {filteredGroups.length === 0 ? (
        <SettingsGroup>
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No matching rules</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Try clearing your search query or switching the rule filter.</T>
              </EmptyDescription>
            </EmptyHeader>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setFilter("all");
                setSearchQuery("");
              }}
            >
              <T>Clear filters</T>
            </Button>
          </Empty>
        </SettingsGroup>
      ) : (
        filteredGroups.map(({ group, rules }) => (
          <SettingsSection
            key={group.id}
            id={`agent-rule-group-${group.id}`}
            title={group.title}
            description={group.description}
          >
            {rules.map((resolved) => {
              const { definition } = resolved;
              const id = definition.id;
              const isEditing = editingRuleIds.has(id);
              const draft = drafts[id];
              const effectiveDraft =
                draft ?? (resolved.text.length > 0 ? resolved.text : definition.strictText);
              const isDirty = draft !== undefined && draft !== resolved.text;
              const overLimit = effectiveDraft.length > MAX_RULE_TEXT_LENGTH;
              const draftBytes = utf8ByteLength(effectiveDraft);

              return (
                <div key={id} id={`agent-rule-${id}`} className="space-y-2.5 px-3 py-3 sm:px-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-medium text-muted-foreground">
                          {id}
                        </span>
                        <h3 className="text-sm font-medium text-foreground">{definition.title}</h3>
                        <Badge
                          variant={definition.category === "structural" ? "info" : "outline"}
                          size="sm"
                        >
                          {definition.category === "structural" ? gt`Structural` : gt`Policy`}
                        </Badge>
                        {resolved.isCustomized ? (
                          <Badge variant="warning" size="sm">
                            <T>Edited</T>
                          </Badge>
                        ) : null}
                        <Badge variant="secondary" size="sm">
                          <T>
                            <Var>{resolved.bytes}</Var> B
                          </T>
                        </Badge>
                      </div>
                      <p className="text-xs leading-normal text-muted-foreground">
                        {definition.summary}{" "}
                        <span className="text-muted-foreground/80">· {definition.providers}</span>
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {resolved.isCustomized ? (
                        <SettingResetButton
                          ariaLabel={gt`Reset rule ${{ id }} to default`}
                          tooltip={gt`Reset rule to default`}
                          disabled={!canEditRules}
                          onClick={() => handleResetRule(id)}
                        />
                      ) : null}
                      <Button
                        size="xs"
                        variant={isEditing ? "secondary" : "outline"}
                        onClick={() => toggleEditing(resolved)}
                      >
                        <PencilIcon aria-hidden />
                        {isEditing ? <T>Close</T> : <T>Edit</T>}
                      </Button>
                      <Switch
                        checked={resolved.enabled}
                        disabled={!canEditRules}
                        onCheckedChange={(checked) => handleToggleRule(resolved, Boolean(checked))}
                        aria-label={gt`Enable rule ${{ id }}`}
                      />
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="space-y-2 pt-1">
                      <Textarea
                        size="sm"
                        rows={4}
                        value={effectiveDraft}
                        disabled={!canEditRules}
                        aria-invalid={overLimit || undefined}
                        onChange={(event) => {
                          const value = event.target.value;
                          setDrafts((prev) => ({ ...prev, [id]: value }));
                        }}
                        aria-label={gt`Rule ${{ id }} text`}
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={
                            overLimit
                              ? "font-mono text-xs text-destructive-foreground tabular-nums"
                              : "font-mono text-xs text-muted-foreground tabular-nums"
                          }
                        >
                          <T>
                            <Var>{draftBytes}</Var> B UTF-8 · <Var>{effectiveDraft.length}</Var> /{" "}
                            <Var>{MAX_RULE_TEXT_LENGTH}</Var> chars
                          </T>
                          {overLimit ? (
                            <span className="ms-2 font-sans">
                              <T>Exceeds 16,000 character limit.</T>
                            </span>
                          ) : null}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {resolved.isCustomized ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={!canEditRules}
                              onClick={() => handleResetRule(id)}
                            >
                              <T>Reset to default</T>
                            </Button>
                          ) : null}
                          <Button size="xs" variant="ghost" onClick={() => handleCancelEdit(id)}>
                            <T>Cancel</T>
                          </Button>
                          <Button
                            size="xs"
                            variant="default"
                            disabled={!canEditRules || !isDirty || overLimit}
                            onClick={() => handleSaveRuleText(resolved)}
                          >
                            <T>Save</T>
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : resolved.text.trim().length > 0 ? (
                    <pre className="line-clamp-2 overflow-hidden rounded-md border border-border/40 bg-muted/30 px-2.5 py-1.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">
                      {resolved.text}
                    </pre>
                  ) : (
                    <p className="text-xs italic text-muted-foreground/80">
                      <T>Disabled in curated mode (no text injected).</T>
                    </p>
                  )}
                </div>
              );
            })}
          </SettingsSection>
        ))
      )}
    </SettingsPageContainer>
  );
}
