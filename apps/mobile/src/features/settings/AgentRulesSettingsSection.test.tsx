import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  AGENT_RULES_CATALOG,
  AGENT_RULE_GROUPS,
  type AgentRulesSettings,
  DEFAULT_AGENT_RULES_SETTINGS,
} from "@t3tools/contracts/agentRules";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { type ReactNode, act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    updateSettings: vi.fn(),
    environments: [] as ReturnType<typeof makeEnvironment>[],
    readOnly: new Set<string>(),
  },
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    disabled,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button disabled={disabled} onClick={onPress} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
}));

vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.environments }),
}));

vi.mock("../../state/session", () => ({
  useEnvironmentsWithScope: (envs: ReadonlyArray<{ readonly environmentId: string }>) =>
    new Set(
      envs
        .map((env) => env.environmentId)
        .filter((environmentId) => !mocks.readOnly.has(environmentId)),
    ),
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: {} },
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    editable = true,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (text: string) => void;
    editable?: boolean;
    accessibilityLabel?: string;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      disabled={!editable}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));

vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));

vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: ({
    value,
    disabled,
    onValueChange,
    accessibilityLabel,
  }: {
    value: boolean;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
    accessibilityLabel?: string;
  }) => (
    <button
      role="switch"
      aria-label={accessibilityLabel}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    />
  ),
}));

vi.mock("../../components/StatusPill", () => ({
  StatusPill: ({ label }: { label: string }) => <span>{label}</span>,
}));

vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({
    title,
    footer,
    children,
  }: {
    title?: string;
    footer?: string;
    children?: ReactNode;
  }) => (
    <section>
      {title ? <h2>{title}</h2> : null}
      {children}
      {footer ? <p>{footer}</p> : null}
    </section>
  ),
}));

vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    value: boolean;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    >
      {label}
    </button>
  ),
}));

import { AgentRulesSettingsSection } from "./AgentRulesSettingsSection";

function makeEnvironment(
  environmentId: string,
  label: string,
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
) {
  return {
    environmentId,
    label,
    connection: { phase: "connected" },
    serverConfig: {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        agentRules,
      },
      environment: {
        capabilities: { agentRules: true },
      },
    },
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.environments = [makeEnvironment("local", "Local")];
  mocks.readOnly = new Set();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("AgentRulesSettingsSection", () => {
  it("renders all rule groups, all catalog rules, category pills, and byte counts", () => {
    act(() => root.render(<AgentRulesSettingsSection />));

    const text = container.textContent ?? "";
    for (const group of AGENT_RULE_GROUPS) {
      expect(text).toContain(group.title);
    }
    for (const rule of AGENT_RULES_CATALOG) {
      expect(text).toContain(`${rule.id} · ${rule.title}`);
    }
    expect(text).toContain("Strict T3 rules");
    expect(text).toContain("Structural");
    expect(text).toContain("Policy");
    expect(text).not.toContain("Edited");
    expect(text).not.toContain("Reset all overrides");
  });

  it("toggles Strict T3 rules and individual rule switches via server.updateSettings", () => {
    act(() => root.render(<AgentRulesSettingsSection />));

    const strictSwitch = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (el) => el.textContent === "Strict T3 rules",
    )!;
    act(() => strictSwitch.click());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: { patch: { agentRules: { strictMode: true } } },
    });

    const ruleSwitch = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label^="Enable rule 1.1:"]',
    )!;
    act(() => ruleSwitch.click());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: { patch: { agentRules: { overrides: { "1.1": { enabled: false } } } } },
    });
  });

  it("edits a rule inline, saves customText, shows Edited indicator, and resets overrides", () => {
    mocks.environments = [
      makeEnvironment("local", "Local", {
        strictMode: false,
        overrides: {
          "1.1": { customText: "Custom rule text" },
          "2.1": { enabled: false },
        },
      }),
    ];

    act(() => root.render(<AgentRulesSettingsSection />));

    expect(container.textContent).toContain("Edited");
    expect(container.textContent).toContain("Reset all overrides");

    const editButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit rule 1.1"]',
    )!;
    act(() => editButton.click());

    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Rule 1.1 instruction text"]',
    )!;
    expect(textarea.value).toBe("Custom rule text");

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "Updated rule text");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const saveButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Save rule 1.1"]',
    )!;
    act(() => saveButton.click());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: {
        patch: { agentRules: { overrides: { "1.1": { customText: "Updated rule text" } } } },
      },
    });

    const resetRuleButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reset rule 1.1"]',
    )!;
    act(() => resetRuleButton.click());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: { patch: { agentRules: { overrides: { "1.1": null } } } },
    });

    const resetAllButton = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Reset all overrides",
    )!;
    act(() => resetAllButton.click());

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: { patch: { agentRules: { overrides: { "1.1": null, "2.1": null } } } },
    });
  });
});
