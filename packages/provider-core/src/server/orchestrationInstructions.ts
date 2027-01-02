// oxlint-disable-next-line effecttsgo/node-builtin-import -- prompts are wrapped synchronously; Crypto.digest is effectful.
import * as NodeCrypto from "node:crypto";
import {
  type AgentRulesSettings,
  DEFAULT_AGENT_RULES_SETTINGS,
  chunkSectionsByUtf8Bytes,
  getResolvedAgentRuleText,
  sanitizeAcpRuleText,
} from "@t3tools/contracts/agentRules";
import type { ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import type { McpToolExposureMode } from "./mcpSession.ts";
import { AGENT_FEEDBACK_INSTRUCTIONS } from "./runtimeInstructions.ts";

const THEME_ROUTING = `- A user who asks by name to restyle T3 Code itself means the app they run: \`mn_theme_read\`, then \`mn_theme_set\`. One who says they are working on T3 Code's source, or on a project's own styles, wants a file edit.
`;
const T3_CODE_DEVICE_TOOLS = ["device_list", "device_open", "device_screenshot", "device_close"];

function rule1_1Text(
  nativeSubagents: boolean,
  agentRules?: AgentRulesSettings,
): string | undefined {
  const resolved = getResolvedAgentRuleText("1.1", agentRules);
  if (resolved === undefined) return undefined;
  if (nativeSubagents) return resolved;
  // When nativeSubagents is false and the user hasn't customized 1.1, tell the model to use delegate_task.
  if (agentRules?.overrides["1.1"]?.customText !== undefined) return resolved;
  return '- Use `delegate_task` for subagents, including when the child uses your provider and model. Set `isolation:"worktree"` for a separate checkout.';
}

// Without it Haiku wrote WidgetKit code into an empty project. Only servers with the
// `home_widgets` feature flag serve `mn_widget_set`, so only they carry it.
const WIDGET_ROUTING = `- A widget for the user's own phone Home Screen: \`mn_widget_set\`, never widget code. Code only for a widget their project's app ships.
`;

export interface T3CodeOrchestrationOptions {
  readonly themeRouting?: boolean;
  readonly widgetRouting?: boolean;
}

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const t3CodeOrchestrationSections = (
  nativeSubagents = true,
  agentRulesOrOptions:
    | AgentRulesSettings
    | T3CodeOrchestrationOptions = DEFAULT_AGENT_RULES_SETTINGS,
  explicitOptions: T3CodeOrchestrationOptions = {},
): ReadonlyArray<string> => {
  const isRules = "overrides" in agentRulesOrOptions;
  const agentRules = isRules ? agentRulesOrOptions : DEFAULT_AGENT_RULES_SETTINGS;
  const { themeRouting = false, widgetRouting = false } = isRules
    ? explicitOptions
    : agentRulesOrOptions;
  const part1Bullets = [
    rule1_1Text(nativeSubagents, agentRules),
    getResolvedAgentRuleText("1.2", agentRules),
    getResolvedAgentRuleText("1.3", agentRules),
    getResolvedAgentRuleText("1.8", agentRules),
  ].filter((line): line is string => line !== undefined);

  const part2Bullets = [
    getResolvedAgentRuleText("1.4", agentRules),
    getResolvedAgentRuleText("1.5", agentRules),
    getResolvedAgentRuleText("1.6", agentRules),
    widgetRouting ? WIDGET_ROUTING.trim() : undefined,
    themeRouting ? THEME_ROUTING.trim() : undefined,
    getResolvedAgentRuleText("1.7", agentRules),
  ].filter((line): line is string => line !== undefined);

  const visualsBullets = [
    getResolvedAgentRuleText("2.1", agentRules),
    getResolvedAgentRuleText("2.2", agentRules),
  ].filter((line): line is string => line !== undefined);

  const sections: Array<string> = [];
  if (part1Bullets.length > 0) {
    sections.push(
      `## ${agentRules.strictMode ? "T3 Code" : "mncode"} orchestration\n\nOrdinary coding tasks need no T3 tools.\n\n${part1Bullets.join("\n")}`,
    );
  }
  if (part2Bullets.length > 0) {
    sections.push(part2Bullets.join("\n"));
  }
  if (visualsBullets.length > 0) {
    sections.push(`### Visuals and preview\n\n${visualsBullets.join("\n")}`);
  }
  return chunkSectionsByUtf8Bytes(sections, 3_800);
};

export function buildOrchestrationInstructions(
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
  nativeSubagents = true,
  options: T3CodeOrchestrationOptions = {},
): string {
  const sections = t3CodeOrchestrationSections(nativeSubagents, agentRules, options);
  return sections.length === 0 ? "" : `\n\n${sections.join("\n\n")}\n`;
}

function buildLeanOrchestrationInstructions(
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
  nativeSubagents = true,
): string {
  const sections = t3CodeOrchestrationSections(nativeSubagents, agentRules).filter(
    (section) => !section.startsWith("### Visuals"),
  );
  return sections.length === 0 ? "" : `\n\n${sections.join("\n\n")}\n`;
}

export function buildBrowserToolInstructions(
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
): string {
  const text = getResolvedAgentRuleText("2.3", agentRules);
  return text === undefined ? "" : `\n\n${text}\n`;
}

export function buildDeviceToolInstructions(
  loadTools = "",
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
): string {
  const text = getResolvedAgentRuleText("3.1", agentRules);
  if (text === undefined) return "";
  if (loadTools.length === 0) return text;
  const firstNewline = text.indexOf("\n\n");
  if (firstNewline === -1) return `${text}${loadTools}`;
  return `${text.slice(0, firstNewline)}\n\n${text.slice(firstNewline + 2)}${loadTools}`;
}

export function buildDeviceToolInstructionsWithToolSearch(
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
): string {
  return buildDeviceToolInstructions(
    ` Load them with ToolSearch \`select:${T3_CODE_DEVICE_TOOLS.map((tool) => `mcp__mncode__${tool}`).join(",")}\`.`,
    agentRules,
  );
}

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = buildBrowserToolInstructions(
  DEFAULT_AGENT_RULES_SETTINGS,
);

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = buildOrchestrationInstructions(
  DEFAULT_AGENT_RULES_SETTINGS,
);

/** The lean tool profile has no HTML render or preview tools, so it skips the visuals section. */
export const T3_CODE_LEAN_ORCHESTRATION_INSTRUCTIONS = buildLeanOrchestrationInstructions(
  DEFAULT_AGENT_RULES_SETTINGS,
);

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = buildDeviceToolInstructions(
  "",
  DEFAULT_AGENT_RULES_SETTINGS,
);

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH =
  buildDeviceToolInstructionsWithToolSearch(DEFAULT_AGENT_RULES_SETTINGS);

function buildAcpModeInstructions(
  interactionMode: ProviderInteractionMode,
  agentRules: AgentRulesSettings,
): string | undefined {
  const resolved = getResolvedAgentRuleText("4.1", agentRules);
  if (resolved === undefined) return undefined;
  const label = agentRules.strictMode ? "T3 Code" : "mncode";
  if (interactionMode === "plan") {
    return `## ${label} interaction mode: Plan\n\nInvestigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until ${label} supplies a different interaction-mode instruction.`;
  }
  return `## ${label} interaction mode: Default\n\n${resolved}`;
}

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly toolExposure?: McpToolExposureMode | undefined;
  readonly agentRules?: AgentRulesSettings | undefined;
}

function sameAgentRules(
  a: AgentRulesSettings | undefined,
  b: AgentRulesSettings | undefined,
): boolean {
  if (a === b) return true;
  return (
    JSON.stringify(a ?? DEFAULT_AGENT_RULES_SETTINGS) ===
    JSON.stringify(b ?? DEFAULT_AGENT_RULES_SETTINGS)
  );
}

export function t3AcpInstructions(state: T3AcpInstructionState): string {
  const rules = state.agentRules ?? DEFAULT_AGENT_RULES_SETTINGS;
  const modeSection = buildAcpModeInstructions(state.interactionMode, rules);
  const browserSection = state.hasBrowserTools ? buildBrowserToolInstructions(rules).trim() : "";
  const deviceSection = state.hasDeviceTools ? buildDeviceToolInstructions("", rules).trim() : "";
  const orchSection = buildOrchestrationInstructions(rules).trim();
  const deferredSection =
    state.toolExposure === "deferred-proxy" ? (getResolvedAgentRuleText("4.3", rules) ?? "") : "";
  const fallbackSection = getResolvedAgentRuleText("4.2", rules) ?? "";

  return [
    modeSection,
    ...(state.hasT3Mcp
      ? [browserSection, deviceSection, orchSection, deferredSection, fallbackSection]
      : []),
  ]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .map((part) => sanitizeAcpRuleText(part.trim()))
    .join("\n\n");
}

const T3_REQUEST_OPEN = "<user_request>\n";
const T3_REQUEST_CLOSE = "\n</user_request>\n\n<t3_code_instructions>\n";
const T3_INSTRUCTIONS_CLOSE = "\n</t3_code_instructions>";

/**
 * Ends the guidance with its digest. Replay can then tell T3's block from one a user pasted and
 * edited, also after an update changes the guidance.
 */
const signed = (guidance: string) =>
  `${guidance}\n\n[T3 Code ${NodeCrypto.createHash("sha256").update(guidance).digest("hex").slice(0, 16)}]`;

/**
 * ACP lacks system/developer fields; inject context on first prompt and tool/mode changes.
 * The request goes first: Antigravity's compaction keeps only the start of each user message.
 */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string {
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasT3Mcp === input.state.hasT3Mcp &&
    input.previousState.hasDeviceTools === input.state.hasDeviceTools &&
    input.previousState.hasBrowserTools === input.state.hasBrowserTools &&
    input.previousState.toolExposure === input.state.toolExposure &&
    sameAgentRules(input.previousState.agentRules, input.state.agentRules)
  ) {
    return input.prompt;
  }
  const instructions = t3AcpInstructions(input.state);
  if (instructions.length === 0) return input.prompt;
  return `${T3_REQUEST_OPEN}${input.prompt}${T3_REQUEST_CLOSE}${signed(instructions)}${T3_INSTRUCTIONS_CLOSE}`;
}

const T3_PROMPT_START = /^<(?:user_request|t3_code(?:_orchestration)?_instructions)>/;
// Instructions-first: Cursor's envelope, and ACP conversations from before the request went first.
const T3_PROMPT_INSTRUCTIONS_ENVELOPE =
  /^<t3_code(?:_orchestration)?_instructions>[\s\S]*?<\/t3_code(?:_orchestration)?_instructions>\s*<user_request>(?:\r?\n([\s\S]*)\r?\n|([\s\S]*))<\/user_request>(?=\s*$|\s*<runtime_info>)/d;
const T3_RUNTIME_STARTS = [
  "<runtime_info>In case you're asked: you are running in mncode",
  "<runtime_info>In case you're asked: you are running in T3 Code",
] as const;
const FEEDBACK_LINES = Object.values(AGENT_FEEDBACK_INSTRUCTIONS).filter((line) => line !== "");

/** Skips an optional `open...close` section; indexOf keeps the scan linear. */
const skipSection = (text: string, open: string, close: string): string | null => {
  if (!text.startsWith(open)) return text;
  const end = text.indexOf(close, open.length);
  return end === -1 ? null : text.slice(end + close.length).trimStart();
};

/** Whether `text` is exactly a buildRuntimeInstructions block; a quoted one with more text after is not. */
function isT3RuntimeBlock(text: string): boolean {
  if (!T3_RUNTIME_STARTS.some((prefix) => text.startsWith(prefix))) return false;
  const infoEnd = text.indexOf("</runtime_info>");
  if (infoEnd === -1 || /[\r\n]/.test(text.slice(0, infoEnd))) return false;
  const rest = skipSection(
    text.slice(infoEnd + "</runtime_info>".length).trimStart(),
    "<pull_request_linking>",
    "</pull_request_linking>",
  );
  if (rest === null) return false;
  const feedback = FEEDBACK_LINES.find((line) => rest.startsWith(line)) ?? "";
  return (
    skipSection(
      rest.slice(feedback.length).trimStart(),
      "<workspace_folders>",
      "</workspace_folders>",
    ) === ""
  );
}

/** The request in T3's request-first envelope; the last close wins because a request can quote an envelope. */
function requestFirstRange(text: string): readonly [start: number, end: number] | undefined {
  if (!text.startsWith(T3_REQUEST_OPEN)) return undefined;
  const end = text.lastIndexOf(T3_REQUEST_CLOSE);
  if (end < T3_REQUEST_OPEN.length) return undefined;
  const block = text.slice(end + T3_REQUEST_CLOSE.length);
  const blockEnd = block.indexOf(T3_INSTRUCTIONS_CLOSE);
  if (blockEnd === -1) return undefined;
  const guidanceEnd = block.lastIndexOf("\n\n[T3 Code ", blockEnd);
  if (guidanceEnd === -1 || block.slice(0, blockEnd) !== signed(block.slice(0, guidanceEnd))) {
    return undefined;
  }
  const rest = block.slice(blockEnd + T3_INSTRUCTIONS_CLOSE.length).trimStart();
  return rest === "" || isT3RuntimeBlock(rest) ? [T3_REQUEST_OPEN.length, end] : undefined;
}

/** The display cut can split the envelope or a trailing runtime block. */
export function mayContainT3PromptInstructions(text: string): boolean {
  return T3_PROMPT_START.test(text) || T3_RUNTIME_STARTS.some((prefix) => text.includes(prefix));
}

/** Where the user's text ends before a trailing runtime block, or -1 when the text ends otherwise. */
function t3RuntimeSuffixStart(text: string): number {
  const start = Math.max(...T3_RUNTIME_STARTS.map((prefix) => text.lastIndexOf(prefix)));
  if (start === -1 || !isT3RuntimeBlock(text.slice(start))) return -1;
  return text.slice(0, start).replace(/(?:^\s+|\r?\n)$/, "").length;
}

/** Where the user's own text sits in an echoed or replayed prompt; all of `text` when mncode added nothing. */
export function t3UserTextRange(text: string): readonly [start: number, end: number] {
  const requestFirst = requestFirstRange(text);
  if (requestFirst !== undefined) return requestFirst;
  const instructionsFirst = T3_PROMPT_INSTRUCTIONS_ENVELOPE.exec(text)?.indices;
  const instructionsFirstRequest = instructionsFirst?.[1] ?? instructionsFirst?.[2];
  if (instructionsFirstRequest !== undefined) return instructionsFirstRequest;
  // ACP can append changed runtime instructions to a plain follow-up without a separator.
  const end = t3RuntimeSuffixStart(text);
  return end === -1 ? [0, text.length] : [0, end];
}

/** Unwraps T3's prompt envelope and drops its runtime block when a provider echoes or replays a user prompt. */
export function stripT3PromptInstructions(text: string): string {
  return text.slice(...t3UserTextRange(text));
}

const orchestrationInstructions = (
  hasDeviceTools: boolean,
  hasBrowserTools: boolean,
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
  nativeSubagents = true,
) => {
  const orch = buildOrchestrationInstructions(agentRules, nativeSubagents);
  const browser = hasBrowserTools ? buildBrowserToolInstructions(agentRules).trim() : "";
  const dev = hasDeviceTools ? buildDeviceToolInstructions("", agentRules).trim() : "";
  return [orch, browser ? `\n${browser}\n` : "", dev ? `\n${dev}\n` : ""].join("");
};

function prependT3OrchestrationInstructions(prompt: string, instructions: string): string {
  return `<t3_code_orchestration_instructions>${sanitizeAcpRuleText(instructions.trim())}</t3_code_orchestration_instructions>\n\n<user_request>\n${prompt}\n</user_request>`;
}

interface T3OrchestrationDelivery {
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  /** Matches the advertised lean MCP catalog, which omits visual/browser tools. */
  readonly leanTools?: boolean;
  readonly hasBrowserTools?: boolean;
  readonly orchestrationDelivered: boolean;
  readonly deviceInstructionsDelivered: boolean;
  readonly browserInstructionsDelivered?: boolean;
  /** False sends every subagent through `delegate_task`, for providers whose own block the turn. */
  readonly nativeSubagents?: boolean;
  /** Guidance for this provider's own tools, sent until `providerInstructionsDelivered`. */
  readonly providerInstructions?: string;
  readonly providerInstructionsDelivered?: boolean;
  readonly agentRules?: AgentRulesSettings | undefined;
}

/** The instructions a conversation still lacks; empty when it has them all or has no T3 tools. */
export function t3PendingOrchestrationInstructions(input: T3OrchestrationDelivery): string {
  if (!input.hasT3Mcp) return "";
  const rules = input.agentRules ?? DEFAULT_AGENT_RULES_SETTINGS;
  const hasBrowserTools = !input.leanTools && input.hasBrowserTools === true;
  const nativeSubagents = input.nativeSubagents ?? true;
  return [
    !input.orchestrationDelivered
      ? input.leanTools
        ? buildLeanOrchestrationInstructions(rules, nativeSubagents)
        : orchestrationInstructions(input.hasDeviceTools, hasBrowserTools, rules, nativeSubagents)
      : [
          hasBrowserTools && input.browserInstructionsDelivered !== true
            ? buildBrowserToolInstructions(rules).trim()
            : undefined,
          !input.leanTools && input.hasDeviceTools && !input.deviceInstructionsDelivered
            ? buildDeviceToolInstructions("", rules)
            : undefined,
        ]
          .filter((part): part is string => part !== undefined && part.trim().length > 0)
          .join("\n\n"),
    input.providerInstructionsDelivered === true ? undefined : input.providerInstructions,
  ]
    .flatMap((part) => (part === undefined || part.trim().length === 0 ? [] : [part.trim()]))
    .join("\n\n");
}

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function t3OrchestrationPrompt(
  input: T3OrchestrationDelivery & { readonly prompt: string },
): string {
  const instructions = t3PendingOrchestrationInstructions(input);
  return instructions.length === 0
    ? input.prompt
    : prependT3OrchestrationInstructions(input.prompt, instructions);
}

export function t3OrchestrationSystemPrompt(
  hasT3Mcp: boolean,
  hasDeviceTools: boolean,
  hasBrowserTools = false,
  agentRules: AgentRulesSettings = DEFAULT_AGENT_RULES_SETTINGS,
): string | undefined {
  if (!hasT3Mcp) return undefined;
  const text = orchestrationInstructions(hasDeviceTools, hasBrowserTools, agentRules).trim();
  return text.length > 0 ? text : undefined;
}
