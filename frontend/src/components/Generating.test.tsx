import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { Generating } from './Generating';
import { useFocusAfterWait, usePendingFor, WAIT_SCREEN_DELAY_MS } from '../hooks/useWait';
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

describe('Generating', () => {
  it('says what is happening, takes the focus, and lists what was asked', () => {
    render(<Generating title="Making your meal plan" explainer="A minute or two." rows={rows} note="Nothing leaves the fridge." />);
    const title = screen.getByRole('heading', { name: 'Making your meal plan' });
    expect(title).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Generating');
    // A still mark: no value is claimed, only that it is under way.
    const bar = screen.getByRole('progressbar', { name: 'Making your meal plan' });
    expect(bar).toHaveAttribute('aria-valuetext', 'In progress');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    const asked = screen.getByRole('region', { name: 'Your request' });
    expect(asked.querySelectorAll('dt')).toHaveLength(2);
    expect(screen.getByText('3 days').tagName).toBe('DD');
    expect(screen.getByText('Nothing leaves the fridge.')).toHaveClass(styles.note);
  });

  it('takes the focus from a hidden Generate button, never from a control in view', () => {
    // A mode tab the user just pressed to come back to the wait keeps it.
    const tab = render(<button type="button">Plan ahead</button>);
    screen.getByRole('button', { name: 'Plan ahead' }).focus();
    const wait = render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" />);
    expect(screen.getByRole('button', { name: 'Plan ahead' })).toHaveFocus();
    wait.unmount();
    tab.unmount();

    // The Generate button that started it sits in the hidden form.
    render(<div hidden><button type="button">Generate</button></div>);
    screen.getByRole('button', { name: 'Generate', hidden: true }).focus();
    render(<Generating title="Making your meal plan" explainer="E" rows={rows} note="N" />);
    expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus();
  });

  it('lays the rows side by side on a desktop only', () => {
    const { container, unmount } = render(<Generating title="T" explainer="E" rows={rows} note="N" />);
    expect(container.firstChild).toHaveClass(styles.wide);
    unmount();
    setMobileViewport(true);
    const phone = render(<Generating title="T" explainer="E" rows={rows} note="N" />);
    expect(phone.container.firstChild).not.toHaveClass(styles.wide);
  });

  it('speaks Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = render(<Generating title="Vytváříme recept" explainer="Chvíli to potrvá." rows={[]} note="Nic." />);
    expect(screen.getByText('Generuje se')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Vaše zadání' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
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
