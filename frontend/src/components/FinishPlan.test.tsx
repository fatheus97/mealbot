import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import * as AuthCtx from '../contexts/AuthContext';
import { FinishPlan } from './FinishPlan';
import { useFinishPlan } from '../hooks/useServerState';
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
  people_count: 2, start_date: '2026-12-03', total_meals: 21, meals_to_cook: 21, cooked_meals: 5, finished_at: null,
};
const TODAY = todayISO();
const PAST = addDaysISO(TODAY, -3);
const VERSION = '1:5';
const YOGURT: StockItem = { name: 'Yogurt', quantity_grams: 500, need_to_use: false, expiration_date: PAST, date_kind: 'best_before' };
const MILK: StockItem = { name: 'Milk', quantity_grams: 1000, need_to_use: false, expiration_date: PAST, date_kind: 'use_by' };
const HAM: StockItem = { name: 'Ham', quantity_grams: 200, need_to_use: false, expiration_date: PAST, date_kind: 'estimated_ai' };

const reply = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response;

type Init = { method?: string; body?: string };

/** GET /plan, the preview and the finish (of any plan), as the server answers them. */
function mockServer({
  returned = 16,
  pastDate = [YOGURT, MILK, HAM],
  finish = () => reply({ status: 'finished', finished_at: '2026-12-18T10:00:00Z', returned_meals: returned }),
  preview = () => reply({ returned_meals: returned, past_date: pastDate, fridge_version: VERSION }),
  plans = () => [PLAN],
}: {
  returned?: number;
  pastDate?: StockItem[];
  finish?: () => Response | Promise<Response>;
  preview?: () => Response | Promise<Response>;
  plans?: () => MealPlanSummary[];
} = {}) {
  mockedAuthFetch.mockImplementation((async (url: string, opts?: Init) => {
    if (url === '/plan') return reply(plans());
    if (url.startsWith(`/plan/${PLAN_ID}/finish/preview`)) return preview();
    if (/^\/plan\/\d+\/finish$/.test(url) && opts?.method === 'POST') return finish();
    throw new Error(`unexpected ${url}`);
  }) as typeof authFetch);
}

const previewCalls = () =>
  mockedAuthFetch.mock.calls.filter(([url]) => String(url).startsWith(`/plan/${PLAN_ID}/finish/preview`));

/** One answer as the screen sends it: the row as shown, and the choice. */
const row = (item: StockItem, choice: string | null) => ({
  name: item.name,
  expiration_date: item.expiration_date,
  quantity_grams: item.quantity_grams,
  date_kind: item.date_kind,
  choice,
});

/** The bodies of every finish POST sent. */
const finishBodies = () =>
  mockedAuthFetch.mock.calls
    .filter(([url, opts]) => url === `/plan/${PLAN_ID}/finish` && (opts as Init | undefined)?.method === 'POST')
    .map(([, opts]) => JSON.parse((opts as Init).body ?? 'null'));

function setProfile(wasteTracking: boolean) {
  mockedProfile.mockResolvedValue({ id: 1, waste_tracking_enabled: wasteTracking } as Awaited<ReturnType<typeof fetchUserProfile>>);
}

function renderScreen(onClose = vi.fn(), extra?: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const user = userEvent.setup();
  render(
    <>
      <button type="button">opener</button>
      <FinishPlan planId={PLAN_ID} onClose={onClose} />
      {extra}
    </>,
    { wrapper },
  );
  return { user, onClose, queryClient };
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

    expect(await screen.findByText(/^The food for 16 uncooked meals stays in the fridge\./)).toBeInTheDocument();
    expect(screen.getByText(/can't be edited or marked cooked/)).toBeInTheDocument();
    expect(screen.getByText('You can reopen the plan later.')).toBeInTheDocument();
    // The plan it is about, from the plan list.
    expect(await screen.findByText(/5 of 21 cooked/)).toBeInTheDocument();
    // Opening the screen wrote nothing.
    expect(finishBodies()).toEqual([]);
  });

  it.each([['with days ahead', 1, true], ['on its last day', 0, false], ['when it is over', -1, false]])(
    'says that the plan is not over yet only %s', async (_when, daysLeft, said) => {
      setProfile(false);
      mockServer({ plans: () => [{ ...PLAN, start_date: addDaysISO(TODAY, daysLeft - PLAN.days + 1) }] });
      renderScreen();
      expect(await screen.findByText(/5 of 21 cooked/)).toBeInTheDocument();
      expect(screen.queryAllByText(/^This plan isn't over yet: its last day is \w+, \w+ \d+\./)).toHaveLength(said ? 1 : 0);
    });

  it('says the fridge stays as it is when everything was cooked', async () => {
    setProfile(false);
    mockServer({ returned: 0 });
    renderScreen();
    expect(await screen.findByText('The food for these meals has already been taken out of the fridge.')).toBeInTheDocument();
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
    expect(finishBodies()).toEqual([{ today: TODAY, past_date: [] }]);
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

  it('sends one answer per row, in order, with the fridge they are about', async () => {
    setProfile(true);
    mockServer();
    const { user, onClose } = renderScreen();
    await screen.findByText('Yogurt');

    const keepYogurt = within(screen.getByRole('group', { name: 'Yogurt' })).getByRole('button', { name: /^Keep/ });
    const binMilk = within(screen.getByRole('group', { name: 'Milk' })).getByRole('button', { name: 'Threw it out' });
    const binHam = within(screen.getByRole('group', { name: 'Ham' })).getByRole('button', { name: 'Threw it out' });
    const ateHam = within(screen.getByRole('group', { name: 'Ham' })).getByRole('button', { name: 'Ate it' });
    await user.click(keepYogurt);
    await user.click(binMilk);
    expect(keepYogurt).toHaveAttribute('aria-pressed', 'true');
    // A second press takes an answer back.
    await user.click(binHam);
    await user.click(binHam);
    expect(binHam).toHaveAttribute('aria-pressed', 'false');
    // Another answer takes the place of the one before it.
    await user.click(binMilk);
    await user.click(ateHam);
    expect(binMilk).toHaveAttribute('aria-pressed', 'false');
    await user.click(within(screen.getByRole('group', { name: 'Ham' })).getByRole('button', { name: 'Threw it out' }));
    await user.click(ateHam);
    expect(binHam).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(finishBodies()).toEqual([
      {
        today: TODAY,
        fridge_version: VERSION,
        past_date: [row(YOGURT, 'still_fine'), row(MILK, null), row(HAM, 'eaten')],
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
    expect(finishBodies()).toEqual([{ today: TODAY, past_date: [] }]);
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
    expect(screen.getByText('The food for uncooked meals stays in the fridge.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('FinishPlan — answers stay with the rows the user saw', () => {
  const pressed = (group: HTMLElement) =>
    within(group).queryAllByRole('button', { pressed: true }).map((b) => b.textContent);

  it('answers two rows with one name and date one by one', async () => {
    // PUT /fridge does not merge, so two such rows can stand side by side.
    const small: StockItem = { ...YOGURT, name: 'Eggs', quantity_grams: 120 };
    const big: StockItem = { ...YOGURT, name: 'Eggs', quantity_grams: 240 };
    setProfile(true);
    mockServer({ pastDate: [small, big] });
    const { user, onClose } = renderScreen();
    await screen.findAllByText('Eggs');

    const [first, second] = screen.getAllByRole('group', { name: 'Eggs' });
    await user.click(within(first).getByRole('button', { name: 'Threw it out' }));
    expect(pressed(second)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(finishBodies()[0].past_date).toEqual([row(small, 'thrown_out'), row(big, null)]);
  });

  it("asks for the preview on the user's day", async () => {
    setProfile(true);
    mockServer();
    renderScreen();
    await screen.findByText('Yogurt');
    expect(previewCalls().map(([url]) => url)).toEqual([`/plan/${PLAN_ID}/finish/preview?today=${TODAY}`]);
  });

  it('keeps the list still while it is open', async () => {
    setProfile(true);
    mockServer();
    renderScreen();
    await screen.findByText('Yogurt');

    // Back online, back in focus: the list the user is answering stays put.
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    focusManager.setFocused(undefined);
    await new Promise((r) => setTimeout(r, 0));

    expect(previewCalls()).toHaveLength(1);
  });

  it('a list that changes under the answers clears them; the same list keeps them', async () => {
    setProfile(true);
    let pastDate = [YOGURT, MILK];
    mockServer({ preview: () => reply({ returned_meals: 1, past_date: pastDate, fridge_version: VERSION }) });
    const { user, queryClient } = renderScreen();
    await screen.findByText('Yogurt');
    await user.click(within(screen.getByRole('group', { name: 'Yogurt' })).getByRole('button', { name: /^Keep/ }));

    await queryClient.invalidateQueries({ queryKey: ['finishPreview'] });
    await waitFor(() => expect(previewCalls()).toHaveLength(2));
    expect(pressed(screen.getByRole('group', { name: 'Yogurt' }))).toEqual(['Keep · +1\u00a0week']);

    pastDate = [MILK, YOGURT];
    await queryClient.invalidateQueries({ queryKey: ['finishPreview'] });
    await waitFor(() => expect(previewCalls()).toHaveLength(3));
    await waitFor(() => expect(pressed(screen.getByRole('group', { name: 'Yogurt' }))).toEqual([]));
    expect(pressed(screen.getByRole('group', { name: 'Milk' }))).toEqual([]);
  });

  it('a refusal because the fridge changed says so, reloads the list and clears the answers', async () => {
    setProfile(true);
    const changed = 'The fridge changed in the meantime, so nothing was updated. Check the list again before you finish.';
    const previews = [
      reply({ returned_meals: 2, past_date: [YOGURT, MILK], fridge_version: VERSION }),
      reply({ returned_meals: 2, past_date: [YOGURT, MILK, HAM], fridge_version: '1:6' }),
    ];
    mockServer({ preview: () => previews.shift()!, finish: () => reply({ detail: changed }, 409) });
    const { user, onClose } = renderScreen();
    await screen.findByText('Yogurt');
    await user.click(within(screen.getByRole('group', { name: 'Yogurt' })).getByRole('button', { name: /^Keep/ }));

    await user.click(screen.getByRole('button', { name: 'Finish Plan' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(changed);
    expect(await screen.findByText('Ham')).toBeInTheDocument();
    expect(pressed(screen.getByRole('group', { name: 'Yogurt' }))).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a finish of another plan reloads this one's list", async () => {
    // That finish gave food back to the fridge this list was read from.
    setProfile(true);
    mockServer();
    function Elsewhere() {
      const finish = useFinishPlan();
      return <button type="button" onClick={() => finish.mutate({ planId: PLAN_ID + 1 })}>finish another</button>;
    }
    const { user } = renderScreen(vi.fn(), <Elsewhere />);
    await screen.findByText('Yogurt');

    await user.click(screen.getByRole('button', { name: 'finish another' }));

    await waitFor(() => expect(previewCalls()).toHaveLength(2));
  });

  it('closes when its plan is finished elsewhere, without asking the server again', async () => {
    // The plan list keeps its screen mounted while hidden, and Today finishes
    // the same plan: that finish drops this plan's preview, which a screen
    // still asking would read again, only to be refused.
    setProfile(true);
    let finished = false;
    mockServer({
      plans: () => [{ ...PLAN, finished_at: finished ? '2026-12-18T10:00:00Z' : null }],
      finish: () => {
        finished = true;
        return reply({ status: 'finished', finished_at: '2026-12-18T10:00:00Z', returned_meals: 16 });
      },
    });
    function Elsewhere() {
      const finish = useFinishPlan();
      return <button type="button" onClick={() => finish.mutate({ planId: PLAN_ID })}>finish elsewhere</button>;
    }
    const { user, onClose } = renderScreen(vi.fn(), <Elsewhere />);
    await screen.findByText('Yogurt');

    await user.click(screen.getByRole('button', { name: 'finish elsewhere' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(previewCalls()).toHaveLength(1);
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
