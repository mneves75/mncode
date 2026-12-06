import { createFileRoute } from "@tanstack/react-router";

import { AgentRulesSettingsPanel } from "../components/settings/AgentRulesSettingsPanel";

export const Route = createFileRoute("/_chat/settings/agent-rules")({
  component: AgentRulesSettingsPanel,
});
