import { inApp } from "../appstore/mealbotStore";
import { MAX_TIMER_SECONDS, secondsUntil } from "../components/recipe/cookMode.utils";
import type { CookTimer } from "./CookTimerContext";

// Where the cooking timers outlive their page: a reload, and in the app iOS
// ending it in the background. A browser tab keeps its own, so two tabs never
// ring for one timer. The app has one page and can be ended as a whole, which
// would empty sessionStorage.
//
// ponytail: a duplicated tab starts with a copy of them and rings as well.

const KEY = "mealbot_timers";
const store = () => (inApp() ? window.localStorage : window.sessionStorage);

/** How long after its end a timer may still ring, and after its pause come
 *  back. Dinner paused in the evening is not there the next day. */
const ENDED_MS = 3600_000;
const PAUSED_MS = 12 * 3600_000;

/**
 * The timers of `owner` as text, or null for none. Without the seconds left of
 * a running one, so the text changes when a timer does and not on every tick.
 */
export function packTimers(owner: number | null, timers: CookTimer[]): string | null {
  if (timers.length === 0) return null;
  return JSON.stringify({ owner, timers: timers.map((t) => (t.running ? { ...t, remaining: undefined } : t)) });
}

export function saveTimers(packed: string | null): void {
  try {
    // First, so that a full storage is left with nothing and not with a timer
    // that has since been paused or dismissed.
    store().removeItem(KEY);
    if (packed !== null) store().setItem(KEY, packed);
  } catch {
    // Blocked or full. The timers run as ever, only a reload ends them.
  }
}

const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && value >= min && value <= max;

/** A stored timer, with what follows from the rest worked out again. Throws
 *  when it is not one: anything can be in there. */
function unpackTimer(value: unknown): CookTimer {
  const t = Object(value) as Partial<Record<keyof CookTimer, unknown>>;
  const { id, label, total, remaining, endsAt, stoppedAt, reopenKey } = t;
  // Not only `total` from now: the phone's clock may have been corrected.
  const latest = Date.now() + MAX_TIMER_SECONDS * 1000;
  if (
    within(id, 1, 2 ** 31 - 1) &&
    Number.isInteger(id) &&
    typeof label === "string" &&
    within(total, 1, MAX_TIMER_SECONDS) &&
    (reopenKey === undefined || typeof reopenKey === "string")
  ) {
    const timer = { id, label, total, reopenKey, heard: t.heard === true };
    // One that ended meanwhile is finished by the provider's first sync.
    if (within(endsAt, 0, latest)) {
      return { ...timer, remaining: secondsUntil(endsAt), endsAt, running: true, finished: false };
    }
    if (endsAt === null && within(remaining, 0, total) && within(stoppedAt, 0, latest)) {
      return { ...timer, remaining, endsAt, stoppedAt, running: false, finished: remaining === 0 };
    }
  }
  throw new TypeError("Not a cooking timer");
}

/** The timers `owner` left on an earlier page, without the old ones. None when
 *  the store is blocked, holds something else or belongs to another account. */
export function loadTimers(owner: number | null): CookTimer[] {
  try {
    const stored = JSON.parse(store().getItem(KEY) ?? "null") as { owner?: unknown; timers?: unknown } | null;
    if (stored?.owner !== owner || !Array.isArray(stored.timers)) return [];
    const timers = stored.timers.map(unpackTimer);
    if (new Set(timers.map((t) => t.id)).size < timers.length) return [];
    return timers.filter((t) => {
      const paused = !t.running && !t.finished;
      return Date.now() - (t.endsAt ?? t.stoppedAt ?? 0) <= (paused ? PAUSED_MS : ENDED_MS);
    });
  } catch {
    return [];
  }
}
