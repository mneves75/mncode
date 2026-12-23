import {
  AGENT_RULES_CATALOG,
  AGENT_RULE_GROUPS,
  DEFAULT_AGENT_RULES_SETTINGS,
  applyAgentRulesSettingsPatch,
  type AgentRulesSettings,
} from "@t3tools/contracts/agentRules";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import { AgentRulesSettingsPanel } from "./AgentRulesSettingsPanel";

const environmentId = EnvironmentId.make("env-1");

const mockStore = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    agentRules: {
      strictMode: false,
      overrides: {},
    } as AgentRulesSettings,
    patches: [] as ServerSettingsPatch[],
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => mockStore.agentRules,
    notify: () => {
      for (const listener of listeners) listener();
    },
    reset: () => {
      mockStore.agentRules = {
        strictMode: false,
        overrides: {},
      };
      mockStore.patches = [];
      mockStore.notify();
    },
  };
});

const scopeValue = {
  scope: {
    kind: "environment" as const,
    environmentIds: [environmentId],
    label: "Local",
    members: [],
  },
  groups: [],
  search: {},
  environments: [],
  connectedEnvironments: [
    {
      environmentId,
      label: "Local",
      connection: { phase: "connected" as const },
      serverConfig: {
        environment: { platform: "darwin" },
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          agentRules: mockStore.agentRules,
        },
      },
    },
  ],
  environment: null,
  targets: [
    {
      environmentId,
      label: "Local",
      projectId: null,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        agentRules: mockStore.agentRules,
      },
      sources: {},
    },
  ],
  target: null,
  singleEnvironment: false,
  deviceOnly: false,
  selectScope: () => undefined,
};

vi.mock("./SettingsScopeContext", () => ({
  useOptionalSettingsScope: () => ({
    ...scopeValue,
    connectedEnvironments: [
      {
        ...scopeValue.connectedEnvironments[0]!,
        serverConfig: {
          environment: { platform: "darwin" },
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            agentRules: mockStore.agentRules,
          },
        },
      },
    ],
    targets: [
      {
        ...scopeValue.targets[0]!,
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          agentRules: mockStore.agentRules,
        },
      },
    ],
  }),
  useSettingsScope: () => ({
    ...scopeValue,
    connectedEnvironments: [
      {
        ...scopeValue.connectedEnvironments[0]!,
        serverConfig: {
          environment: { platform: "darwin" },
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            agentRules: mockStore.agentRules,
          },
        },
      },
    ],
    targets: [
      {
        ...scopeValue.targets[0]!,
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          agentRules: mockStore.agentRules,
        },
      },
    ],
  }),
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));

vi.mock("./useScopedSettings", () => ({
  useScopedSettings: () => {
    const agentRules = useSyncExternalStore(
      mockStore.subscribe,
      mockStore.getSnapshot,
      mockStore.getSnapshot,
    );
    return {
      ...DEFAULT_UNIFIED_SETTINGS,
      agentRules,
    };
  },
  useScopedSettingsMixed: () => false,
  useScopedSettingSource: () => "environment",
  useClearScopedSettings: () => () => undefined,
  useClearProjectOverrides: () => () => undefined,
  useScopedSettingsWriteAllowed: () => true,
  useUpdateScopedSettings: () => (patch: ServerSettingsPatch) => {
    mockStore.patches.push(patch);
    if (patch.agentRules) {
      mockStore.agentRules = applyAgentRulesSettingsPatch(mockStore.agentRules, patch.agentRules);
      mockStore.notify();
    }
  },
}));

describe("AgentRulesSettingsPanel", () => {
  it("renders strict mode toggle, all groups and rules, and supports filtering, editing, preview, and reset", async () => {
    mockStore.reset();
    expect(mockStore.agentRules).toEqual(DEFAULT_AGENT_RULES_SETTINGS);

    await using _screen = await render(<AgentRulesSettingsPanel />, {
      router: "/settings/agent-rules",
    });

    await expect.element(page.getByText("Strict T3 rules")).toBeVisible();
    await expect
      .element(page.getByText("Changes apply to new sessions or restarted provider turns."))
      .toBeVisible();

    for (const group of AGENT_RULE_GROUPS) {
      await expect.element(page.getByRole("heading", { name: group.title })).toBeVisible();
    }
    await expect
      .element(
        page.getByText(
          `Showing ${AGENT_RULES_CATALOG.length} of ${AGENT_RULES_CATALOG.length} rules`,
        ),
      )
      .toBeVisible();

    // Toggle Strict T3 rules ON.
    const strictSwitch = page.getByRole("switch", { name: "Strict T3 rules" });
    await strictSwitch.click();
    await expect.element(strictSwitch).toBeChecked();
    expect(mockStore.patches.at(-1)).toEqual({ agentRules: { strictMode: true } });

    // Toggle back OFF, then filter to Disabled rules.
    await strictSwitch.click();
    await expect.element(strictSwitch).not.toBeChecked();
    expect(mockStore.patches.at(-1)).toEqual({ agentRules: { strictMode: false } });

    const disabledCount = AGENT_RULES_CATALOG.filter((rule) => !rule.curatedDefaultEnabled).length;
    await page.getByRole("button", { name: "Disabled" }).click();
    await expect
      .element(page.getByText(`Showing ${disabledCount} of ${AGENT_RULES_CATALOG.length} rules`))
      .toBeVisible();

    // Enable rule 2.2.
    await page.getByRole("switch", { name: "Enable rule 2.2" }).click();
    await vi.waitFor(() =>
      expect(mockStore.patches.at(-1)).toEqual({
        agentRules: { overrides: { "2.2": { enabled: true } } },
      }),
    );

    // Switch to Edited filter and edit rule 2.2 text inline.
    await page.getByRole("button", { name: /Edited/ }).click();
    await expect
      .element(page.getByText(`Showing 1 of ${AGENT_RULES_CATALOG.length} rules`))
      .toBeVisible();

    await page.getByRole("button", { name: "Edit" }).click();
    const textarea = page.getByRole("textbox", { name: "Rule 2.2 text" });
    await textarea.fill("- Custom preview rule text");
    await page.getByRole("button", { name: "Save" }).click();
    await vi.waitFor(() =>
      expect(mockStore.patches.at(-1)).toEqual({
        agentRules: { overrides: { "2.2": { customText: "- Custom preview rule text" } } },
      }),
    );

    // Open Live compiled prompt preview and verify custom text appears.
    await page.getByRole("button", { name: "Live compiled prompt preview" }).click();
    await expect.element(page.getByText(/Compiled: \d+ B UTF-8/)).toBeVisible();
    await expect.element(page.getByText(/- Custom preview rule text/).first()).toBeVisible();

    // Search filter + Reset all overrides.
    await page.getByRole("button", { name: "All" }).click();
    await userEvent.fill(
      page.getByRole("searchbox", { name: "Search agent rules" }),
      "device_open",
    );
    await expect
      .element(page.getByText(`Showing 2 of ${AGENT_RULES_CATALOG.length} rules`))
      .toBeVisible();

    await page.getByRole("button", { name: "Reset all overrides" }).click();
    await vi.waitFor(() => expect(mockStore.agentRules.overrides).toEqual({}));
  });
});
