export type ProcessLivenessVerdict = "live" | "exited" | "unverifiable";

/**
 * Three-valued process liveness probe (never collapses uncertain errors into `"exited"`).
 */
export function probeProcessLiveness(pid: number): ProcessLivenessVerdict {
  if (!Number.isInteger(pid) || pid <= 0) {
    return "unverifiable";
  }
  try {
    process.kill(pid, 0);
    return "live";
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
    if (code === "ESRCH") {
      return "exited";
    }
    if (code === "EPERM") {
      return "live";
    }
    return "unverifiable";
  }
}
