export interface SecurityAuditEvent {
  readonly action: string;
  readonly outcome: "allow" | "deny" | "error";
  readonly status?: number;
  readonly userId?: string | null;
  readonly emailHashPrefix?: string | null;
  readonly environmentId?: string | null;
  readonly clientId?: string | null;
  readonly route?: string | null;
  readonly reason?: string | null;
}

export function emitSecurityAuditEvent(event: SecurityAuditEvent): void {
  const payload = {
    event: "openconnect.security",
    ts: new Date().toISOString(),
    action: event.action,
    outcome: event.outcome,
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.userId ? { userId: event.userId } : {}),
    ...(event.emailHashPrefix ? { emailHashPrefix: event.emailHashPrefix.slice(0, 12) } : {}),
    ...(event.environmentId ? { environmentId: event.environmentId } : {}),
    ...(event.clientId ? { clientId: event.clientId } : {}),
    ...(event.route ? { route: event.route } : {}),
    ...(event.reason ? { reason: event.reason } : {}),
  };
  // oxlint-disable-next-line effecttsgo/global-console -- Standalone Cloudflare Worker omits Effect runtime; emits redacted JSON to Workers Observability.
  console.log(JSON.stringify(payload));
}
