import type { T3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

/**
 * All a captain can call: what it takes to talk to the user and to run threads. Whatever is
 * missing here is for its threads to do.
 */
export const CAPTAIN_TOOLS: ReadonlySet<string> = new Set<T3McpToolId>([
  "message_user",
  "user_status_update",
  "request_secret",
  "delegate_task",
  "task_status",
  "task_cancel",
  "orchestrator_capabilities",
  "mn_thread_list",
  "mn_thread_read",
  "mn_thread_send",
  "mn_thread_interrupt",
  "mn_captain_thread",
  "mn_pending_request",
  // Its threads may not watch: mncode has the parent do it, and the captain passes the news on.
  "watch_pull_request",
  "unwatch_pull_request",
  "mn_project_list",
  "mn_environment_links",
  "mn_environment_link",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  // Answers a request for structured output, which only the thread that got it can.
  "mn_submit_output",
]);

export const CAPTAIN_TOOL_REFUSAL =
  "Captains cannot use this tool; delegate the work with `delegate_task` or `mn_thread_send` instead.";
