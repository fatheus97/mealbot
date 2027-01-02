import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PlannedMeal } from "../../types";
import { formatClock, tokenizeStepTimers } from "./cookMode.utils";
import { useCookTimers, useSuppressTimerBubble } from "../../contexts/CookTimerContext";
import { useShowPieces } from "../../contexts/AuthContext";
import { formatRecipeAmount } from "../../utils/pieces";
import { useI18n, useMealTypeLabel } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { CookTemperatures } from "./CookTemperatures";
import { LockNote } from "./FloatingTimers";
import ui from "../../theme/ui.module.css";
import styles from "./CookMode.module.css";

interface Props {
  meal: PlannedMeal;
  // localStorage key so the current step survives a mid-cook reload. Pass a
  // stable key per meal, e.g. `cookmode:${planId}:${day}:${meal}`.
  storageKey: string;
  onDone: () => void; // "Done": mark cooked (parent decides + clears storage on success).
  onClose: () => void; // "Close": leave without finishing; saved step stays.
  doneLabel?: string;
  donePending?: boolean;
  doneError?: string | null; // shown inside the overlay when a cook attempt fails
  // Shown on the last step, where the cook is about to put food away (the
  // keep-and-reheat line for a dish that later meals reheat).
  note?: string | null;
  // The planned meal being cooked, so its temperature lines match in its
  // plan's language; absent for an unsaved Cook Now recipe.
  mealEntryId?: number | null;
}

// Tags each mount's pushed history entry so its cleanup only ever pops the
// entry IT pushed (see the popstate effect below) — guards against a future
// call site that swaps CookMode instances (e.g. via `key`) within the same
// commit, where an old instance's queued history.back() could otherwise pop
// a new instance's entry instead of its own.
let cookModeMountCounter = 0;

function readStep(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const p = JSON.parse(raw) as { step?: unknown };
      if (typeof p.step === "number" && p.step >= 0) return p.step;
    }
  } catch {
    // corrupt/unavailable — start at step 0
  }
  return 0;
}

function writeStep(key: string, step: number): void {
  try {
    localStorage.setItem(key, JSON.stringify({ step }));
  } catch {
    // storage unavailable — nav still works in memory this session
  }
}

interface WakeSentinel {
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void) => void;
}

interface WakeLockLike {
  wakeLock?: { request(type: "screen"): Promise<WakeSentinel> };
}

export function CookMode({
  meal,
  storageKey,
  onDone,
  onClose,
  doneLabel,
  note = null,
  mealEntryId = null,
  donePending = false,
  doneError = null,
}: Props) {
  const { t, tn } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const isMobile = useIsMobile();
  // Resolved at render so a caller that omits it still gets a translated
  // label rather than a hardcoded English default.
  const doneText = doneLabel ?? t("cook.done");
  const total = meal.steps.length;
  const [current, setCurrent] = useState<number>(() => Math.min(readStep(storageKey), Math.max(0, total - 1)));
  const [showIngredients, setShowIngredients] = useState(false);
  const [manualMin, setManualMin] = useState("");
  // Held while the screen wake lock is, so the line saying so is never untrue.
  const [awake, setAwake] = useState(false);
  // A refused lock removes the line for good, instead of a blank reserved row.
  const [refused, setRefused] = useState(false);
  const titleId = useId();
  const tempsId = useId();

  // Timers live at app level, so one started here survives closing this overlay
  // to check the fridge — and several can run at once. While cook mode is open
  // the floating bubble stays hidden, since the bar below shows the same list.
  const { timers, start, toggle, dismiss } = useCookTimers();
  const showPieces = useShowPieces();
  useSuppressTimerBubble();

  // Ref so the popstate/cleanup handlers below always call the LATEST onClose
  // without re-running the mount/unmount effect (and re-pushing history) on
  // every parent re-render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const mountIdRef = useRef<number | null>(null);
  if (mountIdRef.current === null) mountIdRef.current = ++cookModeMountCounter;
  // Set immediately before OUR cleanup calls history.back(), so the popstate
  // handler can tell "the user pressed Back" apart from "my own queued
  // history.back() finally firing." Needed because React StrictMode's dev-only
  // setup→cleanup→setup double-invoke re-attaches a NEW popstate listener
  // before that queued (async) back() resolves — without this flag, the
  // delayed self-triggered popstate reaches the new listener and closes the
  // overlay that just (re-)opened. A ref, not a plain variable, because it
  // must survive the phantom cleanup/re-setup cycle intact.
  const consumingOwnPopRef = useRef(false);

  // Guard the hardware/browser Back button (#5): there's no SPA router or
  // popstate handling anywhere else in the app, so without this, Back doesn't
  // close this overlay — it navigates the app itself away, unmounting
  // everything and losing the in-memory generated recipe with it. Push a
  // history entry while cook mode is open so Back has something of ours to
  // consume first, and treat consuming it as "close the overlay," not a page
  // navigation.
  //
  // useLayoutEffect (not useEffect): the fix is entirely about winning a race
  // against how fast the user can press Back, so the entry needs to land
  // synchronously with the commit rather than after the next paint.
  useLayoutEffect(() => {
    const mountId = mountIdRef.current;
    history.pushState({ cookMode: true, mountId }, "");
    const onPopState = () => {
      if (consumingOwnPopRef.current) {
        consumingOwnPopRef.current = false;
        return;
      }
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      // Closed via the UI (✕ / Done), not via Back — pop the entry we pushed
      // so a later Back doesn't need an extra press to actually leave the
      // page. Checking mountId (not just the cookMode flag) means we only
      // ever pop OUR OWN entry, never one a differently-keyed instance pushed
      // on top of it in the same commit.
      const state = history.state as { cookMode?: boolean; mountId?: number } | null;
      if (state?.cookMode && state.mountId === mountId) {
        consumingOwnPopRef.current = true;
        history.back();
      }
    };
  }, []);

  // Keyboard: ← / → move between steps (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const delta = e.key === "ArrowRight" ? 1 : -1;
      setCurrent((c) => {
        const next = Math.max(0, Math.min(total - 1, c + delta));
        writeStep(storageKey, next);
        return next;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [total, storageKey]);

  // Keep the screen awake while cooking; re-acquire when the tab returns to
  // foreground (the lock is auto-released on hide).
  useEffect(() => {
    let sentinel: WakeSentinel | null = null;
    let pending = false;
    let cancelled = false;
    const request = () => {
      // Skip if a request is already in flight or a lock is held — otherwise a
      // rapid hide/show can spawn a second sentinel that leaks the first.
      if (pending || sentinel || cancelled) return;
      const nav = navigator as unknown as WakeLockLike;
      if (!nav.wakeLock?.request) return;
      pending = true;
      nav.wakeLock
        .request("screen")
        .then((s) => {
          pending = false;
          if (cancelled) {
            s.release().catch(() => {});
            return;
          }
          sentinel = s;
          setAwake(true);
          setRefused(false);
          // The browser auto-releases the lock when the tab hides; drop our ref
          // so the next visibilitychange re-acquires instead of short-circuiting.
          s.addEventListener?.("release", () => {
            if (sentinel !== s) return;
            sentinel = null;
            if (!cancelled) setAwake(false);
          });
        })
        .catch(() => {
          pending = false;
          if (!cancelled) setRefused(true);
        });
    };
    request();
    const onVis = () => {
      if (document.visibilityState === "visible") request();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      sentinel?.release().catch(() => {});
    };
  }, []);

  const move = (delta: number) => {
    setCurrent((c) => {
      const next = Math.max(0, Math.min(total - 1, c + delta));
      writeStep(storageKey, next);
      return next;
    });
  };

  // Touch swipe to page between steps (mobile), alongside the Back/Next buttons
  // and the ← → keys. Swipe left → next step, swipe right → previous step.
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const onStepTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.changedTouches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };
  const onStepTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // Only a decisive HORIZONTAL swipe navigates — ignore taps (e.g. timer
    // chips) and vertical scrolls of a long step.
    if (Math.abs(dx) < 50 || Math.abs(dx) <= Math.abs(dy)) return;
    move(dx < 0 ? 1 : -1);
  };
  // If the OS cancels the gesture mid-swipe (incoming call, notification), drop
  // the start point so a later touchend can't act on a stale position.
  const onStepTouchCancel = () => {
    touchStartRef.current = null;
  };

  // Tapping a duration ADDS a timer rather than replacing the running one —
  // "pasta on, now start the sauce" is the ordinary case. The bound and the
  // alarm both live in the store, which is the only place a timer is created.
  const startTimer = (seconds: number) => start(seconds, meal.name, storageKey);

  const handleDone = () => {
    // Storage is cleared by the parent AFTER the cook mutation succeeds, so a
    // failed cook keeps this overlay + its saved progress intact for a retry.
    onDone();
  };

  const step = meal.steps[current] ?? "";
  // Tokenizing compiles a large multi-language alternation, and this component
  // re-renders once a second while a timer counts down. The step text only
  // changes on navigation, so memoize on it rather than redoing the work 60x
  // a minute for an identical result.
  const stepSegments = useMemo(() => tokenizeStepTimers(step), [step]);
  const stepHasTime = stepSegments.some((seg) => seg.seconds != null);
  const isLast = current >= total - 1;
  const manualSeconds = Math.round(Number(manualMin) * 60);
  const manualOk = manualSeconds > 0 && manualSeconds <= 6 * 3600;

  const stepOf = t("cook.stepOf", { n: current + 1, total });
  // Its room is kept wherever the browser can hold the lock, so the line
  // turning on (the lock resolves after paint) or off (released when the tab
  // hides) moves nothing. Until the lock is held it is hidden from sight and
  // from screen readers, so it is never untrue.
  const awakeLine = "wakeLock" in navigator && !refused && (
    <p className={styles.awake} aria-hidden={!awake}>
      {t("cook.screenAwake")}
    </p>
  );

  // Same read-only display rule as every other ingredient list: an amount
  // must not read "2 pcs" on the card and "100 g" mid-recipe.
  const ingredientList = (
    <ul className={styles.ingredients}>
      {meal.ingredients.map((ing, i) => {
        const a = ing.is_spice ? null : formatRecipeAmount(ing.quantity_grams, ing, showPieces, { t, tn });
        return (
          <li key={i} className={styles.ingredient}>
            <span className={styles.ingredientName}>{ing.is_spice ? <em>{ing.name}</em> : ing.name}</span>
            {a && (
              <span className={styles.amount} title={a.isPieces ? a.exactGrams : undefined}>
                {a.text}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );

  return createPortal(
    // Full screen on both devices, on the page's own tokens. Display text is
    // not selectable (a tap on a step showed a caret that read as "type
    // here"); the timer field opts back in.
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className={`${styles.overlay}${isMobile ? ` ${styles.phone}` : ""}`}
    >
      <header className={styles.head}>
        <button type="button" onClick={onClose} aria-label={t("cook.closeTitle")} className={ui.iconButton}>
          ×
        </button>
        {isMobile ? (
          <p className={styles.stepOf}>{stepOf}</p>
        ) : (
          <>
            <div className={styles.titleBlock}>
              <p className={ui.eyebrow}>{mealTypeLabel(meal.meal_type, meal.meal_type_label)}</p>
              <h2 id={titleId} className={styles.title}>{meal.name}</h2>
            </div>
            {awakeLine}
          </>
        )}
      </header>

      <div className={styles.progressRow}>
        {!isMobile && <p className={styles.stepOf}>{stepOf}</p>}
        <div
          role="progressbar"
          aria-label={t("cook.progress")}
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={current + 1}
          aria-valuetext={stepOf}
          className={styles.progress}
        >
          <span className={styles.progressFill} style={{ width: `${Math.min(100, ((current + 1) / Math.max(1, total)) * 100)}%` }} />
        </div>
      </div>

      {/* A swipe left or right anywhere here pages between steps on touch
          devices, not only on the step's text (a short step is one line);
          taps and vertical scrolls are ignored. */}
      <div
        className={styles.body}
        onTouchStart={onStepTouchStart}
        onTouchEnd={onStepTouchEnd}
        onTouchCancel={onStepTouchCancel}
      >
        {isMobile && <h2 id={titleId} className={styles.mealName}>{meal.name}</h2>}

        {/* The current step; its durations are tappable timers. */}
        <div className={styles.stepColumn}>
          <p className={styles.step}>
            {stepSegments.map((seg, i) => {
              const secs = seg.seconds;
              return secs != null ? (
                <button key={i} type="button" data-used="timer" onClick={() => startTimer(secs)} title={t("cook.startTimer")} className={styles.inlineTimer}>
                  {seg.text}
                </button>
              ) : (
                <span key={i}>{seg.text}</span>
              );
            })}
          </p>
        </div>

        {/* Beside the step on a desktop, under it on a phone. On the last step
            the leftovers note comes first, as the one line new there; then the
            cooking temperatures, on every step. */}
        <div className={styles.side}>
          {/* First on a phone, right under the step: nothing that arrives
              late (temperatures, the awake line, timers) can move it. */}
          {isMobile && (
            <button
              type="button"
              onClick={() => setShowIngredients((v) => !v)}
              aria-expanded={showIngredients}
              className={`${ui.secondary} ${styles.ingredientsToggle}`}
            >
              {t("cook.ingredients")}
            </button>
          )}
          {!isMobile && (
            <section className={styles.box} aria-labelledby={`${titleId}-ingredients`}>
              <h3 id={`${titleId}-ingredients`} className={ui.eyebrow}>{t("cook.ingredients")}</h3>
              {ingredientList}
            </section>
          )}
          {isLast && note && <p className={styles.note}>{note}</p>}
          <section className={styles.temps} aria-labelledby={tempsId}>
            <h3 id={tempsId} className={ui.eyebrow}>{t("cook.coreTemperature")}</h3>
            <CookTemperatures ingredients={meal.ingredients} mealEntryId={mealEntryId} />
          </section>
          {isMobile && awakeLine}
        </div>
      </div>

      <div className={styles.foot}>
        {/* Every running timer is listed: a second one is added, never swapped
            in, so "pasta on, now the sauce" works. The custom row stays under
            them, since it is the only way to add one the step does not name. */}
        <div className={styles.timerArea}>
          {timers.length > 0 && (
            <div className={styles.timerList}>
              {timers.map((timer) => (
                <div key={timer.id} className={`${styles.timer}${timer.finished ? ` ${styles.finished}` : ""}`}>
                  {/* Named whenever it is not this meal's: timers are app-level
                      and outlive the overlay, so cooking A, closing with a timer
                      running, then opening B would otherwise show A's countdown
                      here unlabelled next to a bare "Cancel". */}
                  {timer.label !== meal.name && <span className={styles.timerLabel}>{timer.label}</span>}
                  <span className={styles.clock} aria-label={t("cook.timerRemaining", { clock: formatClock(timer.remaining) })}>
                    {formatClock(timer.remaining)}
                  </span>
                  {timer.finished ? (
                    <>
                      <strong className={styles.timeUp}>{t("cook.timeUp")}</strong>
                      <button type="button" onClick={() => dismiss(timer.id)} className={styles.timerButton}>
                        {t("cook.dismiss")}
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => toggle(timer.id)} className={styles.timerButton}>
                        {timer.running ? t("cook.pause") : t("cook.resume")}
                      </button>
                      <button type="button" onClick={() => dismiss(timer.id)} className={styles.timerLink}>
                        {t("cook.cancel")}
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          <LockNote />
          <div className={styles.custom}>
            <span className={styles.customHint}>
              {timers.length > 0 ? t("cook.addAnotherTimer") : t(stepHasTime ? "cook.firstTimerHint" : "cook.ownTimerHint")}
            </span>
            <input
              type="number"
              min={1}
              value={manualMin}
              onChange={(e) => setManualMin(e.target.value)}
              placeholder={t("cook.minutesAbbrev")}
              aria-label={t("cook.customTimerLabel")}
              className={styles.customInput}
            />
            <button type="button" data-used="timer" onClick={() => startTimer(manualSeconds)} disabled={!manualOk} className={styles.customGo}>
              {t("cook.setTimer")}
            </button>
          </div>
        </div>

        {doneError && (
          <p role="alert" className={`${ui.alert} ${styles.error}`}>
            {doneError}
          </p>
        )}

        <div className={styles.nav}>
          <button type="button" onClick={() => move(-1)} disabled={current === 0} className={ui.secondary}>
            <span aria-hidden="true">‹ </span>
            {t("cook.back")}
          </button>
          {isLast ? (
            <button type="button" data-used="cooked" onClick={handleDone} disabled={donePending} className={ui.primary}>
              {donePending ? t("cook.saving") : doneText}
            </button>
          ) : (
            <button type="button" onClick={() => move(1)} className={ui.primary}>
              {t("cook.next")}
              <span aria-hidden="true"> ›</span>
            </button>
          )}
        </div>
      </div>

      {/* Phone: the ingredients open over the whole screen (a side column
          would leave the step text too cramped), toggled over the steps. */}
      {isMobile && showIngredients && (
        <aside className={styles.sheet} aria-labelledby={`${titleId}-sheet`}>
          <div className={styles.sheetHead}>
            <h3 id={`${titleId}-sheet`} className={styles.sheetTitle}>{t("cook.ingredients")}</h3>
            <button type="button" onClick={() => setShowIngredients(false)} aria-label={t("cook.hideIngredients")} className={ui.iconButton}>
              ×
            </button>
          </div>
          {ingredientList}
        </aside>
      )}
    </div>,
    document.body,
  );
}
