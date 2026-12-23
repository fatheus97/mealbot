import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import type { LocalNotificationSchema } from "@capacitor/local-notifications";
import { useI18n } from "../i18n";
import type { I18n } from "../i18n";
import type { CookTimer } from "./CookTimerContext";

// A cooking timer that rings on a locked phone: the site's half. JavaScript
// stops when the phone locks, so the app (mobile/) hands the end of every
// running timer to the phone as a local notification. In a browser, and in an
// app built before it carried the plugin, nothing here calls anything.

/**
 * Both questions are needed. The package registers a web implementation, so
 * isPluginAvailable alone says yes in every browser.
 */
export function canNotify(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("LocalNotifications");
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

/** What the phone has to have on its list. Only the timer and the meal's name:
 *  it can be read on the lock screen by anyone. */
function wantedFor(timers: CookTimer[], i18n: I18n): LocalNotificationSchema[] {
  return timers.flatMap((timer) =>
    timer.running && timer.endsAt != null && timer.endsAt > Date.now()
      ? [{
          id: timer.id,
          title: finishedTitle(timer, i18n),
          body: timer.label,
          schedule: { at: new Date(timer.endsAt) },
          // mobile/www/timer.wav. Left out, iOS would show it without a sound.
          sound: "timer.wav",
          // With the app open in front the page rings by itself, and iOS stays quiet.
          silent: true,
        }]
      : [],
  );
}

/** Asks only a phone that was never asked: "denied" stays the last word. */
async function permitted(): Promise<boolean> {
  let { display } = await LocalNotifications.checkPermissions();
  if (display === "prompt") ({ display } = await LocalNotifications.requestPermissions());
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
async function reconcile(getWanted: () => LocalNotificationSchema[], setRefused: (refused: boolean) => void) {
  if (document.hidden) return;
  let allowed = false;
  if (getWanted().length > 0) {
    allowed = await permitted();
    setRefused(!allowed);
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

// One at a time, or a cancel could overtake the schedule it is meant to undo.
let queue: Promise<void> = Promise.resolve();

/**
 * Keeps the phone's notifications in step with `timers`. `onTap` gets the timer
 * whose notification was tapped. Returns whether the person refused
 * notifications, known from the first timer on.
 */
export function useTimerNotifications(timers: CookTimer[], onTap: (timerId: number) => void): boolean {
  const i18n = useI18n();
  const [refused, setRefused] = useState(false);

  const latest = useRef({ timers, i18n, onTap });
  useEffect(() => {
    latest.current = { timers, i18n, onTap };
  });

  const sync = useCallback(() => {
    queue = queue
      .then(() => reconcile(() => wantedFor(latest.current.timers, latest.current.i18n), setRefused))
      // The timer itself works without it, as it does in a browser.
      .catch((err: unknown) => console.warn("Timer notifications failed", err));
  }, []);

  // Changes when a deadline does, not on every tick. It runs on mount too, which
  // clears what an earlier page left and no longer has.
  const deadlines = timers.map((timer) => (timer.running ? `${timer.id} ${timer.endsAt}` : "")).join();
  useEffect(() => {
    if (canNotify()) sync();
  }, [deadlines, i18n.locale, sync]);

  useEffect(() => {
    if (!canNotify()) return;
    // Back in front: maybe from the phone's Settings, with notifications allowed.
    const onVisible = () => {
      if (!document.hidden) sync();
    };
    document.addEventListener("visibilitychange", onVisible);
    const listener = LocalNotifications.addListener("localNotificationActionPerformed", ({ notification }) => {
      latest.current.onTap(notification.id);
    });
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void listener.then((handle) => handle.remove());
    };
  }, [sync]);

  return refused;
}
