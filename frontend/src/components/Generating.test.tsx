import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useRef, useState } from 'react';
import { Generating } from './Generating';
import {
  TYPICAL_CALL_MS,
  WAIT_DONE_HOLD_MS,
  WAIT_SCREEN_DELAY_MS,
  WAIT_TICK_MS,
  useFocusAfterWait,
  usePendingFor,
  planCalls,
  useWaitFill,
  useWaitScreen,
  waitFill,
} from '../hooks/useWait';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { setMobileViewport } from '../test/media';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import styles from './Generating.module.css';

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
});

const rows = [
  { label: 'Length', value: '3 days' },
  { label: 'People', value: '2' },
];

/** A run that has just started. */
const running = () => ({ startedAt: Date.now(), calls: 1, done: false });

describe('Generating', () => {
  it('says what is happening, takes the focus, and lists what was asked', () => {
    render(<Generating title="Making your meal plan" explainer="A minute or two." rows={rows} note="Nothing leaves the fridge." {...running()} />);
    const title = screen.getByRole('heading', { name: 'Making your meal plan' });
    expect(title).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Generating');
    const asked = screen.getByRole('region', { name: 'Your request' });
    expect(asked.querySelectorAll('dt')).toHaveLength(2);
    expect(screen.getByText('3 days').tagName).toBe('DD');
    expect(screen.getByText('Nothing leaves the fridge.')).toHaveClass(styles.note);
  });

  it('fills its bar with the clock but claims no value, since nothing reports real progress', () => {
    vi.useFakeTimers();
    try {
      const run = running();
      const { rerender } = render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...run} />);
      const bar = screen.getByRole('progressbar', { name: 'Making your meal plan' });
      // Indeterminate: a value read off the clock would be a guess.
      expect(bar).toHaveAttribute('aria-valuetext', 'In progress');
      expect(bar).not.toHaveAttribute('aria-valuenow');
      const fill = bar.firstElementChild as HTMLElement;
      expect(parseFloat(fill.style.width)).toBe(0);

      act(() => vi.advanceTimersByTime(TYPICAL_CALL_MS));
      expect(parseFloat(fill.style.width)).toBeCloseTo(60, 5);
      expect(fill).not.toHaveClass(styles.done);

      rerender(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...run} done />);
      expect(fill.style.width).toBe('100%');
      expect(fill).toHaveClass(styles.done);
      expect(bar).not.toHaveAttribute('aria-valuenow');
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws the sheen only where motion is welcome, and moves the fill everywhere', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/Generating.module.css'), 'utf-8');
    const motion = css.match(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(motion).toMatch(/\.fill \{[^}]*animation: sheen /);
    // Every band and every animation sits in that block, the dark band too.
    expect(css.match(/animation:|background-image:/g)?.length).toBe(motion.match(/animation:|background-image:/g)?.length);
    expect(motion).toMatch(/data-theme="dark"\]\) \.fill \{[^}]*background-image:/);
    // The fill itself, outside it, glides with the clock for everyone.
    const fill = css.match(/\n\.fill \{([^}]*)\}/)?.[1] ?? '';
    expect(fill).toMatch(/transition: width /);
  });

  it('takes the focus from a hidden Generate button, never from a control in view', () => {
    // A mode tab the user just pressed to come back to the wait keeps it.
    const tab = render(<button type="button">Plan ahead</button>);
    screen.getByRole('button', { name: 'Plan ahead' }).focus();
    const wait = render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...running()} />);
    expect(screen.getByRole('button', { name: 'Plan ahead' })).toHaveFocus();
    wait.unmount();
    tab.unmount();

    // The Generate button that started it sits in the hidden form.
    render(<div hidden><button type="button">Generate</button></div>);
    screen.getByRole('button', { name: 'Generate', hidden: true }).focus();
    render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...running()} />);
    expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus();
  });

  it("starts the page at its top when it takes the form's place", () => {
    // A phone was scrolled down to Generate. The heading taking the focus
    // scrolled only as far as it, and the wait sat part way down the page.
    const scrollTo = vi.spyOn(window, 'scrollTo');
    render(<div hidden><button type="button">Generate</button></div>);
    screen.getByRole('button', { name: 'Generate', hidden: true }).focus();
    render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...running()} />);
    expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('leaves the focus and the page alone on a screen the user has left, and beside a control in view', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo');
    // Left New before the wait came up: it comes up hidden.
    const left = render(<div hidden><Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...running()} /></div>);
    expect(document.body).toHaveFocus();
    left.unmount();
    // Back to the wait through a mode tab: the tab keeps the focus.
    render(<button type="button">Plan ahead</button>);
    screen.getByRole('button', { name: 'Plan ahead' }).focus();
    render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" {...running()} />);
    expect(screen.getByRole('button', { name: 'Plan ahead' })).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('lays the rows side by side on a desktop only', () => {
    const { container, unmount } = render(<Generating title="T" explainer="E" rows={rows} note="N" {...running()} />);
    expect(container.firstChild).toHaveClass(styles.wide);
    unmount();
    setMobileViewport(true);
    const phone = render(<Generating title="T" explainer="E" rows={rows} note="N" {...running()} />);
    expect(phone.container.firstChild).not.toHaveClass(styles.wide);
  });

  it('speaks Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = render(<Generating title="Vytváříme recept" explainer="Chvíli to potrvá." rows={[]} note="Nic." {...running()} />);
    expect(screen.getByText('Generuje se')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Vaše zadání' })).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Vytváříme recept' });
    expect(bar).toHaveAttribute('aria-valuetext', 'Probíhá');
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe('waitFill', () => {
  it('is 60 at the typical time and creeps toward 90, never reaching 100', () => {
    expect(waitFill(0, 10_000)).toBe(0);
    expect(waitFill(10_000, 10_000)).toBeCloseTo(60, 10);
    expect(waitFill(20_000, 10_000)).toBeCloseTo(80, 10);
    // The LLM chain gives up at 150 s: even a one-call run is still short of 90 there.
    expect(waitFill(150_000, TYPICAL_CALL_MS)).toBeLessThanOrEqual(90);
    expect(waitFill(150_000, TYPICAL_CALL_MS)).toBeGreaterThan(89);
    // A clock that reads before the start does not run the bar backwards.
    expect(waitFill(-5_000, 10_000)).toBe(0);
  });
});

describe('planCalls', () => {
  it('waits for rounds of four days, and for a second draft of a plan made from home', () => {
    expect([1, 2, 4, 5, 7].map((days) => planCalls(days, false))).toEqual([1, 1.5, 1.5, 2.5, 2.5]);
    expect([1, 7].map((days) => planCalls(days, true))).toEqual([2, 3]);
  });
});

describe('useWaitFill', () => {
  afterEach(() => vi.useRealTimers());

  it('moves on every tick, only forward, and fills up only when done', () => {
    vi.useFakeTimers();
    const start = Date.now();
    const { result, rerender } = renderHook(
      ({ startedAt, done }: { startedAt: number; done: boolean }) => useWaitFill(startedAt, 3, done),
      { initialProps: { startedAt: start, done: false } },
    );
    const seen = [result.current];
    // Past the 150 s chain budget.
    for (let ms = 0; ms < 160_000; ms += WAIT_TICK_MS) {
      act(() => vi.advanceTimersByTime(WAIT_TICK_MS));
      seen.push(result.current);
    }
    expect(seen[1]).toBeGreaterThan(seen[0]);
    expect(seen.every((v, i) => i === 0 || v >= seen[i - 1])).toBe(true);
    expect(Math.max(...seen)).toBeLessThan(100);
    // Three calls: 60 at three typical calls.
    expect(seen[(3 * TYPICAL_CALL_MS) / WAIT_TICK_MS]).toBeCloseTo(60, 5);

    rerender({ startedAt: start, done: true });
    expect(result.current).toBe(100);
    // Done stops the clock: no more ticks.
    expect(vi.getTimerCount()).toBe(0);

    // The next run starts from empty, not from the last one's bar.
    rerender({ startedAt: Date.now(), done: false });
    expect(result.current).toBe(0);
  });

  it('carries on where it was when the wait is remounted, e.g. by a mode tab', () => {
    vi.useFakeTimers();
    const start = Date.now();
    const first = renderHook(() => useWaitFill(start, 1, false));
    act(() => vi.advanceTimersByTime(TYPICAL_CALL_MS));
    const before = first.result.current;
    first.unmount();
    const again = renderHook(() => useWaitFill(start, 1, false));
    expect(again.result.current).toBeCloseTo(before, 5);
  });
});

describe('usePendingFor', () => {
  it('turns true only once a run has been pending for the delay, and waits again for the next run', () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(
        ({ pending, at }: { pending: boolean; at: number }) => usePendingFor(pending, at),
        { initialProps: { pending: true, at: 1 } },
      );
      expect(result.current).toBe(false);
      act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS - 1));
      expect(result.current).toBe(false);
      act(() => vi.advanceTimersByTime(1));
      expect(result.current).toBe(true);

      rerender({ pending: false, at: 1 });
      expect(result.current).toBe(false);
      // A new run starts from nothing, not from the last one's state.
      rerender({ pending: true, at: 2 });
      expect(result.current).toBe(false);
      act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS));
      expect(result.current).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useWaitScreen', () => {
  afterEach(() => vi.useRealTimers());

  type Run = { isPending: boolean; isSuccess: boolean; submittedAt: number };
  const pending = (submittedAt: number): Run => ({ isPending: true, isSuccess: false, submittedAt });

  /** The form, its wait and the result in its place, as MealPlanner and
   *  CookNowForm lay them out. */
  function Screen({ run }: { run: Run }) {
    const button = useRef<HTMLButtonElement>(null);
    const result = useRef<HTMLHeadingElement>(null);
    const wait = useWaitScreen(run, button, result);
    const landed = run.isSuccess && !wait.shown;
    return (
      <>
        <div hidden={wait.shown || landed}><button ref={button} type="button">Generate</button></div>
        {wait.shown && (
          <Generating title="Making your meal plan" explainer="E" rows={[]} note="N" startedAt={run.submittedAt} calls={1} done={wait.done} />
        )}
        {landed && <h2 ref={result} tabIndex={-1}>Your plan</h2>}
      </>
    );
  }

  it('holds a successful wait with its bar full, then hands the focus to the result, at the top', () => {
    vi.useFakeTimers();
    const scrollTo = vi.spyOn(window, 'scrollTo');
    const at = Date.now();
    const { rerender } = render(<Screen run={pending(at)} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS));
    const bar = screen.getByRole('progressbar');
    const fill = bar.firstElementChild as HTMLElement;
    expect(parseFloat(fill.style.width)).toBeLessThan(90);
    expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus();

    rerender(<Screen run={{ isPending: false, isSuccess: true, submittedAt: at }} />);
    // The same bar, not a remount: it fills up where it is.
    expect(screen.getByRole('progressbar')).toBe(bar);
    expect(fill.style.width).toBe('100%');
    expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus();

    act(() => vi.advanceTimersByTime(WAIT_DONE_HOLD_MS - 1));
    expect(screen.getByRole('progressbar')).toBe(bar);
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('progressbar')).toBeNull();
    // Not back to Generate: the form is gone, the result has taken its place.
    expect(screen.getByRole('heading', { name: 'Your plan' })).toHaveFocus();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('gives the focus back to Generate when the run fails, and leaves the scroll alone', () => {
    vi.useFakeTimers();
    const { rerender } = render(<Screen run={pending(1)} />);
    act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS));
    expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus();
    // From here: the wait itself starts at the top (Generating).
    const scrollTo = vi.spyOn(window, 'scrollTo');
    rerender(<Screen run={{ isPending: false, isSuccess: false, submittedAt: 1 }} />);
    expect(screen.getByRole('button', { name: 'Generate' })).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leaves the focus and the scroll alone when the result lands on a screen the user has left', () => {
    vi.useFakeTimers();
    const scrollTo = vi.spyOn(window, 'scrollTo');
    const { rerender } = render(<div hidden><Screen run={pending(1)} /></div>);
    rerender(<div hidden><Screen run={{ isPending: false, isSuccess: true, submittedAt: 1 }} /></div>);
    expect(document.body).toHaveFocus();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('drops a failed or reset run at once, with no full bar', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ run }: { run: Run }) => useWaitScreen(run, { current: null }, { current: null }), {
      initialProps: { run: pending(1) },
    });
    act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS));
    expect(result.current).toEqual({ shown: true, done: false });
    // An error and mutation.reset() look the same here: not pending, no success.
    rerender({ run: { isPending: false, isSuccess: false, submittedAt: 1 } });
    expect(result.current).toEqual({ shown: false, done: false });
    act(() => vi.advanceTimersByTime(WAIT_DONE_HOLD_MS));
    expect(result.current).toEqual({ shown: false, done: false });
  });

  it('never flashes the wait for a quick answer, a success included', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ run }: { run: Run }) => useWaitScreen(run, { current: null }, { current: null }), {
      initialProps: { run: pending(1) },
    });
    act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS - 100));
    rerender({ run: { isPending: false, isSuccess: true, submittedAt: 1 } });
    expect(result.current).toEqual({ shown: false, done: false });
  });

  it('lets a new run wait afresh after a held one', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ run }: { run: Run }) => useWaitScreen(run, { current: null }, { current: null }), {
      initialProps: { run: pending(1) },
    });
    act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS));
    rerender({ run: { isPending: false, isSuccess: true, submittedAt: 1 } });
    expect(result.current).toEqual({ shown: true, done: true });
    rerender({ run: pending(2) });
    expect(result.current).toEqual({ shown: false, done: false });
    act(() => vi.advanceTimersByTime(WAIT_SCREEN_DELAY_MS));
    expect(result.current).toEqual({ shown: true, done: false });
  });
});

describe('useFocusAfterWait', () => {
  function Harness({ start = true }: { start?: boolean }) {
    const [pending, setPending] = useState(start);
    const button = useRef<HTMLButtonElement>(null);
    useFocusAfterWait(pending, button);
    return (
      <>
        <input aria-label="Elsewhere" />
        <button type="button" onClick={() => setPending(false)}>Finish</button>
        <button ref={button} type="button">Generate</button>
      </>
    );
  }

  it('gives the focus back to Generate when it was lost with the wait', () => {
    render(<Harness />);
    // Nothing holds the focus, as when the wait's heading unmounts.
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByRole('button', { name: 'Generate' })).toHaveFocus();
  });

  it('does nothing on mount when no wait is running', () => {
    render(<Harness start={false} />);
    expect(screen.getByRole('button', { name: 'Generate' })).not.toHaveFocus();
  });

  it('leaves the focus where the user put it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const elsewhere = screen.getByLabelText('Elsewhere');
    await user.click(elsewhere);
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(elsewhere).toHaveFocus();
  });
});
