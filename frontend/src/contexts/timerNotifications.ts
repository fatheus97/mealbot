import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import type { LocalNotificationSchema } from "@capacitor/local-notifications";
import { getI18n, useI18n } from "../i18n";
import type { I18n } from "../i18n";
import type { CookTimer } from "./CookTimerContext";

// A cooking timer that rings on a locked phone: the site's half. JavaScript
// stops when the phone locks, so the app (mobile/) hands the end of every
// running timer to the phone as a local notification. In a browser, and in an
// app built before it carried the plugin, nothing here calls anything.

/** mobile/meal-timer: alarms of iOS 26 and later, which ring on silent and in a
 *  Focus mode too. A notification does not. */
interface MealTimerPlugin {
  /** Makes the phone's alarms match `timers`. One in `keep` stays as it is, every other one goes. */
  setAlarms(options: {
    timers: { id: number; at: number; title: string; stop: string; open: string }[];
    keep: number[];
  }): Promise<{ allowed: boolean; refused?: boolean }>;
}
const MealTimer = registerPlugin<MealTimerPlugin>("MealTimer");

/**
 * Both questions are needed. The package registers a web implementation, so
 * isPluginAvailable alone says yes in every browser.
 */
export function canNotify(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("LocalNotifications");
}

/** Why timers will not ring on time on a locked phone: the app may not send
 *  notifications, or (Android) may not set an alarm to the minute, or (iPhone) may
 *  not set one at all, so a phone on silent or in a Focus mode can stay quiet. */
export type LockProblem = "silent" | "late" | "quiet" | null;

/** The phone may show our notifications. Known from the first timer on. */
let allowed = false;

/** Android: it has taken the timers over, and it rings on time. */
let handedOver = false;

/**
 * On a page nobody sees, the phone rings instead of it. iOS has the timers all
 * the time and soon stops the page. Android lets the page run and gets the
 * timers only then: when that failed, or it may be late, the page rings too.
 */
export function phoneRings(): boolean {
  return document.hidden && (Capacitor.getPlatform() === "android" ? handedOver : allowed);
}

/** Android's own page of settings, for this app: its switch for exact alarms. */
export function openExactAlarmSetting(): void {
  LocalNotifications.changeExactNotificationSetting().catch((err: unknown) =>
    console.warn("Exact alarm setting not opened", err),
  );
}

/** 5400 as "1 hr 30 min", in the app's language. */
function duration(seconds: number, locale: string): string {
  const parts = [
    ["hour", Math.floor(seconds / 3600)],
    ["minute", Math.floor(seconds / 60) % 60],
    ["second", seconds % 60],
  ] as const;
  return parts
    .filter(([, n]) => n > 0)
    .map(([unit, n]) => new Intl.NumberFormat(locale, { style: "unit", unit }).format(n))
    .join(" ");
}

/** "10 min timer is done", for the phone's notification and the browser's. */
export function finishedTitle({ total }: CookTimer, { t, locale }: I18n): string {
  return t("cook.notificationTitle", { duration: duration(total, locale) });
}

const CHANNEL = "timers";

/** What the phone has to have on its list. Only the timer and the meal's name:
 *  it can be read on the lock screen by anyone. */
function wantedFor(timers: CookTimer[], i18n: I18n): LocalNotificationSchema[] {
  return timers.flatMap((timer) =>
    timer.running && timer.endsAt != null && timer.endsAt > Date.now()
      ? [{
          id: timer.id,
          title: finishedTitle(timer, i18n),
          body: timer.label,
          // Android holds every other alarm back on a phone in deep sleep (Doze), exact ones too.
          schedule: { at: new Date(timer.endsAt), allowWhileIdle: true },
          // mobile/www/timer.wav. Left out, iOS would show it without a sound.
          sound: "timer.wav",
          // With the app open in front the page rings by itself, and iOS stays quiet.
          silent: true,
          // iOS: through a Focus mode and past the summary, not through the silent switch.
          interruptionLevel: "timeSensitive",
          // Android's: the sound belongs to the channel there.
          channelId: CHANNEL,
        }]
      : [],
  );
}

/**
 * Resolves the timers the phone rings for as alarms, "refused" when the person
 * said no, or null when it can't: an older iPhone or an older app.
 *
 * iOS shows the alarm with the app open in front as well, so the page is quiet
 * for these timers all the time.
 */
async function setAlarms(timers: CookTimer[], i18n: I18n): Promise<number[] | "refused" | null> {
  if (!Capacitor.isPluginAvailable("MealTimer")) return null;
  const waiting = timers.filter((timer) => timer.running && timer.endsAt != null && timer.endsAt > Date.now());
  // Ended and not dismissed: it may be ringing, or about to, as the page rounds to the second.
  const ended = timers.filter((timer) => (timer.running || timer.finished) && !waiting.includes(timer));
  try {
    const { allowed, refused } = await MealTimer.setAlarms({
      timers: waiting.map((timer) => ({
        id: timer.id,
        at: timer.endsAt!,
        // "10 min: Minestrone". An unlocked iPhone cuts it after about eight letters, next to
        // the two buttons, so the time comes first and no word stands before it.
        title: `${duration(timer.total, i18n.locale)}: ${timer.label.slice(0, 200)}`,
        stop: i18n.t("cook.alarmStop"),
        open: i18n.t("cook.alarmOpen"),
      })),
      keep: ended.map((timer) => timer.id),
    });
    if (allowed) return waiting.map((timer) => timer.id);
    return refused ? "refused" : null;
  } catch (err) {
    console.warn("Alarms not set", err);
    return null;
  }
}

/** Asks only a phone that was never asked: "denied" stays the last word. */
async function permitted(): Promise<boolean> {
  let { display } = await LocalNotifications.checkPermissions();
  // Android says prompt-with-rationale after the first refusal, and stops asking after the second.
  if (display.startsWith("prompt")) ({ display } = await LocalNotifications.requestPermissions());
  return display === "granted";
}

/**
 * Makes the phone's list match the page's timers. What is there already comes
 * from the phone and not from memory, so whatever a page that is gone left
 * behind goes. The rest is handed over every time: the same id takes the place
 * of the one that waits, and the plugin forgets `silent` when iOS ends the app.
 *
 * Not while the page is hidden: the page rounds to the second and can finish a
 * timer just before its notification is due, which would take it away on the
 * locked phone it is there for.
 *
 * ponytail: every notification of this app is a cooking timer. When another
 * kind comes, mark these in `extra` and leave the others alone.
 */
async function reconcile(
  getWanted: () => LocalNotificationSchema[],
  setProblem: (problem: LockProblem) => void,
  handToAlarms: () => ReturnType<typeof setAlarms>,
) {
  if (Capacitor.getPlatform() === "android") return reconcileOnAndroid(getWanted, setProblem);
  if (document.hidden) return;
  const alarms = await handToAlarms();
  if (Array.isArray(alarms)) {
    // Then no notification is wanted, and any that waits goes below.
    getWanted = () => [];
    setProblem(null);
  }
  if (getWanted().length > 0) {
    allowed = await permitted();
    setProblem(!allowed ? "silent" : alarms === "refused" ? "quiet" : null);
  }
  // The page is in front and shows every timer itself.
  await LocalNotifications.removeAllDeliveredNotifications();
  const { notifications: pending } = await LocalNotifications.getPending();
  // Read now: the question above may have waited for an answer for a while.
  const wanted = getWanted();
  const stale = pending.filter((p) => !wanted.some((w) => w.id === p.id));
  if (stale.length > 0) await LocalNotifications.cancel({ notifications: stale.map(({ id }) => ({ id })) });
  if (allowed && wanted.length > 0) await LocalNotifications.schedule({ notifications: wanted });
}

/**
 * Android has no `silent`: a notification also rings with the app in front, over
 * the page. So the phone has the timers only while nobody sees the page. It gets
 * them when the page is hidden, which locking the phone does too, and the page
 * runs on long enough to hand them over.
 */
async function reconcileOnAndroid(
  getWanted: () => LocalNotificationSchema[],
  setProblem: (problem: LockProblem) => void,
) {
  if (document.hidden) {
    const wanted = getWanted();
    // None is left to hand over: the phone may be ringing the last one now.
    if (!allowed || wanted.length === 0) return;
    try {
      // The name is what the phone's settings show, in the language of now.
      await LocalNotifications.createChannel({
        id: CHANNEL,
        name: getI18n().t("cook.timersChannel"),
        importance: 4,
        visibility: 1,
        sound: "timer.wav",
        vibration: true,
      });
      // Without the permission it has to be asked for as inexact, or the plugin
      // opens the phone's settings by itself.
      const isExactNotification = await exactAlarms();
      await LocalNotifications.schedule({ notifications: wanted.map((n) => ({ ...n, isExactNotification })) });
      handedOver = isExactNotification;
    } catch (err) {
      handedOver = false;
      throw err;
    }
    return;
  }
  handedOver = false;
  if (getWanted().length > 0) {
    allowed = await permitted();
    setProblem(!allowed ? "silent" : (await exactAlarms()) ? null : "late");
  }
  await LocalNotifications.removeAllDeliveredNotifications();
  const { notifications: pending } = await LocalNotifications.getPending();
  if (pending.length > 0) await LocalNotifications.cancel({ notifications: pending.map(({ id }) => ({ id })) });
}

async function exactAlarms(): Promise<boolean> {
  return (await LocalNotifications.checkExactNotificationSetting()).exact_alarm === "granted";
}

// One at a time, or a cancel could overtake the schedule it is meant to undo.
let queue: Promise<void> = Promise.resolve();

/**
 * Keeps the phone's alarms or notifications in step with `timers`. `onTap` gets
 * the timer whose notification was tapped, `onAlarms` the timers the phone rings
 * for by itself. Returns what is wrong with ringing on a locked phone, known from
 * the first timer on.
 */
export function useTimerNotifications(
  timers: CookTimer[],
  onTap: (timerId: number) => void,
  onAlarms: (timerIds: number[]) => void,
): LockProblem {
  const i18n = useI18n();
  const [problem, setProblem] = useState<LockProblem>(null);

  const latest = useRef({ timers, i18n, onTap, onAlarms });
  useEffect(() => {
    latest.current = { timers, i18n, onTap, onAlarms };
  });

  const sync = useCallback(() => {
    queue = queue
      .then(() =>
        reconcile(() => wantedFor(latest.current.timers, latest.current.i18n), setProblem, async () => {
          const alarms = await setAlarms(latest.current.timers, latest.current.i18n);
          latest.current.onAlarms(Array.isArray(alarms) ? alarms : []);
          return alarms;
        }),
      )
      // The timer itself works without it, as it does in a browser.
      .catch((err: unknown) => console.warn("Timer notifications failed", err));
  }, []);

  // Changes when a deadline does and when one that ended is dismissed, not on
  // every tick. It runs on mount too, which clears what an earlier page left and
  // no longer has.
  const deadlines = timers
    .map((timer) => (timer.running || timer.finished ? `${timer.id} ${timer.endsAt}` : ""))
    .join();
  useEffect(() => {
    if (canNotify()) sync();
  }, [deadlines, i18n.locale, sync]);

  useEffect(() => {
    if (!canNotify()) return;
    // Back in front: maybe from the phone's Settings, with notifications allowed.
    // Out of sight: only Android has something to do.
    document.addEventListener("visibilitychange", sync);
    const listener = LocalNotifications.addListener("localNotificationActionPerformed", ({ notification }) => {
      latest.current.onTap(notification.id);
    });
    return () => {
      document.removeEventListener("visibilitychange", sync);
      void listener.then((handle) => handle.remove());
    };
  }, [sync]);

  return problem;
}
