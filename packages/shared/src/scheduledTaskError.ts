export const ARCHIVED_THREAD_SCHEDULED_TASK_ERROR =
  "That thread is archived. Unarchive it or pick another destination.";
export const MISSING_THREAD_SCHEDULED_TASK_ERROR = "That thread no longer exists.";

const RAW_ARCHIVED_THREAD_ERROR_RE = /^Thread \S+ is archived and cannot receive messages\.$/;
const RAW_MISSING_THREAD_ERROR_RE = /^Thread \S+ was not found in project \S+\.$/;
const LEGACY_AUTO_DISABLED_RE =
  /^\[auto-disabled\]\s*(?:Auto-disabled after (\d+) consecutive failures(?:\s*\(limit:\s*\d+\))?\.?|(Paused after \d+ consecutive failures\b.*))$/i;
const AUTO_DISABLED_PREFIX_RE =
  /^(?:\[auto-disabled\]\s*|Paused after \d+ consecutive failures\b)/i;
const MAX_LAST_ERROR_SUMMARY_CHARS = 240;

export function isAutoDisabledScheduledTaskError(error: string | null | undefined): boolean {
  if (!error) return false;
  return AUTO_DISABLED_PREFIX_RE.test(error.trim());
}

export function formatScheduledTaskError(error: string): string {
  const trimmed = error.trim();
  if (RAW_ARCHIVED_THREAD_ERROR_RE.test(trimmed)) {
    return ARCHIVED_THREAD_SCHEDULED_TASK_ERROR;
  }
  if (RAW_MISSING_THREAD_ERROR_RE.test(trimmed)) {
    return MISSING_THREAD_SCHEDULED_TASK_ERROR;
  }
  const legacyMatch = LEGACY_AUTO_DISABLED_RE.exec(trimmed);
  if (legacyMatch !== null) {
    if (legacyMatch[1] !== undefined) {
      return `Paused after ${legacyMatch[1]} consecutive failures.`;
    }
    if (legacyMatch[2] !== undefined) {
      return legacyMatch[2];
    }
  }
  if (trimmed.startsWith("[auto-disabled]")) {
    return trimmed.replace(/^\[auto-disabled\]\s*/, "");
  }
  return error;
}

export function formatAutoDisabledScheduledTaskError(
  consecutiveFailures: number,
  lastError?: string | null,
): string {
  const prefix = `Paused after ${consecutiveFailures} consecutive failures.`;
  if (!lastError) return prefix;
  const cleaned = formatScheduledTaskError(lastError).trim();
  if (cleaned.length === 0 || isAutoDisabledScheduledTaskError(cleaned)) {
    return prefix;
  }
  const summary =
    cleaned.length <= MAX_LAST_ERROR_SUMMARY_CHARS
      ? cleaned
      : `${cleaned.slice(0, MAX_LAST_ERROR_SUMMARY_CHARS - 1).trimEnd()}…`;
  return `${prefix} Last error: ${summary}`;
}
