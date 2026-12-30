import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  MAX_TIMER_SECONDS,
  deadlineIn,
  secondsUntil,
} from "../components/recipe/cookMode.utils";
import { getI18n } from "../i18n";
import { finishedTitle, phoneRings, useTimerNotifications } from "./timerNotifications";
import type { LockProblem } from "./timerNotifications";
import { loadTimers, packTimers, saveTimers } from "./timerStore";

// App-level cooking timers.
//
// These used to be a single `useState` inside CookMode, which made the timer a
// property of the MODAL rather than of the cook: closing the overlay to check
// the fridge destroyed a running countdown, and only one could exist at a time
// even though "pasta boiling while the sauce reduces" is the ordinary case.
// Hoisting the state here is what lets a timer outlive the surface that started
// it and lets several run at once; the floating bubble is just a view of it.
//
// Timers are DEADLINE-based (`endsAt`), never tick-counted — see the wall-clock
// note in cookMode.utils. One shared interval drives every timer rather than one
// interval each, so the cost does not scale with how many are running.
//
// They outlive the page too: see timerStore.

export interface CookTimer {
  /** Also the id of its notification on the phone. */
  id: number;
  /** What the timer is for — shown in the bubble once you've left cook mode. */
  label: string;
  /** Seconds it was started with; kept so the UI can show what was set. */
  total: number;
  /** Derived from `endsAt` while running; the frozen value while paused. */
  remaining: number;
  /** Epoch-ms deadline while running, null while paused or finished. */
  endsAt: number | null;
  running: boolean;
  finished: boolean;
  /** Epoch ms when it was paused or ended, so an old one does not come back. */
  stoppedAt?: number;
  /** The page does not ring for it: the phone has done so while the page was away,
   *  its notification was tapped there, or the phone rings for it as an alarm. */
  heard?: boolean;
  /**
   * Identifies the surface this timer was started from, so the bubble can be a
   * way BACK into cooking rather than just a readout. Deliberately a KEY and
   * not a callback: a captured callback is a point-in-time closure that keeps
   * looking live after its component unmounts (switching away from the Cook Now
   * tab) or after the meal stops being cookable (marked cooked while the timer
   * runs) — a button that renders as interactive and silently does nothing.
   * The handler is looked up in the live registry at click time instead, so it
   * degrades to plain text exactly when there is genuinely nowhere to go.
   */
  reopenKey?: string;
}

// Actions are split from state into their own context, and it is not cosmetic:
// the state changes once a SECOND while any timer runs. A component that only
// needs to start a timer — a recipe step list, a card registering a way back —
// must not re-render on every tick just because it touched this context. Every
// action is a stable useCallback, so this value never changes identity.
interface CookTimerActions {
  /** Ignores a non-positive or over-cap duration. */
  start: (seconds: number, label: string, reopenKey?: string) => void;
  /** Pause a running timer, or resume a paused one. No-op once finished. */
  toggle: (id: number) => void;
  dismiss: (id: number) => void;
  hideLockNote: () => void;
  /**
   * Hide the floating bubble while a surface renders its own timer UI (cook
   * mode does). Returns the release function — call it on unmount. Reference
   * counted, so a StrictMode double-mount cannot leave the bubble stuck.
   */
  suppressBubble: () => () => void;
  /** Registers a surface as the way back for `key`; returns the unregister. */
  registerReopen: (key: string, run: () => void) => () => void;
}

interface CookTimerState {
  timers: CookTimer[];
  bubbleVisible: boolean;
  /** What to say about these timers on a locked phone. Never in a browser. */
  lockNote: LockProblem;
  /**
   * The live way back for `reopenKey`, or undefined when nothing can currently
   * show it. Resolved at call time — see `CookTimer.reopenKey`.
   */
  getReopen: (reopenKey: string | undefined) => (() => void) | undefined;
}

type CookTimerApi = CookTimerActions & CookTimerState;

const CookTimerActionsContext = createContext<CookTimerActions | null>(null);
const CookTimerStateContext = createContext<CookTimerState | null>(null);
// The timers' reopenKeys, one per line: a string, so it changes only when a
// timer comes or goes, not on every tick.
const CookTimerKeysContext = createContext("");

/** A tap on a notification can start the app, whose recipe then has to load.
 *  Later than this, cook mode would open over something else. */
const TAP_WAIT_MS = 10_000;

const finish = (t: CookTimer): CookTimer => ({
  ...t,
  remaining: 0,
  endsAt: null,
  stoppedAt: t.endsAt ?? Date.now(),
  running: false,
  finished: true,
});

/**
 * `owner` is the account the timers belong to. They end with its session: the
 * next person here must not see the name of a meal from the account before, nor
 * hear it ring on a locked phone.
 */
export function CookTimerProvider({ owner = null, children }: { owner?: number | null; children: ReactNode }) {
  const [timers, setTimers] = useState(() => loadTimers(owner));
  const [seenOwner, setSeenOwner] = useState(owner);
  if (owner !== seenOwner) {
    setSeenOwner(owner);
    setTimers([]);
  }
  const packed = packTimers(owner, timers);
  useEffect(() => saveTimers(packed), [packed]);
  const [suppressCount, setSuppressCount] = useState(0);

  // Goes on from the timers of the page before, so no new one takes their id.
  const lastIdRef = useRef(Math.max(0, ...timers.map((t) => t.id)));
  const audioCtxRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<number | null>(null);
  // Timers already announced, so neither a re-render nor a reload can re-fire
  // the notification.
  const notifiedRef = useRef(new Set(timers.filter((t) => t.finished).map((t) => t.id)));

  const ensureAudio = useCallback((): AudioContext | null => {
    if (audioCtxRef.current) return audioCtxRef.current;
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    try {
      audioCtxRef.current = new Ctx();
    } catch {
      return null;
    }
    return audioCtxRef.current;
  }, []);

  const wakeAudio = useCallback(() => {
    const ctx = ensureAudio();
    if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
  }, [ensureAudio]);

  const beep = useCallback(() => {
    const ctx = audioCtxRef.current;
    // Its clock stands still until it runs, so the beeps of a whole minute
    // would all sound at once when it starts.
    if (!ctx || ctx.state !== "running" || phoneRings()) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      osc.connect(gain);
      gain.connect(ctx.destination);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
    } catch {
      // audio failed — the visual "Time's up" state still shows
    }
  }, []);

  const stopAlarm = useCallback(() => {
    if (alarmIntervalRef.current != null) {
      clearInterval(alarmIntervalRef.current);
      alarmIntervalRef.current = null;
    }
  }, []);

  const startAlarm = useCallback(() => {
    wakeAudio();
    beep();
    if (alarmIntervalRef.current == null) {
      alarmIntervalRef.current = window.setInterval(beep, 900);
    }
  }, [beep, wakeAudio]);

  const notify = useCallback((timer: CookTimer) => {
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification(finishedTitle(timer, getI18n()), { body: timer.label });
      }
    } catch {
      // notification blocked — non-fatal
    }
  }, []);

  const start = useCallback(
    (seconds: number, label: string, reopenKey?: string) => {
      // Guard here rather than at each call site: this is the only way a timer
      // is ever created, so the cap cannot be bypassed by a new surface.
      if (!(seconds > 0) || seconds > MAX_TIMER_SECONDS) return;
      // Both must happen inside the click gesture that led here: permission
      // prompts and AudioContext creation are gesture-gated.
      try {
        if (typeof Notification !== "undefined" && Notification.permission === "default") {
          Notification.requestPermission().catch(() => {});
        }
      } catch {
        // ignore
      }
      ensureAudio();
      const id = ++lastIdRef.current;
      setTimers((prev) => [
        ...prev,
        {
          id,
          label,
          total: seconds,
          remaining: seconds,
          endsAt: deadlineIn(seconds),
          running: true,
          finished: false,
          reopenKey,
        },
      ]);
    },
    [ensureAudio],
  );

  const toggle = useCallback((id: number) => {
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id || t.finished) return t;
        if (t.running) {
          const left = t.endsAt != null ? secondsUntil(t.endsAt) : t.remaining;
          // The deadline can already have passed in the up-to-1s gap before the
          // next tick would have caught it. Finish it rather than freezing a
          // 0:00 timer that is neither running nor finished — that zombie never
          // rings and never shows "Time's up".
          if (left <= 0) return finish(t);
          // Freeze the seconds left; drop the deadline so nothing counts down.
          return { ...t, remaining: left, endsAt: null, stoppedAt: Date.now(), running: false };
        }
        // Project a FRESH deadline so paused time is not charged to the timer.
        return { ...t, endsAt: deadlineIn(t.remaining), running: true };
      }),
    );
  }, []);

  const dismiss = useCallback((id: number) => {
    notifiedRef.current.delete(id);
    setTimers((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Live reopen registry, held in STATE rather than a ref: a bubble must stop
  // looking clickable the moment its surface unmounts, which means consumers
  // have to re-render when the set of targets changes.
  const [reopeners, setReopeners] = useState<ReadonlyMap<string, () => void>>(new Map());

  // The way back a tapped notification asked for before it was there.
  const tappedRef = useRef({ key: "", until: 0 });

  const registerReopen = useCallback((key: string, run: () => void) => {
    setReopeners((prev) => new Map(prev).set(key, run));
    if (tappedRef.current.key === key && Date.now() < tappedRef.current.until) {
      tappedRef.current.key = "";
      run();
    }
    return () => {
      setReopeners((prev) => {
        // Only clear if we're still the owner — a remount can register the same
        // key before the old instance's cleanup runs.
        if (prev.get(key) !== run) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    };
  }, []);

  const getReopen = useCallback(
    (key: string | undefined) => (key ? reopeners.get(key) : undefined),
    [reopeners],
  );

  const onRung = (ids: number[]) => {
    if (ids.length > 0) setTimers((prev) => prev.map((t) => (ids.includes(t.id) ? { ...t, heard: true } : t)));
  };
  // A tap on the phone's notification is the answer to it. The page opens where
  // it was left, and goes on to that timer's recipe as the bubble would, unless
  // cook mode is open: its bar lists every timer already.
  const onTap = (id: number) => {
    onRung([id]);
    const key = timers.find((t) => t.id === id)?.reopenKey;
    if (!key || suppressCount > 0) return;
    const reopen = getReopen(key);
    if (reopen) reopen();
    else tappedRef.current = { key, until: Date.now() + TAP_WAIT_MS };
  };
  // A running timer the phone has no alarm for (any more) is the page's to ring.
  const onAlarms = (ids: number[]) =>
    setTimers((prev) => {
      const next = prev.map((t) => {
        const heard = ids.includes(t.id) || (!t.running && t.heard === true);
        return heard === (t.heard === true) ? t : { ...t, heard };
      });
      return next.some((t, i) => t !== prev[i]) ? next : prev;
    });
  const lockProblem = useTimerNotifications(timers, onTap, onAlarms, onRung);
  const [lockNoteHidden, setLockNoteHidden] = useState(false);
  const hideLockNote = useCallback(() => setLockNoteHidden(true), []);

  const suppressBubble = useCallback(() => {
    setSuppressCount((c) => c + 1);
    return () => setSuppressCount((c) => Math.max(0, c - 1));
  }, []);

  // One interval for every timer. It only triggers a re-render — each tick
  // recomputes from the wall clock, so a throttled or fully suspended interval
  // costs display smoothness, never accuracy. The visibilitychange sync corrects
  // the moment the screen comes back instead of waiting for the next tick.
  const anyRunning = timers.some((t) => t.running);
  useEffect(() => {
    if (!anyRunning) return;
    const sync = () => {
      setTimers((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          if (!t.running || t.endsAt == null) return t;
          const left = secondsUntil(t.endsAt);
          if (left <= 0) {
            changed = true;
            return finish(t);
          }
          if (left === t.remaining) return t;
          changed = true;
          return { ...t, remaining: left };
        });
        // Returning `prev` unchanged keeps React from re-rendering every second
        // when nothing actually moved (e.g. all timers paused mid-tick).
        return changed ? next : prev;
      });
    };
    sync();
    const id = window.setInterval(sync, 1000);
    const onVis = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [anyRunning]);

  // The alarm is a property of the SET of timers, not of any one of them: it
  // rings while at least one finished timer is unacknowledged and stops when
  // the last is dismissed.
  const anyFinished = timers.some((t) => t.finished && !t.heard);
  useEffect(() => {
    if (anyFinished) startAlarm();
    else stopAlarm();
  }, [anyFinished, startAlarm, stopAlarm]);

  // A browser keeps a page silent until somebody clicks or types in it. The
  // click that starts a timer is enough, but a reload takes it away again.
  const anyTimer = timers.length > 0;
  useEffect(() => {
    if (!anyTimer) return;
    window.addEventListener("click", wakeAudio, true);
    window.addEventListener("keydown", wakeAudio, true);
    return () => {
      window.removeEventListener("click", wakeAudio, true);
      window.removeEventListener("keydown", wakeAudio, true);
    };
  }, [anyTimer, wakeAudio]);

  // Announce each newly-finished timer exactly once.
  useEffect(() => {
    for (const t of timers) {
      if (t.finished && !notifiedRef.current.has(t.id)) {
        notifiedRef.current.add(t.id);
        notify(t);
      }
    }
  }, [timers, notify]);

  // Teardown: silence the alarm and release the audio context.
  useEffect(() => {
    return () => {
      if (alarmIntervalRef.current != null) clearInterval(alarmIntervalRef.current);
      alarmIntervalRef.current = null;
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
    };
  }, []);

  // Stable for the provider's lifetime: every member is a useCallback with no
  // changing deps, so action-only consumers never re-render from a timer tick.
  const actions = useMemo<CookTimerActions>(
    () => ({ start, toggle, dismiss, hideLockNote, suppressBubble, registerReopen }),
    [start, toggle, dismiss, hideLockNote, suppressBubble, registerReopen],
  );

  const state = useMemo<CookTimerState>(
    () => ({
      timers,
      bubbleVisible: suppressCount === 0 && timers.length > 0,
      lockNote: lockNoteHidden || timers.length === 0 ? null : lockProblem,
      getReopen,
    }),
    [timers, suppressCount, lockProblem, lockNoteHidden, getReopen],
  );

  return (
    <CookTimerActionsContext.Provider value={actions}>
      <CookTimerStateContext.Provider value={state}>
        <CookTimerKeysContext.Provider value={timers.map((timer) => timer.reopenKey ?? "").join("\n")}>
          {children}
        </CookTimerKeysContext.Provider>
      </CookTimerStateContext.Provider>
    </CookTimerActionsContext.Provider>
  );
}

/**
 * Timer state AND actions. Only for surfaces that actually render the timers
 * (cook mode's bar, the floating bubble) — it re-renders every second while one
 * runs. Anything that merely STARTS a timer wants useCookTimerActions.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useCookTimers(): CookTimerApi {
  const actions = useContext(CookTimerActionsContext);
  const state = useContext(CookTimerStateContext);
  if (!actions || !state) {
    // Fail loudly rather than silently dropping timers on the floor — a surface
    // rendered outside the provider would otherwise look fine until you tapped.
    throw new Error("useCookTimers must be used inside a CookTimerProvider");
  }
  return { ...actions, ...state };
}

/**
 * Actions only, and null outside a provider. Both properties matter: no
 * per-tick re-render, and a component that merely OFFERS to start a timer can
 * still be rendered (or unit-tested) standalone — it just won't offer it.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalCookTimerActions(): CookTimerActions | null {
  return useContext(CookTimerActionsContext);
}

/** Whether a timer is there (running, paused or ringing) whose way back
 *  starts with `prefix`. Renders nothing on a tick; false outside a provider. */
// eslint-disable-next-line react-refresh/only-export-components
export function useHasTimer(prefix: string): boolean {
  return useContext(CookTimerKeysContext).split("\n").some((key) => key.startsWith(prefix));
}

/**
 * Registers this component as the way back into `key` while it is mounted AND
 * `enabled`. Pass the same guard the surface uses for its own "start cooking"
 * affordance, so the bubble can't route into a meal that is already cooked or
 * a plan that is finished.
 *
 * `run` is read through a ref, so callers may pass an inline arrow without the
 * registration churning (and looping) on every render.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useReopenTarget(key: string, run: () => void, enabled = true): void {
  // Actions-only + provider-tolerant: registering a way back is passive, and
  // subscribing to timer state here would re-render the whole card every second.
  const registerReopen = useOptionalCookTimerActions()?.registerReopen;
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  useEffect(() => {
    if (!enabled || !registerReopen) return;
    return registerReopen(key, () => runRef.current());
  }, [key, enabled, registerReopen]);
}

/** Hides the floating bubble for as long as the calling component is mounted. */
// eslint-disable-next-line react-refresh/only-export-components
export function useSuppressTimerBubble(): void {
  const actions = useContext(CookTimerActionsContext);
  if (!actions) throw new Error("useSuppressTimerBubble must be used inside a CookTimerProvider");
  const { suppressBubble } = actions;
  useEffect(() => suppressBubble(), [suppressBubble]);
}
