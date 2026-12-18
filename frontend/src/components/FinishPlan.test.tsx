import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import * as AuthCtx from '../contexts/AuthContext';
import { FinishPlan } from './FinishPlan';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { setMobileViewport } from '../test/media';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { addDaysISO, todayISO } from '../utils/planDates';
import type { AuthState, MealPlanSummary, StockItem } from '../types';

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
}));

import { authFetch, fetchUserProfile } from '../api';

const mockedAuthFetch = vi.mocked(authFetch);
const mockedProfile = vi.mocked(fetchUserProfile);

const PLAN_ID = 7;
const PLAN: MealPlanSummary = {
  id: PLAN_ID, status: 'active', created_at: '2026-12-01T10:00:00Z', days: 7, meals_per_day: 3,
  people_count: 2, start_date: '2026-12-03', total_meals: 21, cooked_meals: 5, finished_at: null,
};
const PAST = addDaysISO(todayISO(), -3);
const YOGURT: StockItem = { name: 'Yogurt', quantity_grams: 500, need_to_use: false, expiration_date: PAST, date_kind: 'best_before' };
const MILK: StockItem = { name: 'Milk', quantity_grams: 1000, need_to_use: false, expiration_date: PAST, date_kind: 'use_by' };
const HAM: StockItem = { name: 'Ham', quantity_grams: 200, need_to_use: false, expiration_date: PAST, date_kind: 'estimated_ai' };

const reply = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response;

type Init = { method?: string; body?: string };

/** GET /plan, the preview and the finish, as the server answers them. */
function mockServer({
  returned = 16,
  pastDate = [YOGURT, MILK, HAM],
  finish = () => reply({ status: 'finished', finished_at: '2026-12-18T10:00:00Z', returned_meals: returned }),
  preview = () => reply({ returned_meals: returned, past_date: pastDate }),
}: {
  returned?: number;
  pastDate?: StockItem[];
  finish?: () => Response | Promise<Response>;
  preview?: () => Response | Promise<Response>;
} = {}) {
  mockedAuthFetch.mockImplementation((async (url: string, opts?: Init) => {
    if (url === '/plan') return reply([PLAN]);
    if (url === `/plan/${PLAN_ID}/finish/preview`) return preview();
    if (url === `/plan/${PLAN_ID}/finish` && opts?.method === 'POST') return finish();
    throw new Error(`unexpected ${url}`);
  }) as typeof authFetch);
}

/** The bodies of every finish POST sent. */
const finishBodies = () =>
  mockedAuthFetch.mock.calls
    .filter(([url, opts]) => url === `/plan/${PLAN_ID}/finish` && (opts as Init | undefined)?.method === 'POST')
    .map(([, opts]) => JSON.parse((opts as Init).body ?? 'null'));

function setProfile(wasteTracking: boolean) {
  mockedProfile.mockResolvedValue({ id: 1, waste_tracking_enabled: wasteTracking } as Awaited<ReturnType<typeof fetchUserProfile>>);
}

function renderScreen(onClose = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const user = userEvent.setup();
  render(
    <>
      <button type="button">opener</button>
      <FinishPlan planId={PLAN_ID} onClose={onClose} />
    </>,
    { wrapper },
  );
  return { user, onClose };
}

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  mockedAuthFetch.mockReset();
  mockedProfile.mockReset();
  vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({ userId: 1 } as unknown as AuthState);
});

describe('FinishPlan — what finishing does', () => {
  it('says it before anything happens, from the server preview', async () => {
    setProfile(false);
    mockServer({ returned: 16 });
    renderScreen();

    expect(await screen.findByText(/for 16 uncooked meals goes back into it/)).toBeInTheDocument();
    expect(screen.getByText(/can't be edited or marked cooked/)).toBeInTheDocument();
    expect(screen.getByText(/You can reopen it later\. The food for uncooked meals is then taken from the fridge again/)).toBeInTheDocument();
    // The plan it is about, from the plan list.
    expect(await screen.findByText(/5 of 21 cooked/)).toBeInTheDocument();
    // Opening the screen wrote nothing.
    expect(finishBodies()).toEqual([]);
  });

  it('says nothing goes back when no uncooked meal took food', async () => {
    setProfile(false);
    mockServer({ returned: 0 });
    renderScreen();
    expect(await screen.findByText(/Nothing goes back to the fridge/)).toBeInTheDocument();
  });

  it('finishes with no answers, and without asking, when waste tracking is off', async () => {
    // Opt-in: with it off the past-date question never appears, even with
    // food past its date in the fridge (the Settings hint promises it).
    setProfile(false);
    mockServer();
    const { user, onClose } = renderScreen();
    await screen.findByText(/for 16 uncooked meals/);

    expect(screen.queryByText('Anything past its date?')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(finishBodies()).toEqual([{ past_date: [] }]);
  });

  it('Back and Escape close it without finishing', async () => {
    setProfile(true);
    mockServer();
    const { user, onClose } = renderScreen();
    await screen.findByText('Yogurt');

    await user.click(screen.getByRole('button', { name: 'Back without finishing' }));
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(2);
    expect(finishBodies()).toEqual([]);
  });
});

describe('FinishPlan — food past its date', () => {
  it('lists the preview items with their date kinds when waste tracking is on', async () => {
    setProfile(true);
    mockServer();
    renderScreen();

    const section = (await screen.findByRole('heading', { name: 'Anything past its date?' })).closest('section')!;
    expect(within(section).getByText(/3 items in your fridge are past the date/)).toBeInTheDocument();
    expect(within(section).getByText(/"Ask where food went" is on in Settings/)).toBeInTheDocument();
    for (const name of ['Yogurt', 'Milk', 'Ham']) {
      expect(within(section).getByRole('group', { name })).toBeInTheDocument();
    }
    expect(within(section).getByText(/^Best before /)).toBeInTheDocument();
    expect(within(section).getByText(/^Use by /)).toBeInTheDocument();
    expect(within(section).getByText(/^Estimate: /)).toBeInTheDocument();
  });

  it('offers Keep only for a best-before date', async () => {
    setProfile(true);
    mockServer();
    renderScreen();
    await screen.findByText('Yogurt');

    const keep = (name: string) =>
      within(screen.getByRole('group', { name })).getByRole('button', { name: /^Keep/ });
    expect(keep('Yogurt')).toBeEnabled();
    expect(keep('Milk')).toBeDisabled();
    expect(keep('Ham')).toBeDisabled();
    // Each refusal says why, and Keep says what it does: the date a week on.
    expect(screen.getByText(/A use-by date does not move/)).toBeInTheDocument();
    expect(screen.getByText(/Only a best-before date from the pack can be kept/)).toBeInTheDocument();
    expect(screen.getByText(/Keep moves its date to /)).toBeInTheDocument();
    // Thrown out is always offered.
    for (const name of ['Yogurt', 'Milk', 'Ham']) {
      expect(within(screen.getByRole('group', { name })).getByRole('button', { name: 'Threw it out' })).toBeEnabled();
    }
  });

  it('sends the answers with the finish, by name and date, and only the answered ones', async () => {
    setProfile(true);
    mockServer();
    const { user, onClose } = renderScreen();
    await screen.findByText('Yogurt');

    const keepYogurt = within(screen.getByRole('group', { name: 'Yogurt' })).getByRole('button', { name: /^Keep/ });
    const binMilk = within(screen.getByRole('group', { name: 'Milk' })).getByRole('button', { name: 'Threw it out' });
    const binHam = within(screen.getByRole('group', { name: 'Ham' })).getByRole('button', { name: 'Threw it out' });
    await user.click(keepYogurt);
    await user.click(binMilk);
    expect(keepYogurt).toHaveAttribute('aria-pressed', 'true');
    // A second press takes an answer back.
    await user.click(binHam);
    await user.click(binHam);
    expect(binHam).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(finishBodies()).toEqual([
      {
        past_date: [
          { name: 'Yogurt', expiration_date: PAST, choice: 'still_fine' },
          { name: 'Milk', expiration_date: PAST, choice: 'thrown_out' },
        ],
      },
    ]);
  });

  it('Skip finishes and leaves the fridge as it is, answers or not', async () => {
    setProfile(true);
    mockServer();
    const { user, onClose } = renderScreen();
    await screen.findByText('Yogurt');

    await user.click(within(screen.getByRole('group', { name: 'Milk' })).getByRole('button', { name: 'Threw it out' }));
    await user.click(screen.getByRole('button', { name: 'Skip' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(finishBodies()).toEqual([{ past_date: [] }]);
  });

  it('asks nothing when nothing is past its date', async () => {
    setProfile(true);
    mockServer({ pastDate: [] });
    renderScreen();
    await screen.findByText(/for 16 uncooked meals/);
    expect(screen.queryByText('Anything past its date?')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
  });

  it('waits for the question before Finish can be pressed, so the list never lands under the cursor', async () => {
    setProfile(true);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    mockServer({ preview: async () => { await held; return reply({ returned_meals: 2, past_date: [YOGURT] }); } });
    renderScreen();

    const finish = await screen.findByRole('button', { name: 'Finish Plan' });
    // Wait for the profile, so "asking" is known, then check the hold.
    await waitFor(() => expect(mockedProfile).toHaveBeenCalled());
    await waitFor(() => expect(finish).toBeDisabled());
    release();
    await screen.findByText('Yogurt');
    expect(finish).toBeEnabled();
  });

  it('still finishes when the fridge check fails, and says so', async () => {
    setProfile(true);
    mockServer({ preview: () => reply({ detail: 'boom' }, 500) });
    const { user, onClose } = renderScreen();

    expect(await screen.findByText(/Couldn't check the fridge for food past its date/)).toBeInTheDocument();
    // The effect line falls back to a sentence without a count.
    expect(screen.getByText('What was taken from the fridge for uncooked meals goes back into it.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('FinishPlan — failure, focus and language', () => {
  it('a failed finish stays open and says nothing changed', async () => {
    setProfile(false);
    mockServer({ finish: () => reply({}, 500) });
    const { user, onClose } = renderScreen();
    await screen.findByText(/for 16 uncooked meals/);

    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn't finish the plan\. Nothing changed/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a refusal shows the server's own sentence", async () => {
    setProfile(false);
    mockServer({ finish: () => reply({ detail: 'This plan was deleted on another device.' }, 404) });
    const { user } = renderScreen();
    await screen.findByText(/for 16 uncooked meals/);

    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This plan was deleted on another device.');
  });

  it('opens on Back, keeps Tab inside, and is full screen on a phone', async () => {
    setMobileViewport(true);
    setProfile(true);
    mockServer();
    const { user } = renderScreen();
    await screen.findByText('Yogurt');

    const back = screen.getByRole('button', { name: 'Back without finishing' });
    expect(back).toHaveFocus();
    // Shift+Tab off the first control wraps to the last, never to the page.
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Finish Plan' })).toHaveFocus();
    await user.tab();
    expect(back).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Finish Plan' })).toBeInTheDocument();
  });

  it('hands the focus back to what opened it', async () => {
    setProfile(false);
    mockServer();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>open finish</button>
          {open && <FinishPlan planId={PLAN_ID} onClose={() => setOpen(false)} />}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Host />, { wrapper });
    const opener = screen.getByRole('button', { name: 'open finish' });
    await user.click(opener);
    await user.click(await screen.findByRole('button', { name: 'Back without finishing' }));
    expect(opener).toHaveFocus();
  });

  it('is all Czech in Czech', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    setProfile(true);
    mockServer();
    renderScreen();
    await screen.findByText('Yogurt');
    expect(screen.getByRole('heading', { name: 'Co se stane' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Něco po datu?' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(screen.getByRole('dialog'))).toEqual([]);
  });
});
