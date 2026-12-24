/* oxlint-disable effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- plain callbacks both mobile clients run outside an Effect runtime */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// When the mobile clients ask for a rating, and when they offer a newer mncode app.

export type StorePlatform = "ios" | "android";

const MNCODE_SITE = "https://mneves75.github.io/mncode/";

/** mncode's phone app has no store listing, so its install steps stand in for a store page. */
export const STORE_PAGE_URL = `${MNCODE_SITE}#acesso-remoto`;

/** Rating sheets need a listing: a build signed for development shows one that cannot be sent. */
export const HAS_STORE_LISTING: boolean = false;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DottedVersion = Schema.String.check(Schema.isPattern(/^\d+(\.\d+)*$/));

/** Keyed by app id: the clients have their own versions, and an unlisted build is offered nothing. */
const decodeFile = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));
const decodeRelease = Schema.decodeUnknownOption(
  Schema.Struct({
    version: DottedVersion,
    /** An iOS version, or an Android API level. */
    minimumOsVersion: DottedVersion,
  }),
);

/** Compares dotted versions by number; a missing part counts as zero. */
function isNewerVersion(version: string, than: string): boolean {
  const left = version.split(".").map(Number);
  const right = than.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

interface UpdatableDevice {
  readonly appId: string;
  readonly appVersion: string;
  readonly osVersion: string;
}

/** The version worth offering from the site's release file, or null. */
export function mobileAppUpdate(file: unknown, device: UpdatableDevice): string | null {
  // Decoded alone, so one client's broken entry does not hide the other's update.
  const release = Option.getOrNull(
    decodeRelease(Option.getOrNull(decodeFile(file))?.[device.appId]),
  );
  if (
    release === null ||
    !isNewerVersion(release.version, device.appVersion) ||
    isNewerVersion(release.minimumOsVersion, device.osVersion)
  ) {
    return null;
  }
  return release.version;
}

/** Reads the newest version from `mobile/<platform>.json` on the mncode site (branch `gh-pages`). */
export async function fetchMobileAppUpdate(
  platform: StorePlatform,
  device: UpdatableDevice,
): Promise<string | null> {
  const response = await fetch(`${MNCODE_SITE}mobile/${platform}.json`);
  if (!response.ok) throw new Error(`Mobile release lookup failed with ${response.status}.`);
  return mobileAppUpdate(await response.json(), device);
}

/** Wraps `check` so launches and foregrounds can all call it; it runs once an hour, or after a failure. */
export function createHourlyCheck(check: () => Promise<void>): () => void {
  let checkedAt = Number.NEGATIVE_INFINITY;
  return () => {
    const now = Date.now();
    if (now - checkedAt < HOUR_MS) return;
    checkedAt = now;
    check().catch(() => {
      checkedAt = Number.NEGATIVE_INFINITY;
    });
  };
}

export const ReviewPromptHistory = Schema.Struct({
  startedAt: Schema.Number,
  /** Ids of finished runs read on this device, kept only until there are enough to ask. */
  finishedRunIds: Schema.Array(Schema.String),
  askedAt: Schema.NullOr(Schema.Number),
});
export type ReviewPromptHistory = typeof ReviewPromptHistory.Type;

const REVIEW_AFTER_DAYS = 7;
const REVIEW_AFTER_FINISHED_RUNS = 10;
const REVIEW_AGAIN_AFTER_DAYS = 120;
/** Lets the list settle after the thread closes. */
const REVIEW_DELAY_MS = 1_000;

function isReviewDue(history: ReviewPromptHistory, now: number): boolean {
  return (
    history.finishedRunIds.length >= REVIEW_AFTER_FINISHED_RUNS &&
    now - history.startedAt >= REVIEW_AFTER_DAYS * DAY_MS &&
    (history.askedAt === null || now - history.askedAt >= REVIEW_AGAIN_AFTER_DAYS * DAY_MS)
  );
}

/**
 * Asks for a rating when the user returns to the thread list from a run that finished well. The
 * stores decide whether their sheet appears and do not say, so an ask counts either way.
 */
export function createReviewPrompt(options: {
  readonly enabled: boolean;
  /** Undefined until the device's preferences load; null before the first counted run. */
  readonly load: () => ReviewPromptHistory | null | undefined;
  readonly save: (history: ReviewPromptHistory) => void;
  readonly requestReview: () => Promise<void>;
}) {
  let endedWell = false;
  return {
    /** The thread on screen; called again as its latest run changes. */
    threadShown: (latestRun: { readonly runId: string; readonly status: string } | null): void => {
      if (!options.enabled) return;
      endedWell = latestRun?.status === "completed";
      const saved = options.load();
      if (latestRun?.status !== "completed" || saved === undefined) return;
      const history = saved ?? { startedAt: Date.now(), finishedRunIds: [], askedAt: null };
      const { finishedRunIds } = history;
      if (
        finishedRunIds.length >= REVIEW_AFTER_FINISHED_RUNS ||
        finishedRunIds.includes(latestRun.runId)
      ) {
        return;
      }
      options.save({ ...history, finishedRunIds: [...finishedRunIds, latestRun.runId] });
    },
    /** Returns a cancel for when the list is covered again before the ask. */
    threadListShown: (): (() => void) | undefined => {
      const history = options.load();
      if (!endedWell || !history) return;
      endedWell = false;
      if (!isReviewDue(history, Date.now())) return;
      const timer = setTimeout(() => {
        options.save({ ...history, askedAt: Date.now() });
        options.requestReview().catch(() => undefined);
      }, REVIEW_DELAY_MS);
      return () => clearTimeout(timer);
    },
  };
}
