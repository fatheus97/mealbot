import { useEffect, useRef, useState, type RefObject } from "react";

/** How long a generate request runs before the wait screen replaces the form.
 *  A paywall, a rate limit or a dead network answers well inside it, so a
 *  quick refusal stays on the form instead of flashing the wait screen. */
export const WAIT_SCREEN_DELAY_MS = 500;

/** Whether the request submitted at `submittedAt` has been pending for `ms`.
 *  `submittedAt` tells one run from the next, so a new run waits again. */
export function usePendingFor(pending: boolean, submittedAt: number, ms = WAIT_SCREEN_DELAY_MS): boolean {
  const [lateRun, setLateRun] = useState<number | null>(null);
  useEffect(() => {
    if (!pending) return;
    const id = window.setTimeout(() => setLateRun(submittedAt), ms);
    return () => window.clearTimeout(id);
  }, [pending, submittedAt, ms]);
  return pending && lateRun === submittedAt;
}

/** Puts the focus on `el`, unless the user has put it somewhere else: only
 *  when it was lost with what `el` replaced (it is on the body, or in a part
 *  now hidden), and only onto an `el` on screen, not one on a screen the user
 *  has left. `top`: `el` took the place of what was there, so the page starts
 *  at the top as a new screen does (navigate()); a phone was scrolled down to
 *  Generate or Confirm. */
export function focusIfLost(el: HTMLElement | null, top = false): void {
  const active = document.activeElement;
  const lost = active === null || active === document.body || active.closest("[hidden]") !== null;
  if (lost && el && el.closest("[hidden]") === null) {
    el.focus({ preventScroll: top });
    if (top) window.scrollTo(0, 0);
  }
}

/** After the wait, puts the focus on `target` if it went with the wait screen
 *  or the form (focusIfLost). */
export function useFocusAfterWait(pending: boolean, target: RefObject<HTMLElement | null>, top = false) {
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) focusIfLost(target.current, top);
    wasPending.current = pending;
  }, [pending, target, top]);
}

/** A typical model call, one plan day or one recipe. Prod's first model
 *  answers a day in 4.3 s at the median (eval of 2026-11-26, 90 days), and a
 *  6-day plan on prod took 23.9 s in all (2026-12-16 logs). */
export const TYPICAL_CALL_MS = 4500;

/** How many typical calls a plan of `days` days waits for, one after another.
 *  The server drafts the week first (half a call) and then writes up to four
 *  days at a time (PLAN_PARALLEL_DAYS); the meals made only from home have a
 *  draft of their own. Seven days took 9 to 12 s on the real model
 *  (2026-12-20). */
export function planCalls(days: number, stockOnly: boolean): number {
  const drafts = stockOnly ? 2 : days === 1 ? 0 : 1;
  return drafts / 2 + Math.ceil(days / 4);
}

/** How often the bar moves on; its width glides for as long (the CSS). */
export const WAIT_TICK_MS = 500;

/** How full the wait's bar is, in percent, `elapsedMs` into a run that
 *  typically takes `typicalMs`. A plan is one request that reports nothing
 *  until it is done, so the bar follows the clock: 60 at the typical time,
 *  then creeping toward 90. Only a finished run reaches 100. */
export function waitFill(elapsedMs: number, typicalMs: number): number {
  return 90 * (1 - 3 ** (-Math.max(0, elapsedMs) / typicalMs));
}

/** The bar of a run started at `startedAt` (Date.now()) that makes `calls`
 *  model calls, ticking while it runs; 100 once `done`. Read off the clock,
 *  so a wait remounted by a mode tab carries on where it was. */
export function useWaitFill(startedAt: number, calls: number, done: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (done) return;
    const id = window.setInterval(() => setNow(Date.now()), WAIT_TICK_MS);
    return () => window.clearInterval(id);
  }, [done]);
  return done ? 100 : waitFill(now - startedAt, calls * TYPICAL_CALL_MS);
}

/** How long a finished wait stays up with its bar full, so the bar is seen to
 *  complete before the result takes its place. */
export const WAIT_DONE_HOLD_MS = 500;

/** The wait screen of a generate mutation. It shows once the run has been
 *  pending for WAIT_SCREEN_DELAY_MS. A run that succeeds keeps it up for
 *  WAIT_DONE_HOLD_MS more with `done` set, so its bar fills, and then its
 *  result takes the form's place: the focus goes to `result` (its heading),
 *  at the top of the page. One that fails or is reset drops it at once, back
 *  to the form and its error, the focus on `button` (useFocusAfterWait). */
export function useWaitScreen(
  run: { isPending: boolean; isSuccess: boolean; submittedAt: number },
  button: RefObject<HTMLButtonElement | null>,
  result: RefObject<HTMLElement | null>,
): { shown: boolean; done: boolean } {
  const late = usePendingFor(run.isPending, run.submittedAt);
  const [wasLate, setWasLate] = useState(late);
  const [heldRun, setHeldRun] = useState<number | null>(null);
  // Set while rendering, not in an effect: an effect would commit one frame
  // without the screen and remount it, focus and all, for the hold.
  if (late !== wasLate) {
    setWasLate(late);
    if (!late && run.isSuccess) setHeldRun(run.submittedAt);
  }
  useEffect(() => {
    if (heldRun === null) return;
    const id = window.setTimeout(() => setHeldRun(null), WAIT_DONE_HOLD_MS);
    return () => window.clearTimeout(id);
  }, [heldRun]);
  const done = heldRun === run.submittedAt;
  useFocusAfterWait(run.isPending || done, run.isSuccess ? result : button, run.isSuccess);
  return { shown: late || done, done };
}
