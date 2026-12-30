interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

const MAX_BUCKETS = 4_096;
const buckets = new Map<string, RateLimitBucket>();

function pruneBuckets(nowMs: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAtMs <= nowMs) {
      buckets.delete(key);
    }
  }
  while (buckets.size >= MAX_BUCKETS) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) break;
    buckets.delete(oldestKey);
  }
}

export function clientIpFromRequest(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  return "unknown";
}

export function checkRateLimit(input: {
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly nowMs?: number;
}): RateLimitResult {
  const nowMs = input.nowMs ?? Date.now();
  const existing = buckets.get(input.key);
  if (!existing || existing.resetAtMs <= nowMs) {
    if (buckets.size >= MAX_BUCKETS) pruneBuckets(nowMs);
    buckets.set(input.key, { count: 1, resetAtMs: nowMs + input.windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (existing.count >= input.limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1_000));
    return { allowed: false, retryAfterSeconds };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function rateLimitExceededResponse(retryAfterSeconds: number): Response {
  return Response.json(
    { error: "rate_limited", retry_after: retryAfterSeconds },
    {
      status: 429,
      headers: {
        "retry-after": String(retryAfterSeconds),
        "cache-control": "no-store",
      },
    },
  );
}

export function resetRateLimitBucketsForTest(): void {
  buckets.clear();
}
