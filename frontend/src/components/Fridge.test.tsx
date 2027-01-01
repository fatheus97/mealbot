import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { stubLocationReload } from '../test/location';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Fridge } from './Fridge';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { AuthProvider } from '../contexts/AuthContext';
import { setMobileViewport } from '../test/test-utils';
import type { ReactNode } from 'react';
import type { StockItem } from '../types';
import { addDaysISO, todayISO } from '../utils/planDates';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import styles from './Fridge.module.css';
import ui from '../theme/ui.module.css';
import { navigate } from '../navigation/view';
import { useUseUpStore } from '../store/useUseUpStore';

// jsdom applies no module CSS, so a rule is read from the sheet itself.
const sheet = readFileSync(resolve(process.cwd(), 'src/components/Fridge.module.css'), 'utf8');
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
};

vi.mock('./Rests', () => ({ Rests: ({ kept }: { kept: string }) => <p>{`RESTS ${kept}`}</p> }));
vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  recordWaste: vi.fn(),
  // The add modal's FoodKeeper lookup; these tests type names the table lacks.
  lookupKeepTime: vi.fn(() => Promise.resolve({ keeps: null })),
  scanReceipt: vi.fn(),
  mergeFridgeItems: vi.fn(),
}));

import { authFetch, fetchUserProfile, mergeFridgeItems, recordWaste, scanReceipt } from '../api';

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchProfile = fetchUserProfile as ReturnType<typeof vi.fn>;
const mockedRecordWaste = recordWaste as ReturnType<typeof vi.fn>;

/** A profile payload with everything the Fridge reads off it. */
function profileFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    email: 'test@test.com',
    country: null,
    language: 'English',
    measurement_system: 'metric',
    variability: 'traditional',
    include_spices: true,
    track_snacks: true,
    show_pieces: false,
    need_to_use_enabled: true,
    waste_tracking_enabled: false,
    onboarding_completed: true,
    is_admin: false,
    default_day_layout: null,
    ...overrides,
  };
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

function loginUser() {
  localStorage.setItem('mealbot_token', 'test-token');
  localStorage.setItem('mealbot_user_id', '1');
  localStorage.setItem('mealbot_user_email', 'test@test.com');
  localStorage.setItem('mealbot_is_subscribed', 'true');
}

beforeEach(() => {
  stubLocationReload();
  // The item editor is a screen of its own; every test starts on the list.
  window.history.replaceState(null, '', '/app/fridge');
});

describe('Fridge', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('leaves no untranslated English when switched to Czech (logged out)', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = render(<Fridge />, { wrapper: createWrapper() });
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('leaves no untranslated English with items, on desktop AND mobile', async () => {
    // The logged-out case above renders two strings. Everything else — the
    // table headers, the sort chips, the cards, the batch counts, the
    // use-soon badge — needs a populated fridge, and the desktop table and
    // the mobile cards are entirely separate JSX branches.
    for (const mobile of [false, true]) {
      loginUser();
      setMobileViewport(mobile);
      useLocaleStore.setState({ locale: 'cs', explicit: true });
      mockedAuthFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { name: 'Kuřecí maso', quantity_grams: 500, need_to_use: false },
            // Two batches of the same name exercise the group row + plural.
            // Relative dates: a fixed one goes past and swaps "use soon" for "Po datu".
            // Every date kind, on single rows and on batch rows, for their labels and hints.
            { name: 'Rýže', quantity_grams: 1000, need_to_use: true, expiration_date: addDaysISO(todayISO(), 1), date_kind: 'estimated_table' },
            { name: 'Rýže', quantity_grams: 400, need_to_use: false, expiration_date: addDaysISO(todayISO(), 30), date_kind: 'estimated_ai' },
            { name: 'Tvaroh', quantity_grams: 250, need_to_use: false, expiration_date: addDaysISO(todayISO(), 5), date_kind: 'use_by' },
            // And one past its date, for that badge.
            { name: 'Mléko', quantity_grams: 500, need_to_use: false, expiration_date: '2000-01-01', date_kind: 'best_before' },
          ]),
      });

      const { container, unmount } = render(<Fridge />, { wrapper: createWrapper() });
      await waitFor(() => expect(screen.getByText('Kuřecí maso')).toBeInTheDocument());
      expect(untranslatedEnglishIn(container)).toEqual([]);

      // Expand the two-batch group. `expandedGroups` starts empty, so the
      // per-batch sub-rows never mount otherwise — and that is where "Batch 1"
      // sat untranslated through a full review of this slice.
      await userEvent.click(screen.getByText('Rýže'));
      await waitFor(() => expect(screen.getByText(/Balení 1/)).toBeInTheDocument());
      expect(untranslatedEnglishIn(container)).toEqual([]);
      // Both Rýže batches are estimates, and only their sub-rows carry a kind.
      // The hint icon says so on hover; the row text itself stays a bare date
      // (fatheus97/mealbot-tickets#18 — no repeated "Odhad:" on every row).
      expect(screen.getAllByText(/^do /)).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'O tomto datu' })).toHaveLength(2);
      expect(screen.getAllByText(/^Spotřebujte do /)).toHaveLength(1);
      // Written for the app's language, not the browser's (en-US here).
      expect(screen.getAllByText('Minimální trvanlivost do 1. 1. 2000')).toHaveLength(1);

      unmount();
      localStorage.clear();
    }
  });

  it.each([
    ['desktop table', false],
    ['mobile cards', true],
  ])('labels each date by its kind, with a hint on an estimate (%s)', async (_layout, mobile) => {
    // docs/food-storage-design.md, "What the user sees": the pack's own words
    // for a pack date, a bare date plus a hover hint for an estimate (not a
    // repeated "Estimate:" on every row — fatheus97/mealbot-tickets#18), and
    // a bare date with no hint when the kind is unknown.
    loginUser();
    setMobileViewport(mobile);
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve([
          { name: 'Eggs', quantity_grams: 600, need_to_use: false, expiration_date: addDaysISO(todayISO(), 14), date_kind: 'estimated_table' },
          { name: 'Yogurt', quantity_grams: 150, need_to_use: false, expiration_date: addDaysISO(todayISO(), 5), date_kind: 'use_by' },
          { name: 'Cheese', quantity_grams: 200, need_to_use: false, expiration_date: addDaysISO(todayISO(), 20), date_kind: 'best_before' },
          { name: 'Ham', quantity_grams: 100, need_to_use: false, expiration_date: addDaysISO(todayISO(), 3) },
        ]),
    });
    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Eggs')).toBeInTheDocument());

    // Eggs (estimated) and Ham (unknown kind) both render a bare "until
    // {date}"; only the estimate also gets the hint icon below.
    expect(screen.getAllByText(/^until /)).toHaveLength(2);
    expect(screen.getAllByText(/^Use by /)).toHaveLength(1);
    expect(screen.getAllByText(/^Best before /)).toHaveLength(1);
    // Only the estimate explains itself.
    const hints = screen.getAllByRole('button', { name: 'About this date' });
    expect(hints).toHaveLength(1);
    await user.click(hints[0]);
    expect(screen.getByRole('tooltip')).toHaveTextContent(/USDA FoodKeeper/);
    localStorage.clear();
  });

  it('says which pack is open, and that its date is the one of an open pack', async () => {
    localStorage.setItem('mealbot_user_id', '1');
    const olives = { name: 'Olives', need_to_use: false, date_kind: 'estimated_table' };
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve([
          { ...olives, quantity_grams: 140, expiration_date: addDaysISO(todayISO(), 14), opened_on: todayISO() },
          { ...olives, quantity_grams: 200, expiration_date: addDaysISO(todayISO(), 400), opened_on: null, pack_grams: 100 },
          { name: 'Yogurt', quantity_grams: 150, need_to_use: true, expiration_date: null, opened_on: todayISO() },
          { name: 'Rice', quantity_grams: 500, need_to_use: false, expiration_date: null },
        ]),
    });
    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });

    const olivesRow = (await screen.findByRole('button', { name: /^Olives, / })).closest('li')!;
    expect(within(olivesRow).getByText('opened')).toBeInTheDocument();
    const yogurt = screen.getByText('Yogurt').closest('li')!;
    expect(within(yogurt).getByText('opened')).toBeInTheDocument();
    expect(within(yogurt).getByText('use soon')).toBeInTheDocument();
    expect(within(screen.getByText('Rice').closest('li')!).queryByText('opened')).not.toBeInTheDocument();

    // Its two packs: the open one says so, and why it goes off first.
    await user.click(screen.getByRole('button', { name: /^Olives, / }));
    const [open, closed] = within(olivesRow).getAllByRole('listitem');
    expect(within(open).getByText('opened')).toBeInTheDocument();
    expect(within(closed).queryByText('opened')).not.toBeInTheDocument();
    // Two packs of 100 g were bought.
    expect(within(closed).getByText('2 × 100 g')).toBeInTheDocument();
    expect(within(open).queryByText(/ × /)).not.toBeInTheDocument();
    await user.click(within(open).getByRole('button', { name: 'About this date' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/This pack is open/);
    await user.keyboard('{Escape}');
    await user.click(within(closed).getByRole('button', { name: 'About this date' }));
    expect(screen.getByRole('tooltip')).not.toHaveTextContent(/This pack is open/);
    localStorage.clear();
  });

  it.each([
    { what: 'a new pack typed over an open one', grams: '500', date: 60, opened: false },
    { what: 'an amount set right', grams: '150', date: null, opened: true },
    { what: 'a later date for what is left', grams: '100', date: 60, opened: true },
  ])('knows whether the pack is still open after $what', async ({ grams, date, opened }) => {
    localStorage.setItem('mealbot_user_id', '1');
    const milk = {
      name: 'Milk', quantity_grams: 140, need_to_use: false, date_kind: 'estimated_table',
      expiration_date: addDaysISO(todayISO(), 3), opened_on: todayISO(),
    };
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([milk]) });
    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole('button', { name: /edit milk/i }));
    const amount = screen.getByLabelText('Quantity');
    await user.clear(amount);
    await user.type(amount, grams);
    if (date !== null) {
      const day = document.querySelector('input[type="date"]')!;
      fireEvent.change(day, { target: { value: addDaysISO(todayISO(), date) } });
    }
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const put = mockedAuthFetch.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    const [row] = JSON.parse(String(put[1]!.body)) as { opened_on: string | null }[];
    expect(row.opened_on).toBe(opened ? todayISO() : null);
    localStorage.clear();
  });

  it.each([
    { what: 'opened', before: null, after: todayISO() },
    { what: 'closed again', before: todayISO(), after: null },
  ])('saves a pack $what by hand', async ({ before, after }) => {
    loginUser();
    const milk = {
      name: 'Milk', quantity_grams: 140, need_to_use: false, date_kind: 'estimated_table',
      expiration_date: addDaysISO(todayISO(), 3), opened_on: before,
    };
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([milk]) });
    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole('button', { name: /edit milk/i }));
    const open = screen.getByRole('switch', { name: 'Open pack' });
    expect(open).toHaveAccessibleDescription(/we bring the date forward/);
    await user.click(open);
    expect(open).toHaveAccessibleDescription(before ? /The date stays as it is/ : /we bring the date forward/);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const put = mockedAuthFetch.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    const [row] = JSON.parse(String(put[1]!.body)) as { opened_on: string | null }[];
    expect(row.opened_on).toBe(after);
  });

  it('does not ask about a new item whether it is open', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([]) });
    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    const add = await screen.findByRole('button', { name: 'Add ingredient' });
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    expect(screen.getByLabelText('Quantity')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Open pack' })).not.toBeInTheDocument();
  });

  it('shows "Please log in" when no userId', () => {
    render(<Fridge />, { wrapper: createWrapper() });
    expect(screen.getByText(/please log in/i)).toBeInTheDocument();
    // Nothing to explain about a fridge the visitor cannot see.
    expect(screen.queryByRole('button', { name: 'How the fridge changes' })).not.toBeInTheDocument();
  });

  it('explains what changes the fridge', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Chicken', quantity_grams: 500, need_to_use: false }]),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Chicken')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'How the fridge changes' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      /This is what you have at home\. A confirmed plan only sets food aside\..*soonest date first/i,
    );
  });

  it.each([true, false])(
    'marks a past-dated item "Past its date" instead of "use soon" (mobile: %s)',
    async (mobile) => {
      // The planner's left-out line sends the user here, so the row must say
      // why that food was skipped, not nudge them to use it.
      loginUser();
      setMobileViewport(mobile);
      mockedAuthFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { name: 'Old milk', quantity_grams: 500, need_to_use: true, expiration_date: '2000-01-01' },
          ]),
      });

      render(<Fridge />, { wrapper: createWrapper() });
      await waitFor(() => expect(screen.getByText('Old milk')).toBeInTheDocument());

      expect(screen.getByText('Past its date')).toBeInTheDocument();
      expect(screen.queryByText(/use soon/i)).not.toBeInTheDocument();
    },
  );

  it.each([true, false])(
    'marks a past-dated batch group and each of its batches (mobile: %s)',
    async (mobile) => {
      loginUser();
      setMobileViewport(mobile);
      mockedAuthFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { name: 'Old milk', quantity_grams: 500, need_to_use: true, expiration_date: '2000-01-01' },
            { name: 'Old milk', quantity_grams: 300, need_to_use: true, expiration_date: '2000-01-05' },
          ]),
      });

      render(<Fridge />, { wrapper: createWrapper() });
      await waitFor(() => expect(screen.getByText('Old milk')).toBeInTheDocument());
      expect(screen.getAllByText('Past its date')).toHaveLength(1);

      await userEvent.click(screen.getByText('Old milk'));
      // The group header plus one per batch.
      await waitFor(() => expect(screen.getAllByText('Past its date')).toHaveLength(3));
      expect(screen.queryByText(/use soon/i)).not.toBeInTheDocument();
    },
  );

  it('gives each item a row that opens its editor, and its own remove', async () => {
    loginUser();
    setMobileViewport(true);
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve([
          { name: 'Chicken', quantity_grams: 500, need_to_use: false },
          { name: 'Rice', quantity_grams: 1000, need_to_use: true },
        ]),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Chicken')).toBeInTheDocument());

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Remove$/ })).toHaveLength(2);
    // need_to_use item carries the "use soon" tag.
    expect(screen.getByText(/use soon/i)).toHaveClass(ui.tag);
    await user.click(screen.getByRole('button', { name: 'Edit Rice, 1000 g' }));
    expect(screen.getByRole('heading', { name: 'Edit ingredient' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Rice')).toBeInTheDocument();
  });

  it('renders server items as read-only text', async () => {
    loginUser();
    const items = [
      { name: 'Chicken', quantity_grams: 500, need_to_use: false },
      { name: 'Rice', quantity_grams: 1000, need_to_use: true },
    ];

    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve(items),
    });

    render(<Fridge />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Chicken')).toBeInTheDocument();
    });

    expect(screen.getByText('Rice')).toBeInTheDocument();
  });

  it('hides the "use soon" tag when the preference is disabled, even if the item data says true', async () => {
    // Regression: the backend masks need_to_use at the source, but the fridge
    // query cache isn't always fresh relative to the preference (staleTime +
    // no refetchOnWindowFocus — see useUpdateUserProfile's invalidation fix).
    // The tags must not depend solely on the server having masked the
    // payload; gate on the preference client-side too. This item's
    // need_to_use is deliberately true to model exactly that stale-cache case.
    loginUser();
    setMobileViewport(true);
    mockedFetchProfile.mockResolvedValueOnce({
      id: 1,
      email: 'test@test.com',
      country: null,
      language: 'English',
      measurement_system: 'metric',
      variability: 'traditional',
      include_spices: true,
      track_snacks: true,
      show_pieces: false,
      need_to_use_enabled: false,
      onboarding_completed: true,
      is_admin: false,
      default_day_layout: null,
    });
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Chicken', quantity_grams: 500, need_to_use: true }]),
    });

    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Chicken')).toBeInTheDocument());

    expect(screen.queryByText(/use soon/i)).not.toBeInTheDocument();
  });

  it('shows the "use soon" tag by default (profile not yet resolved)', async () => {
    loginUser();
    // fetchUserProfile intentionally left unmocked (resolves undefined): the
    // tag must not flicker away while the profile is still loading.
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Chicken', quantity_grams: 500, need_to_use: true }]),
    });

    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Chicken')).toBeInTheDocument());

    expect(screen.getByText('use soon')).toBeInTheDocument();
  });

  it('adds a new item via modal and auto-saves', async () => {
    loginUser();
    // Load empty fridge
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });
    // Response for auto-save PUT
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Butter', quantity_grams: 100, need_to_use: false }]),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText(/fridge is empty/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /add ingredient/i }));
    expect(screen.getByRole('heading', { name: 'Add ingredient' })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText(/chicken breast/i), 'Butter');
    await user.type(screen.getByLabelText('Quantity'), '100');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByText('Butter')).toBeInTheDocument();

    // Verify auto-save PUT was called
    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', {
        method: 'PUT',
        body: JSON.stringify([{
          name: 'Butter', quantity_grams: 100, need_to_use: false, expiration_date: null, date_kind: null,
          unit: 'g', piece_grams: null, opened_on: null, pack_grams: null,
        }]),
      });
    });
  });

  it('removes an item via confirm dialog and auto-saves', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Milk', quantity_grams: 500, need_to_use: false }]),
    });
    // Response for auto-save PUT (empty fridge after removal)
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Milk')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Remove' }));

    // Confirm dialog appears with item context, fridge state unchanged.
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Remove "Milk"/)).toBeInTheDocument();
    expect(screen.getByText('Milk')).toBeInTheDocument();

    // Confirm removal — dialog has its own "Remove" button.
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));

    expect(screen.queryByText('Milk')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Verify auto-save PUT was called with empty array
    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', {
        method: 'PUT',
        body: JSON.stringify([]),
      });
    });
  });

  it('cancels remove without mutating state', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Milk', quantity_grams: 500, need_to_use: false }]),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Milk')).toBeInTheDocument();
    });

    // Snapshot call count before cancel so we can assert no NEW fetches —
    // mockedAuthFetch isn't reset between tests in this file.
    const callsBefore = mockedAuthFetch.mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Milk')).toBeInTheDocument();
    // Cancel must not trigger any further fetches (no auto-save PUT).
    expect(mockedAuthFetch.mock.calls.length).toBe(callsBefore);
  });

  it('shows error notice on auto-save failure after confirmed remove', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Eggs', quantity_grams: 200, need_to_use: false }]),
    });

    // Auto-save PUT fails
    mockedAuthFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Eggs')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));

    await waitFor(() => {
      expect(screen.getByText(/failed to save/i)).toBeInTheDocument();
    });
  });

  it('keeps the kind of an item edited in the modal', async () => {
    loginUser();
    const pasta = { name: 'Pasta', quantity_grams: 500, need_to_use: false, expiration_date: '2099-03-01', date_kind: 'best_before' };
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([pasta]) });
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([]) });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Pasta')).toBeInTheDocument());

    // Edit only the quantity: the stored kind rides through the modal.
    await user.click(screen.getByRole('button', { name: /edit/i }));
    expect(screen.getByRole('radio', { name: 'Yes, "best before"' })).toBeChecked();
    const qty = screen.getByDisplayValue('500');
    await user.clear(qty);
    await user.type(qty, '250');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', {
        method: 'PUT',
        body: JSON.stringify([{ ...pasta, quantity_grams: 250, unit: 'g', piece_grams: null, opened_on: null }]),
      });
    });
  });

  it('saves the kind picked on a manual add', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([]) });
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([]) });

    const user = userEvent.setup();
    const { container } = render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText(/fridge is empty/i)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /add ingredient/i }));
    await user.type(screen.getByPlaceholderText(/chicken breast/i), 'Rice');
    await user.type(screen.getByLabelText('Quantity'), '100');
    fireEvent.change(container.ownerDocument.querySelector('input[type="date"]') as HTMLInputElement, {
      target: { value: '2099-05-01' },
    });
    await user.click(screen.getByRole('radio', { name: 'Yes, "best before"' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', {
        method: 'PUT',
        body: JSON.stringify([
          {
            name: 'Rice', quantity_grams: 100, need_to_use: false, expiration_date: '2099-05-01', date_kind: 'best_before',
            unit: 'g', piece_grams: null, opened_on: null, pack_grams: null,
          },
        ]),
      });
    });
  });

  it('edits an existing item via modal and auto-saves', async () => {
    loginUser();
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Milk', quantity_grams: 500, need_to_use: false }]),
    });
    // Response for auto-save PUT
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([{ name: 'Cream', quantity_grams: 500, need_to_use: false }]),
    });

    const user = userEvent.setup();
    render(<Fridge />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByText('Milk')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /edit/i }));

    expect(screen.getByRole('heading', { name: 'Edit ingredient' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Milk')).toBeInTheDocument();

    const nameInput = screen.getByDisplayValue('Milk');
    await user.clear(nameInput);
    await user.type(nameInput, 'Cream');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByText('Cream')).toBeInTheDocument();
    expect(screen.queryByText('Milk')).not.toBeInTheDocument();

    // Verify auto-save PUT was called
    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', {
        method: 'PUT',
        body: JSON.stringify([{
          name: 'Cream', quantity_grams: 500, need_to_use: false, expiration_date: null, date_kind: null,
          unit: 'g', piece_grams: null, opened_on: null,
        }]),
      });
    });
  });
});

describe('Fridge — food-waste capture', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    mockedRecordWaste.mockReset();
    mockedRecordWaste.mockResolvedValue({ recorded: 1 });
  });

  /**
   * The dialog's confirm button. Must be scoped to the dialog: the row's own
   * "Remove" is still in the document behind it and matches the same name.
   */
  function confirmButton() {
    return within(screen.getByRole('dialog')).getByRole('button', { name: /^remove$/i });
  }

  /** Mock the profile + one fridge GET, then render and wait for the rows. */
  async function renderFridge(
    items: unknown[],
    profileOverrides: Record<string, unknown> = {},
  ) {
    loginUser();
    mockedFetchProfile.mockResolvedValueOnce(profileFixture(profileOverrides));
    mockedAuthFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(items),
    });
    render(<Fridge />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Spinach')).toBeInTheDocument());
  }

  it('asks nothing extra when the preference is off', async () => {
    await renderFridge([
      { name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: '2026-08-01' },
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^remove$/i }));

    // The removal confirm still appears — only the extra question is absent.
    expect(screen.getByText('Remove ingredient?')).toBeInTheDocument();
    expect(screen.queryByText('Where did it go?')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /threw it out/i })).not.toBeInTheDocument();
  });

  it('records the chosen answer for the removed batch', async () => {
    await renderFridge(
      [{ name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: '2026-08-01', date_kind: 'best_before' }],
      { waste_tracking_enabled: true },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^remove$/i }));

    expect(screen.getByText('Where did it go?')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /threw it out/i }));
    await user.click(confirmButton());

    await waitFor(() =>
      expect(mockedRecordWaste).toHaveBeenCalledWith([
        {
          name: 'Spinach',
          quantity_grams: 200,
          expiration_date: '2026-08-01',
          date_kind: 'best_before',
          reason: 'thrown_out',
          source: 'fridge_delete',
        },
      ]),
    );
  });

  it('records "eaten" distinctly from "thrown out"', async () => {
    await renderFridge(
      [{ name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: null }],
      { waste_tracking_enabled: true },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^remove$/i }));
    await user.click(screen.getByRole('radio', { name: /ate it/i }));
    await user.click(confirmButton());

    await waitFor(() =>
      expect(mockedRecordWaste).toHaveBeenCalledWith([
        expect.objectContaining({ reason: 'eaten', expiration_date: null }),
      ]),
    );
  });

  it('removes without recording when the question is left unanswered', async () => {
    // Answering is optional by design: no default is pre-selected, because
    // "eaten" would undercount waste and "thrown out" would invent it.
    await renderFridge(
      [{ name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: null }],
      { waste_tracking_enabled: true },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^remove$/i }));
    expect(screen.getByRole('radio', { name: /ate it/i })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /threw it out/i })).not.toBeChecked();

    await user.click(confirmButton());

    // The removal itself still went through...
    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', expect.objectContaining({ method: 'PUT' })),
    );
    // ...and nothing was recorded.
    expect(mockedRecordWaste).not.toHaveBeenCalled();
  });

  it('records one entry per batch, with each batch’s own quantity and expiry', async () => {
    // Regression guard: confirmRemoval splices the fridge array, so the outgoing
    // rows must be read BEFORE the splice. Reading after it would report
    // whatever shifted into those indices — for a group removal, the wrong
    // items entirely, or none at all.
    await renderFridge(
      [
        { name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: '2026-08-01' },
        { name: 'Spinach', quantity_grams: 350, need_to_use: false, expiration_date: '2026-08-05' },
      ],
      { waste_tracking_enabled: true },
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /remove all/i }));
    await user.click(screen.getByRole('radio', { name: /threw it out/i }));
    await user.click(screen.getByRole('button', { name: /^remove$/i }));

    await waitFor(() => expect(mockedRecordWaste).toHaveBeenCalledTimes(1));
    const entries = mockedRecordWaste.mock.calls[0][0];
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ quantity_grams: 200, expiration_date: '2026-08-01' }),
        expect.objectContaining({ quantity_grams: 350, expiration_date: '2026-08-05' }),
      ]),
    );
    expect(entries.every((e: { reason: string }) => e.reason === 'thrown_out')).toBe(true);
  });

  it('forgets the previous answer when a different item is removed next', async () => {
    await renderFridge(
      [
        { name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: null },
        { name: 'Yogurt', quantity_grams: 500, need_to_use: false, expiration_date: null },
      ],
      { waste_tracking_enabled: true },
    );
    const user = userEvent.setup();
    const removeButtons = screen.getAllByRole('button', { name: /^remove$/i });
    await user.click(removeButtons[0]);
    await user.click(screen.getByRole('radio', { name: /threw it out/i }));
    // Cancel rather than confirm — the answer must not survive the dialog.
    await user.click(screen.getByRole('button', { name: /cancel/i }));

    await user.click(screen.getAllByRole('button', { name: /^remove$/i })[0]);
    expect(screen.getByRole('radio', { name: /threw it out/i })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /ate it/i })).not.toBeChecked();
  });

  it('leaves no untranslated English in the waste prompt when switched to Czech', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    await renderFridge(
      [{ name: 'Spinach', quantity_grams: 200, need_to_use: false, expiration_date: null }],
      { waste_tracking_enabled: true },
    );
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('button', { name: /odebrat/i })[0]);

    const dialog = screen.getByRole('dialog');
    expect(untranslatedEnglishIn(dialog)).toEqual([]);
  });
});

// Household PR 4b: the list can reload under an open dialog (a focus refetch
// shows a partner's edit), and a save made from an old list is refused (409).
describe('Fridge — changed on another device', () => {
  const REFUSED = "The fridge was changed on another device, so your change wasn't saved.";

  type Row = Omit<StockItem, 'id'>;
  const MILK: Row = { name: 'Milk', quantity_grams: 500, need_to_use: false };
  const APPLE: Row = { name: 'Apple', quantity_grams: 300, need_to_use: false };

  /** Behaves like the real endpoint: the token must equal the current version,
   *  and EVERY write hands back all-new row ids (replace_fridge_items deletes
   *  and re-inserts), so nothing here can lean on an id surviving a write. */
  function mockServer(initial: Row[]) {
    let nextId = 100;
    const renumber = (rows: Row[]): StockItem[] => rows.map((r) => ({ ...r, id: nextId++ }));
    const server = {
      items: renumber(initial),
      version: 3,
      hold: null as Promise<void> | null,
      failPut: false,
      write(rows: Row[]) {
        server.items = renumber(rows);
        server.version += 1;
      },
    };
    mockedAuthFetch.mockImplementation(
      async (url: string, opts?: { method?: string; body?: string; headers?: Record<string, string> }) => {
        if (url !== '/fridge' || opts?.method !== 'PUT') {
          return {
            ok: true, status: 200,
            headers: new Headers({ 'X-Fridge-Version': `1:${server.version}` }),
            json: () => Promise.resolve(server.items),
          };
        }
        if (server.hold) await server.hold;
        if (server.failPut) {
          return { ok: false, status: 500, headers: new Headers(), json: () => Promise.resolve({}) };
        }
        if (opts.headers?.['X-Fridge-Version'] !== `1:${server.version}`) {
          return {
            ok: false, status: 409, headers: new Headers(),
            json: () => Promise.resolve({ detail: REFUSED }),
          };
        }
        server.write(JSON.parse(opts.body ?? '[]') as Row[]);
        return {
          ok: true, status: 200,
          headers: new Headers({ 'X-Fridge-Version': `1:${server.version}` }),
          json: () => Promise.resolve(server.items),
        };
      },
    );
    return server;
  }

  function setup() {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    );
    return { queryClient, wrapper };
  }

  const puts = () => mockedAuthFetch.mock.calls.filter((c) => c[1]?.method === 'PUT');
  const names = (rows: StockItem[]) => rows.map((r) => r.name);

  async function rename(user: ReturnType<typeof userEvent.setup>, from: string, to: string) {
    const input = screen.getByDisplayValue(from);
    await user.clear(input);
    await user.type(input, to);
    await user.click(screen.getByRole('button', { name: 'Save' }));
  }

  /** A partner's write reaches this screen the way a focus refetch brings it. */
  async function reload(queryClient: QueryClient) {
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['fridge'] });
      // The refetch has settled; its render is still a timer away.
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  const addButton = () => screen.getByRole('button', { name: /add ingredient/i });

  async function addItem(user: ReturnType<typeof userEvent.setup>, name: string) {
    await waitFor(() => expect(addButton()).toBeEnabled());
    await user.click(addButton());
    await user.type(screen.getAllByRole('textbox')[0], name);
    await user.type(screen.getByLabelText('Quantity'), '100');
    await user.click(screen.getByRole('button', { name: 'Save' }));
  }

  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    mockedAuthFetch.mockReset();
    vi.mocked(mergeFridgeItems).mockReset();
    mockedFetchProfile.mockResolvedValue(profileFixture());
    localStorage.clear();
    loginUser();
    setMobileViewport(false);
  });

  afterEach(() => {
    mockedAuthFetch.mockReset();
    mockedFetchProfile.mockReset();
  });

  it("with no dialog open, a reload shows the partner's change and the next save carries its version", async () => {
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.write([APPLE, MILK]);
    await reload(queryClient);
    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());

    await user.click(screen.getAllByRole('button', { name: /^edit /i })[1]);
    await rename(user, 'Milk', 'Cream');

    await waitFor(() => expect(names(server.items)).toEqual(['Apple', 'Cream']));
    expect(puts()[0][1].headers).toEqual({ 'X-Fridge-Version': '1:4' });
  });

  it('an open edit dialog keeps its row through a reload; its save is refused and the latest list shows', async () => {
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /^edit /i }));
    // Apple lands at index 0, where Milk was when the dialog opened.
    server.write([APPLE, MILK]);
    await reload(queryClient);
    expect(screen.queryByText('Apple')).not.toBeInTheDocument();

    await rename(user, 'Milk', 'Cream');

    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
    expect(puts()[0][1].headers).toEqual({ 'X-Fridge-Version': '1:3' });
    expect(names(server.items)).toEqual(['Apple', 'Milk']);
    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());
    expect(screen.getByText('Milk')).toBeInTheDocument();
    expect(screen.queryByText('Cream')).not.toBeInTheDocument();
  });

  it('a remove dialog does the same, and the row it named is the one still on the server', async () => {
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    server.write([APPLE, MILK]);
    await reload(queryClient);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
    expect(names(server.items)).toEqual(['Apple', 'Milk']);
    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());
    expect(screen.getByText('Milk')).toBeInTheDocument();
  });

  it('cancelling the dialog shows what reloaded under it', async () => {
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /^edit /i }));
    server.write([APPLE, MILK]);
    await reload(queryClient);
    await user.click(screen.getByRole('button', { name: 'Back to the fridge' }));

    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());
    expect(puts()).toHaveLength(0);
  });

  it('an add dialog holds no row: a reload applies, and the new item goes on the latest list', async () => {
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /add ingredient/i }));
    server.write([APPLE, MILK]);
    await reload(queryClient);
    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());

    await user.type(screen.getAllByRole('textbox')[0], 'Pear');
    await user.type(screen.getByLabelText('Quantity'), '100');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(names(server.items)).toEqual(['Apple', 'Milk', 'Pear']));
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument();
  });

  it('one phone: a dialog left open while its earlier save returns still saves, with both edits', async () => {
    // Every write renumbers the rows, so this is the case an id-based dialog
    // breaks: the save's own answer arrives under the second dialog.
    const server = mockServer([APPLE, MILK]);
    let answer!: () => void;
    server.hold = new Promise((r) => { answer = r; });
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getAllByRole('button', { name: /^edit /i })[1]);
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(puts()).toHaveLength(1));

    await user.click(screen.getAllByRole('button', { name: /^edit /i })[0]);
    server.hold = null;
    await act(async () => { answer(); await Promise.resolve(); });
    await waitFor(() => expect(names(server.items)).toEqual(['Apple', 'Cream']));

    await rename(user, 'Apple', 'Pear');

    await waitFor(() => expect(names(server.items)).toEqual(['Pear', 'Cream']));
    expect(puts()[1][1].headers).toEqual({ 'X-Fridge-Version': '1:4' });
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument();
  });

  it('a queued edit stays on screen while the save before it returns', async () => {
    const server = mockServer([APPLE, MILK]);
    let answerFirst!: () => void;
    let answerSecond!: () => void;
    server.hold = new Promise((r) => { answerFirst = r; });
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getAllByRole('button', { name: /^edit /i })[1]);
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(puts()).toHaveLength(1));
    await user.click(screen.getAllByRole('button', { name: /^edit /i })[0]);
    await rename(user, 'Apple', 'Pear');

    // The first answers with a list that lacks Pear; the second is still out.
    server.hold = new Promise((r) => { answerSecond = r; });
    await act(async () => { answerFirst(); await Promise.resolve(); });
    await waitFor(() => expect(puts()).toHaveLength(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByText('Pear')).toBeInTheDocument();
    expect(screen.getByText('Cream')).toBeInTheDocument();

    server.hold = null;
    await act(async () => { answerSecond(); await Promise.resolve(); });
    await waitFor(() => expect(names(server.items)).toEqual(['Pear', 'Cream']));
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument();
  });

  it('the edit a dialog just saved stays on screen until the server answers, even with a reload held back', async () => {
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /^edit /i }));
    server.write([APPLE, MILK]);
    await reload(queryClient);

    let answer!: () => void;
    server.hold = new Promise((r) => { answer = r; });
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(screen.getByText('Cream')).toBeInTheDocument();
    expect(screen.queryByText('Apple')).not.toBeInTheDocument();

    server.hold = null;
    await act(async () => { answer(); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
  });

  it('a refused removal records no waste; redoing it records one row', async () => {
    mockedFetchProfile.mockResolvedValue(profileFixture({ waste_tracking_enabled: true }));
    mockedRecordWaste.mockReset();
    mockedRecordWaste.mockResolvedValue({ recorded: 1 });
    const server = mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    const removeWithAnswer = async () => {
      await user.click(screen.getByRole('button', { name: 'Remove' }));
      await user.click(await screen.findByRole('radio', { name: /threw it out/i }));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    };

    server.write([MILK]);
    await removeWithAnswer();
    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
    await reload(queryClient);
    expect(mockedRecordWaste).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());
    await removeWithAnswer();

    await waitFor(() => expect(mockedRecordWaste).toHaveBeenCalledTimes(1));
    expect(names(server.items)).toEqual([]);
  });

  // An add takes nothing from what the partner saved, so there is no conflict
  // to decide: typed beside theirs, it goes in beside it.
  it("adds to the fridge as it is now when the partner saved theirs first, keeping both", async () => {
    const server = mockServer([MILK]);
    vi.mocked(mergeFridgeItems).mockImplementation(async (rows) => {
      server.write([...server.items, ...rows]);
      return server.items;
    });
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.write([MILK, APPLE]);
    await addItem(user, 'Pear');

    expect(await screen.findByText('Apple')).toBeInTheDocument();
    expect(await screen.findByText('Pear')).toBeInTheDocument();
    expect(names(server.items)).toEqual(['Milk', 'Apple', 'Pear']);
    // Only what was typed, never the old list with it.
    const [rows] = vi.mocked(mergeFridgeItems).mock.calls[0];
    expect(rows.map((r) => Object.keys(r).sort())).toEqual([
      ['date_kind', 'expiration_date', 'name', 'need_to_use', 'opened_on', 'pack_grams', 'piece_grams', 'quantity_grams', 'unit'],
    ]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('an add refused both ways leaves no ghost row on an empty fridge, so redoing it saves one item', async () => {
    const server = mockServer([]);
    vi.mocked(mergeFridgeItems).mockRejectedValue(new Error(REFUSED));
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });

    // A counted write that leaves it empty: the reload keeps the same reference.
    server.write([]);
    await addItem(user, 'Pear');
    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Pear')).not.toBeInTheDocument());

    await addItem(user, 'Pear');

    await waitFor(() => expect(names(server.items)).toEqual(['Pear']));
  });

  it('a refused edit is not sent as an add', async () => {
    const server = mockServer([MILK]);
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.write([MILK, APPLE]);
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Milk', 'Cream');

    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
    expect(mergeFridgeItems).not.toHaveBeenCalled();
  });

  it('a reload that moved only the token on an empty fridge: the next add carries it', async () => {
    const server = mockServer([]);
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(addButton()).toBeEnabled());

    server.write([]);
    await reload(queryClient);
    await addItem(user, 'Pear');

    await waitFor(() => expect(names(server.items)).toEqual(['Pear']));
    expect(puts()[0][1].headers).toEqual({ 'X-Fridge-Version': '1:4' });
    expect(screen.queryByText(REFUSED)).not.toBeInTheDocument();
  });

  it('Add stays off until the list has loaded', async () => {
    mockedAuthFetch.mockImplementation(() => new Promise(() => {}));
    const { wrapper } = setup();
    render(<Fridge />, { wrapper });

    expect(addButton()).toBeDisabled();
  });

  const startFresh = () => screen.queryByRole('button', { name: 'Start fresh' });

  it('Start fresh stays off until the list has loaded: the dialog needs its token', () => {
    mockedAuthFetch.mockImplementation(() => new Promise(() => {}));
    const { wrapper } = setup();
    render(<Fridge onStartRestock={vi.fn()} />, { wrapper });

    expect(startFresh()).toBeDisabled();
  });

  it('Start fresh, once the list has loaded, opens the dialog', async () => {
    mockServer([MILK]);
    const onStartRestock = vi.fn();
    const user = userEvent.setup();
    const { wrapper } = setup();
    render(<Fridge onStartRestock={onStartRestock} />, { wrapper });

    await waitFor(() => expect(startFresh()).toBeEnabled());
    await user.click(startFresh()!);
    expect(onStartRestock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'About Start fresh' })).toBeInTheDocument();
  });

  it('Add stays off after the first load failed: a save would replace the whole fridge', async () => {
    mockedAuthFetch.mockResolvedValue({
      ok: false, status: 500, headers: new Headers(), json: () => Promise.resolve({}),
    });
    const { wrapper } = setup();
    render(<Fridge />, { wrapper });

    await waitFor(() => expect(screen.getByText(/wrong on our side/)).toBeInTheDocument());
    expect(addButton()).toBeDisabled();
  });

  it('a failed background refresh shows no error over a good list', async () => {
    mockServer([MILK]);
    const { queryClient, wrapper } = setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    mockedAuthFetch.mockResolvedValue({
      ok: false, status: 500, headers: new Headers(), json: () => Promise.resolve({}),
    });
    await reload(queryClient);

    expect(queryClient.getQueryState(['fridge', 1])?.status).toBe('error');
    expect(screen.queryByText(/wrong on our side/)).not.toBeInTheDocument();
    expect(screen.getByText('Milk')).toBeInTheDocument();
    expect(addButton()).toBeEnabled();
  });

  it('a reload held back by a save that then fails is applied when the save ends', async () => {
    const server = mockServer([MILK]);
    let answer!: () => void;
    const { queryClient, wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.hold = new Promise((r) => { answer = r; });
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(puts()).toHaveLength(1));
    server.write([APPLE, MILK]);
    await reload(queryClient);
    expect(screen.queryByText('Apple')).not.toBeInTheDocument();

    server.failPut = true;
    server.hold = null;
    await act(async () => { answer(); await Promise.resolve(); });

    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());
    expect(screen.getByText(/failed to save/i)).toBeInTheDocument();
    // The edit is not in this list any more, so there is nothing to send again.
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('a failed edit is said until it is stored, and Try again stores it', async () => {
    const server = mockServer([MILK]);
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.failPut = true;
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Milk', 'Cream');
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    // Failed again: said again, and the edit is still there to send.
    const again = await screen.findByRole('button', { name: 'Try again' });

    server.failPut = false;
    await user.click(again);
    await waitFor(() => expect(puts()).toHaveLength(3));
    await waitFor(() => expect(screen.queryByText(/failed to save/i)).not.toBeInTheDocument());
    expect(screen.getByText('Cream')).toBeInTheDocument();
    expect(screen.queryByText('Milk')).not.toBeInTheDocument();
  });

  it('the next edit that is stored takes the message of the failed one with it', async () => {
    const server = mockServer([MILK]);
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.failPut = true;
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(screen.getByText(/failed to save/i)).toBeInTheDocument());

    server.failPut = false;
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Cream', 'Sour cream');
    await waitFor(() => expect(screen.getByText('Sour cream')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText(/failed to save/i)).not.toBeInTheDocument());
  });

  it('a sort does not re-seed: a failed edit stays on screen, ready to go out with the next save', async () => {
    const server = mockServer([MILK]);
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.failPut = true;
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(screen.getByText(/failed to save/i)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /^Name/ }));

    expect(screen.getByText('Cream')).toBeInTheDocument();
    expect(screen.queryByText('Milk')).not.toBeInTheDocument();
  });

  it('a Fridge mounted while a save is out still seeds, instead of showing an empty list', async () => {
    const server = mockServer([MILK]);
    let answer!: () => void;
    const { wrapper } = setup();
    const user = userEvent.setup();
    const first = render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.hold = new Promise((r) => { answer = r; });
    await user.click(screen.getByRole('button', { name: /^edit /i }));
    await rename(user, 'Milk', 'Cream');
    await waitFor(() => expect(puts()).toHaveLength(1));
    first.unmount();

    render(<Fridge />, { wrapper });

    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());
    server.hold = null;
    await act(async () => { answer(); await Promise.resolve(); });
  });

  it('a refusal stays on screen past the notice timer, and the next edit clears it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const server = mockServer([MILK]);
      const { wrapper } = setup();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Fridge />, { wrapper });
      await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

      server.write([MILK]);
      await user.click(screen.getByRole('button', { name: 'Remove' }));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REFUSED));

      await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
      expect(screen.getByRole('alert')).toHaveTextContent(REFUSED);

      await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());
      await user.click(screen.getByRole('button', { name: /^edit /i }));
      await rename(user, 'Milk', 'Cream');

      await waitFor(() => expect(names(server.items)).toEqual(['Cream']));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refusal can be dismissed', async () => {
    const server = mockServer([MILK]);
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    server.write([MILK]);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REFUSED));

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a save made from a list that went stale unseen shows the server sentence and the reloaded list', async () => {
    const server = mockServer([MILK]);
    const { wrapper } = setup();
    const user = userEvent.setup();
    render(<Fridge />, { wrapper });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());

    // The partner adds Apple; this phone still shows the list at 1:3.
    server.write([MILK, APPLE]);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(screen.getByText(REFUSED)).toBeInTheDocument());
    expect(screen.queryByText(/failed to save/i)).not.toBeInTheDocument();
    expect(puts()[0][1].headers).toEqual({ 'X-Fridge-Version': '1:3' });
    await waitFor(() => expect(screen.getByText('Apple')).toBeInTheDocument());
    expect(screen.getByText('Milk')).toBeInTheDocument();
  });
});

describe('the fridge in the new look', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    mockedAuthFetch.mockReset();
    mockedFetchProfile.mockResolvedValue(profileFixture());
    localStorage.clear();
    loginUser();
    setMobileViewport(false);
  });

  afterEach(() => {
    mockedAuthFetch.mockReset();
    mockedFetchProfile.mockReset();
  });

  const serve = (rows: Omit<StockItem, 'id'>[]) =>
    mockedAuthFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'X-Fridge-Version': '1:3' }),
      json: () => Promise.resolve(rows),
    });

  const FOOD: Omit<StockItem, 'id'>[] = [
    { name: 'Milk', quantity_grams: 500, need_to_use: false, expiration_date: addDaysISO(todayISO(), 9) },
    { name: 'Apple', quantity_grams: 300, need_to_use: true, expiration_date: addDaysISO(todayISO(), 2) },
    { name: 'Rice', quantity_grams: 1000, need_to_use: false, expiration_date: addDaysISO(todayISO(), 40) },
    { name: 'Rice', quantity_grams: 400, need_to_use: false, expiration_date: '2000-01-01' },
  ];

  async function show(rows = FOOD, props: Parameters<typeof Fridge>[0] = {}) {
    serve(rows);
    const user = userEvent.setup();
    const view = render(<Fridge {...props} />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());
    return { user, ...view };
  }

  const rowNames = () =>
    Array.from(document.querySelectorAll(`.${styles.list} > li .${styles.name}`)).map((n) => n.textContent?.replace(/^[▸▾]/, ''));

  it('heads the screen with the count over the title, both as the board draws them', async () => {
    await show();
    const title = screen.getByRole('heading', { name: 'Fridge' });
    expect(title).toHaveClass(styles.title);
    expect(title.closest('section')).toHaveClass(styles.screen);
    // Three foods; the two Rice packs are one row.
    const count = screen.getByText('3 items');
    expect(count).toHaveClass(ui.eyebrow);
    expect(count.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(moduleRule('.title')).toMatch(/font-size: 24px/);
  });

  it('sorts with a three-way segmented control, the chosen order in ink', async () => {
    const { user } = await show();
    const sort = screen.getByRole('group', { name: 'Sort by' });
    expect(sort).toHaveClass(styles.sort);
    const options = within(sort).getAllByRole('button');
    expect(options.map((o) => o.textContent?.replace(/ [▲▼]$/, ''))).toEqual(['Date', 'Name', 'Qty']);
    options.forEach((o) => expect(o).toHaveClass(styles.sortOption));
    expect(within(sort).getByRole('button', { name: /^Name/ })).toHaveAttribute('aria-pressed', 'true');
    expect(rowNames()).toEqual(['Apple', 'Milk', 'Rice']);

    await user.click(within(sort).getByRole('button', { name: /^Date/ }));
    expect(within(sort).getByRole('button', { name: /^Date/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sort).getByRole('button', { name: /^Name/ })).toHaveAttribute('aria-pressed', 'false');
    // Rice's earliest pack is past its date, so it comes first.
    expect(rowNames()).toEqual(['Rice', 'Apple', 'Milk']);

    // The chosen one again turns the order round.
    await user.click(within(sort).getByRole('button', { name: /^Date/ }));
    expect(within(sort).getByRole('button', { name: /^Date/ })).toHaveTextContent('▼');
    expect(rowNames()).toEqual(['Milk', 'Apple', 'Rice']);

    // Equal thirds; with a phone's largest text the last one moves to a second row.
    expect(moduleRule('.sort')).toMatch(/flex-wrap: wrap/);
    expect(moduleRule('.sortOption')).toMatch(/flex: 1 1 0;/);
    expect(moduleRule('.sortOption[aria-pressed="true"]')).toMatch(/background: var\(--fg\);[\s\S]*color: var\(--bg\)/);
  });

  it('puts the date under the name and tags it: past its date in accent, use soon in green', async () => {
    const { user } = await show();
    const apple = screen.getByRole('button', { name: /^Edit Apple/ }).closest('li')!;
    expect(within(apple).getByText('use soon')).toHaveClass(ui.tag);
    expect(within(apple).getByText('use soon')).not.toHaveClass(styles.past);
    expect(within(apple).getByText('use soon').parentElement).toHaveClass(styles.when);

    const rice = screen.getByRole('button', { name: /^Rice/ });
    await user.click(rice);
    const past = screen.getAllByText('Past its date');
    // The group's line and the old pack's own line.
    expect(past).toHaveLength(2);
    past.forEach((tag) => expect(tag).toHaveClass(ui.tag, styles.past));
    expect(moduleRule('.when .past')).toMatch(/background: var\(--accent-soft\);[\s\S]*color: var\(--accent-text\)/);
  });

  it.each([
    ['an undated pack first', [{ name: 'Ham', quantity_grams: 300, need_to_use: true }, { name: 'Ham', quantity_grams: 500, need_to_use: false, expiration_date: addDaysISO(todayISO(), 7) }]],
    ['the later pack first', [{ name: 'Ham', quantity_grams: 300, need_to_use: true, expiration_date: addDaysISO(todayISO(), 9) }, { name: 'Ham', quantity_grams: 500, need_to_use: false, expiration_date: addDaysISO(todayISO(), 3) }]],
  ])('tags a group "use soon" when any in-date pack is, whatever the order (%s)', async (_order, ham) => {
    await show([...FOOD, ...ham]);
    const row = screen.getByRole('button', { name: 'Ham, 800 g' }).closest('.' + styles.row)!;
    expect(within(row as HTMLElement).getByText('use soon')).toHaveClass(ui.tag);
  });

  it('shows a bare dash for a food with no date', async () => {
    await show([...FOOD, { name: 'Salt', quantity_grams: 100, need_to_use: false }]);
    const salt = screen.getByRole('button', { name: 'Edit Salt, 100 g' }).closest('li')!;
    expect(salt.querySelector('.' + styles.when)).toHaveTextContent(/^—$/);
  });

  // Owner, 2026-12-27: the fridge showed the stock minus the plans without
  // saying so. It shows what is at home, and what the plans leave on request.
  describe('what the confirmed plans will use', () => {
    const PLANNED: Omit<StockItem, 'id'>[] = [
      { name: 'Milk', quantity_grams: 500, need_to_use: false },
      { name: 'Carrots', quantity_grams: 550, need_to_use: false, planned_grams: 400 },
      { name: 'Leek', quantity_grams: 200, need_to_use: false, planned_grams: 200 },
      { name: 'Rice', quantity_grams: 1000, need_to_use: false, planned_grams: 100 },
      { name: 'Rice', quantity_grams: 400, need_to_use: false, planned_grams: 400 },
    ];
    const rowOf = (name: string) =>
      Array.from(document.querySelectorAll<HTMLElement>('.' + styles.row)).find(
        (row) => row.querySelector('.' + styles.name)?.textContent?.replace(/^[▸▾]/, '') === name,
      )!;
    const amount = (name: string) => rowOf(name).querySelector('.' + styles.qty)?.textContent;

    it('shows what is at home, and how much of it is planned', async () => {
      await show(PLANNED);
      expect(amount('Carrots')).toBe('550 g');
      expect(rowOf('Carrots').querySelector('.' + styles.when)).toHaveTextContent('400 g planned');
      expect(amount('Rice')).toBe('1400 g');
      expect(rowOf('Rice').querySelector('.' + styles.when)).toHaveTextContent('500 g planned');
      expect(rowOf('Milk')).not.toHaveTextContent('planned');
      expect(screen.getByRole('button', { name: 'At home now' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('is read again at midnight: the meals of yesterday use nothing any more', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(2026, 11, 27, 23, 59, 30) });
      onTestFinished(() => { vi.useRealTimers(); });
      await show(PLANNED);
      const reads = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/fridge').length;
      expect(reads()).toBe(1);
      act(() => { vi.advanceTimersByTime(60_000); });
      await waitFor(() => expect(reads()).toBe(2));
    });

    it('switches to what is left, which is only read, and back', async () => {
      const { user } = await show(PLANNED);
      await user.click(screen.getByRole('button', { name: /^Rice/ }));
      await user.click(screen.getByRole('button', { name: 'Left after cooking' }));

      expect(screen.getByRole('button', { name: 'Left after cooking' })).toHaveAttribute('aria-pressed', 'true');
      expect(amount('Carrots')).toBe('150 g');
      expect(rowOf('Carrots').querySelector('.' + styles.when)).toHaveTextContent('550 g at home');
      expect(amount('Milk')).toBe('500 g');
      expect(amount('Rice')).toBe('900 g');
      expect(amount('Batch 1')).toBe('900 g');
      expect(amount('Batch 2')).toBe('0 g');
      // All of it is planned: quieter.
      expect(rowOf('Leek')).toHaveClass(styles.gone);
      expect(rowOf('Carrots')).not.toHaveClass(styles.gone);
      // An amount typed here would be taken for the one at home.
      expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'At home now' }));
      expect(amount('Carrots')).toBe('550 g');
      expect(screen.getByRole('button', { name: 'Edit Carrots, 550 g' })).toBeInTheDocument();
      expect(rowOf('Leek')).not.toHaveClass(styles.gone);
    });

    it('sorts by the amount it shows', async () => {
      const { user } = await show(PLANNED);
      await user.click(screen.getByRole('button', { name: /^Qty/ }));
      expect(rowNames()).toEqual(['Leek', 'Milk', 'Carrots', 'Rice']);
      await user.click(screen.getByRole('button', { name: 'Left after cooking' }));
      expect(rowNames()).toEqual(['Leek', 'Carrots', 'Milk', 'Rice']);
    });

    it('never says more is planned than there is', async () => {
      await show([...FOOD, { name: 'Leek', quantity_grams: 150, need_to_use: false, planned_grams: 400 }]);
      expect(rowOf('Leek').querySelector('.' + styles.when)).toHaveTextContent('150 g planned');
    });

    it('offers no switch when nothing is planned', async () => {
      await show();
      expect(screen.queryByRole('group', { name: 'Amounts to show' })).toBeNull();
    });

    it('leaves no untranslated English in either view', async () => {
      useLocaleStore.setState({ locale: 'cs', explicit: true });
      serve(PLANNED.map((row, i) => ({ ...row, name: `Mrkev ${i}` })));
      const { container } = render(<Fridge />, { wrapper: createWrapper() });
      await screen.findByText('Mrkev 1');
      expect(screen.getAllByText('z toho 400 g na jídelníček')).toHaveLength(2);
      expect(untranslatedEnglishIn(container)).toEqual([]);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Zbude po uvaření' }));
      expect(untranslatedEnglishIn(container)).toEqual([]);
    });
  });

  it('opens a pack group in place, its packs indented under it', async () => {
    const { user } = await show();
    // Named like an item row: the chevron and the two spans name nothing.
    const rice = screen.getByRole('button', { name: 'Rice, 1400 g' });
    expect(rice).toHaveAttribute('aria-expanded', 'false');
    expect(rice.closest('.' + styles.row)).toHaveTextContent('2 batches');
    expect(screen.queryByText('Batch 1')).toBeNull();

    await user.click(rice);
    expect(rice).toHaveAttribute('aria-expanded', 'true');
    const packs = rice.closest('li')!.querySelector('.' + styles.batches)!;
    expect(packs).not.toBeNull();
    // Earliest date first: the old 400 g pack, then the 1000 g one.
    expect(
      within(packs as HTMLElement).getAllByRole('button', { name: /^Edit Batch/ }).map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Edit Batch 1, 400 g', 'Edit Batch 2, 1000 g']);
    expect(within(packs as HTMLElement).getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    expect(sheet).toMatch(/\n\.batches \{\s*padding-left: 18px;/);

    // The group's own × removes every pack.
    await user.click(within(rice.closest('.' + styles.row) as HTMLElement).getByRole('button', { name: 'Remove all' }));
    expect(within(screen.getByRole('dialog')).getByText('Remove all batches?')).toBeInTheDocument();
  });

  it('says only the count for a group with no date, never "earliest —"', async () => {
    await show([...FOOD, { name: 'Salt', quantity_grams: 500, need_to_use: false }, { name: 'Salt', quantity_grams: 250, need_to_use: false }]);
    const salt = screen.getByRole('button', { name: 'Salt, 750 g' }).closest('.' + styles.row)!;
    expect(within(salt as HTMLElement).getByText('2 batches')).toBeInTheDocument();
    expect(salt).not.toHaveTextContent(/earliest/);
  });

  it('opens an item as its own screen, with the list kept under it, and Back returns to its row', async () => {
    const { user } = await show();
    const row = screen.getByRole('button', { name: 'Edit Milk, 500 g' });
    await user.click(row);
    expect(window.location.pathname).toBe('/app/fridge/item');
    expect(screen.getByRole('heading', { name: 'Edit ingredient' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveFocus();
    // Hidden, not unmounted: a scan in progress keeps its state.
    const list = screen.getByRole('heading', { name: 'Fridge', hidden: true }).closest('section')!;
    expect(list).not.toBeVisible();
    expect(sheet).toMatch(/\.screen\[hidden\] \{\s*display: none;/);

    // The step back lands a task later. Until then the list stays hidden: on
    // a phone the bars come back only with the view, and a list drawn
    // without them would jump down when they do.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
    expect(window.location.pathname).toBe('/app/fridge/item');
    expect(list).not.toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    expect(list).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Edit ingredient' })).toBeNull();
    expect(row).toHaveFocus();
  });

  it('on a wide computer lists the fridge in the right panel on every screen; the editor stays a screen', async () => {
    window.history.replaceState(null, '', '/app');
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    const { user, container } = await show(FOOD, { panel });
    const row = within(panel).getByRole('button', { name: 'Edit Milk, 500 g' });
    expect(row).toBeVisible();
    expect(container.querySelector(`.${styles.list}`)).toBeNull();

    await user.click(row);
    expect(window.location.pathname).toBe('/app/fridge/item');
    expect(within(container).getByRole('heading', { name: 'Edit ingredient' })).toBeInTheDocument();
    // The list stays in view beside the editor.
    expect(row).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
    await waitFor(() => expect(window.location.pathname).toBe('/app'));
    expect(row).toHaveFocus();
    panel.remove();
  });

  it('on a wide computer shows the remove dialog although the screen holding Fridge is hidden', async () => {
    // App keeps Fridge in a hidden screen while its list sits in the panel.
    window.history.replaceState(null, '', '/app');
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    serve(FOOD);
    const user = userEvent.setup();
    render(<div hidden><Fridge panel={panel} /></div>, { wrapper: createWrapper() });
    await waitFor(() => expect(within(panel).getByText('Milk')).toBeInTheDocument());

    await user.click(within(panel).getAllByRole('button', { name: 'Remove' })[0]);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    panel.remove();
  });

  it('on a wide computer leaves the focus where the user went when they leave the editor for another screen', async () => {
    window.history.replaceState(null, '', '/app');
    const panel = document.createElement('div');
    const elsewhere = document.createElement('button');
    document.body.append(panel, elsewhere);
    const { user } = await show(FOOD, { panel });
    const row = within(panel).getByRole('button', { name: 'Edit Milk, 500 g' });
    await user.click(row);
    expect(window.location.pathname).toBe('/app/fridge/item');

    // A sidebar link: it takes the focus, then the screen changes.
    elsewhere.focus();
    act(() => navigate('cookbook'));
    expect(elsewhere).toHaveFocus();
    // Nor later, back on the screen the editor opened from.
    act(() => navigate('today'));
    expect(elsewhere).toHaveFocus();
    panel.remove();
    elsewhere.remove();
  });

  it('on a wide computer returns the focus on a way back, even after a link forward from an earlier editor', async () => {
    window.history.replaceState(null, '', '/app');
    const panel = document.createElement('div');
    const todayLink = document.createElement('button');
    document.body.append(panel, todayLink);
    const { user } = await show(FOOD, { panel });
    await user.click(within(panel).getByRole('button', { name: 'Edit Milk, 500 g' }));
    // A link forward: this /app entry is pushed from the editor.
    todayLink.focus();
    act(() => navigate('today'));
    expect(window.location.pathname).toBe('/app');

    const apple = within(panel).getByRole('button', { name: /^Edit Apple/ });
    await user.click(apple);
    expect(window.location.pathname).toBe('/app/fridge/item');
    // Back lands on that pushed entry: still a way back.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
    await waitFor(() => expect(window.location.pathname).toBe('/app'));
    expect(apple).toHaveFocus();
    panel.remove();
    todayLink.remove();
  });

  it('on a wide computer shows the remove dialog again when the panel slot shows again, the view unchanged', async () => {
    window.history.replaceState(null, '', '/app');
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    serve(FOOD);
    const user = userEvent.setup();
    render(<div hidden><Fridge panel={panel} /></div>, { wrapper: createWrapper() });
    await waitFor(() => expect(within(panel).getByText('Milk')).toBeInTheDocument());
    await user.click(within(panel).getAllByRole('button', { name: 'Remove' })[0]);
    expect(screen.getByRole('dialog')).toBeVisible();

    // Back onto /app/shopping: App turns the panel to Shopping in the same
    // render, which hides the fridge slot.
    await act(async () => {
      panel.hidden = true;
      navigate('shopping');
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    // The panel's Fridge tab: the slot shows, the view stays.
    await act(async () => {
      panel.hidden = false;
    });
    expect(screen.getByRole('dialog')).toBeVisible();
    panel.remove();
  });

  it('on a wide computer leaves the focus on a sidebar link to the very screen the editor opened from', async () => {
    window.history.replaceState(null, '', '/app');
    const panel = document.createElement('div');
    const todayLink = document.createElement('button');
    document.body.append(panel, todayLink);
    const { user } = await show(FOOD, { panel });
    await user.click(within(panel).getByRole('button', { name: 'Edit Milk, 500 g' }));
    expect(window.location.pathname).toBe('/app/fridge/item');

    // A step forward from the editor, to Today again: not a way back.
    todayLink.focus();
    act(() => navigate('today'));
    expect(window.location.pathname).toBe('/app');
    expect(todayLink).toHaveFocus();
    panel.remove();
    todayLink.remove();
  });

  it('leaves the editor unsaved on the system Back', async () => {
    const { user } = await show();
    // Marks the list's own entry, to tell it from a rewritten copy of it.
    window.history.replaceState({ mark: 'list' }, '', '/app/fridge');
    await user.click(screen.getByRole('button', { name: 'Edit Milk, 500 g' }));
    await user.type(screen.getByLabelText('Name'), ' drink');
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    expect(screen.queryByRole('heading', { name: 'Edit ingredient' })).toBeNull();
    expect(mockedAuthFetch.mock.calls.filter((c) => c[1]?.method === 'PUT')).toHaveLength(0);

    // Forward lands on the editor's entry with nothing to edit. It steps back
    // to the list's entry rather than rewriting itself into a second one,
    // which would leave a Back that does nothing.
    const forwarded = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    act(() => window.history.forward());
    await act(async () => {
      await forwarded;
    });
    await waitFor(() => expect(window.history.state).toEqual({ mark: 'list' }));
    expect(window.location.pathname).toBe('/app/fridge');
    expect(screen.queryByRole('heading', { name: 'Edit ingredient' })).toBeNull();
  });

  it('closes the remove question with the editor on the system Back, and the focus goes to the row', async () => {
    const { user } = await show();
    const row = screen.getByRole('button', { name: 'Edit Milk, 500 g' });
    await user.click(row);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit Milk, 500 g' })).toBeVisible();
    expect(row).toHaveFocus();
  });

  it('sends a reload of the editor to the list', async () => {
    window.history.replaceState(null, '', '/app/fridge/item');
    await show();
    expect(window.location.pathname).toBe('/app/fridge');
    expect(screen.getByRole('heading', { name: 'Fridge' })).toBeVisible();
  });

  // A save comes back as it was sent, as the server answers it, so the list
  // the save reseeds from is the saved one.
  const echoSaves = () =>
    mockedAuthFetch.mockImplementation((_path: string, opts?: { method?: string; body?: string }) =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ 'X-Fridge-Version': '1:4' }),
        json: () => Promise.resolve(opts?.method === 'PUT' ? JSON.parse(opts.body ?? '[]') : FOOD),
      }),
    );

  it('saves and goes back to the list', async () => {
    const { user } = await show();
    echoSaves();
    await user.click(screen.getByRole('button', { name: 'Edit Milk, 500 g' }));
    const qty = screen.getByLabelText('Quantity');
    await user.clear(qty);
    await user.type(qty, '250');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    expect(screen.queryByRole('heading', { name: 'Edit ingredient' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Milk, 250 g' })).toBeVisible());
    const put = mockedAuthFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect(JSON.parse(put[1]!.body as string)).toContainEqual(expect.objectContaining({ name: 'Milk', quantity_grams: 250 }));
  });

  // Units (Q85 A): each amount reads in its own unit; grams stay the stored amount.
  const days = (n: number) => addDaysISO(todayISO(), n);
  const UNITS: Omit<StockItem, 'id'>[] = [
    ...FOOD,
    { name: 'Eggs', quantity_grams: 360, need_to_use: false, expiration_date: days(20), unit: 'ks', piece_grams: 60 },
    { name: 'Eggs', quantity_grams: 120, need_to_use: false, expiration_date: days(25), unit: 'ks', piece_grams: 60 },
    { name: 'Juice', quantity_grams: 1000, need_to_use: false, expiration_date: days(5), unit: 'ml', piece_grams: null },
    { name: 'Bananas', quantity_grams: 300, need_to_use: false, expiration_date: days(3), unit: 'ks', piece_grams: 120 },
    { name: 'Bananas', quantity_grams: 200, need_to_use: false, expiration_date: days(4), unit: 'g', piece_grams: null },
    { name: 'Lemons', quantity_grams: 200, need_to_use: false, expiration_date: days(6), unit: 'ks', piece_grams: 100 },
    { name: 'Lemons', quantity_grams: 150, need_to_use: false, expiration_date: days(7), unit: 'ks', piece_grams: 75 },
    { name: 'Limes', quantity_grams: 150, need_to_use: false, expiration_date: days(8), unit: 'ks', piece_grams: 60 },
  ];

  it('shows each amount in its unit, a group in the unit its batches share, pieces beside grams in grams', async () => {
    await show(UNITS);
    expect(screen.getByRole('button', { name: 'Edit Juice, 1000 ml' })).toBeInTheDocument();
    expect(screen.getByText('1000 ml')).toHaveClass(styles.qty);
    expect(screen.getByRole('button', { name: 'Edit Limes, 2.5 pcs' })).toBeInTheDocument();
    // Pieces add up as pieces, two big ones and two small ones too.
    expect(screen.getByRole('button', { name: 'Eggs, 8 pcs' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lemons, 4 pcs' })).toBeInTheDocument();
    // Pieces and grams: only grams add up.
    expect(screen.getByRole('button', { name: 'Bananas, 500 g' })).toBeInTheDocument();
    // A row with no unit is grams, as before.
    expect(screen.getByRole('button', { name: 'Edit Milk, 500 g' })).toBeInTheDocument();
    // The batches of a group each read in their own unit.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Bananas, 500 g' }));
    expect(screen.getByRole('button', { name: 'Edit Batch 1, 2.5 pcs' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Batch 2, 200 g' })).toBeInTheDocument();
  });

  it.each([[true, false], [false, true]])('adds a tin and a loose piece of one food up in grams (a tin first: %s)', async (first, second) => {
    const corn = (tin: boolean, n: number) => ({
      name: 'Corn', quantity_grams: tin ? 285 : 200, need_to_use: false, expiration_date: days(n), unit: 'ks' as const, piece_grams: tin ? 285 : 200,
      ...(tin ? { tin: { grams: 285, total_grams: 340 } } : {}),
    });
    await show([...FOOD, corn(first, 3), corn(second, 4)]);
    expect(screen.getByRole('button', { name: 'Corn, 485 g' })).toBeInTheDocument();
  });

  it('counts pieces with a decimal comma in Czech', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    await show(UNITS);
    expect(screen.getByRole('button', { name: 'Upravit Limes, 2,5 ks' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eggs, 8 ks' })).toBeInTheDocument();
  });

  it('asks to remove an amount in its unit', async () => {
    const { user } = await show(UNITS);
    await user.click(screen.getByRole('button', { name: 'Edit Juice, 1000 ml' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(within(screen.getByRole('dialog')).getByText('Remove "Juice" (1000 ml) from your fridge?')).toBeInTheDocument();
  });

  it('edits a piece item in pieces and saves its grams with the unit', async () => {
    const { user } = await show(UNITS);
    echoSaves();
    await user.click(screen.getByRole('button', { name: 'Edit Limes, 2.5 pcs' }));
    expect(screen.getByRole('radio', { name: 'pcs' })).toBeChecked();
    expect(screen.getByLabelText('Weight of one piece in grams')).toHaveValue('60');
    const qty = screen.getByLabelText('Quantity');
    expect(qty).toHaveValue('2.5');
    await user.clear(qty);
    await user.type(qty, '3');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Limes, 3 pcs' })).toBeVisible());
    const put = mockedAuthFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    const saved = JSON.parse(put[1]!.body as string) as StockItem[];
    expect(saved).toContainEqual(expect.objectContaining({ name: 'Limes', quantity_grams: 180, unit: 'ks', piece_grams: 60 }));
    // The rows not edited go back with the units they came with.
    expect(saved).toContainEqual(expect.objectContaining({ name: 'Juice', quantity_grams: 1000, unit: 'ml' }));
  });

  it('names the pack being edited over the form', async () => {
    const { user } = await show();
    await user.click(screen.getByRole('button', { name: 'Rice, 1400 g' }));
    await user.click(screen.getByRole('button', { name: 'Edit Batch 2, 1000 g' }));
    expect(screen.getByText('Rice · batch 2 of 2')).toHaveClass(ui.eyebrow);
  });

  it('removes from the editor through the remove question: Cancel stays, Remove leaves', async () => {
    const { user } = await show();
    echoSaves();
    await user.click(screen.getByRole('button', { name: 'Edit Milk, 500 g' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Remove "Milk" (500 g) from your fridge?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Edit ingredient' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    expect(screen.queryByRole('heading', { name: 'Edit ingredient' })).toBeNull();
    expect(rowNames()).not.toContain('Milk');
    const put = mockedAuthFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect((JSON.parse(put[1]!.body as string) as StockItem[]).map((r) => r.name)).not.toContain('Milk');
  });

  it('keeps Start fresh in the ⋯ menu', async () => {
    const onStartRestock = vi.fn();
    const { user } = await show(FOOD, { onStartRestock });
    const summary = screen.getByLabelText('Fridge actions');
    const menu = summary.closest('details')!;
    expect(menu.open).toBe(false);
    await user.click(summary);
    expect(menu.open).toBe(true);
    const start = within(menu).getByRole('button', { name: 'Start fresh' });
    expect(start).toHaveClass(ui.menuItem);
    await user.click(start);
    expect(onStartRestock).toHaveBeenCalledTimes(1);
  });

  it('puts Add and Scan above the list, so neither needs a scroll (feedback report #19, owner 2026-12-27)', async () => {
    setMobileViewport(true);
    await show();
    const scan = screen.getByRole('button', { name: 'Scan into fridge' });
    const add = screen.getByRole('button', { name: 'Add ingredient' });
    expect(scan).toHaveClass(ui.primary);
    expect(add).toHaveClass(ui.secondary);
    expect(add).toHaveTextContent(/^Add$/);
    const rows = document.querySelector('.' + styles.list)!;
    for (const button of [add, scan]) {
      expect(button.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // The scanner is no longer on the list: it is the scan screen's.
    expect(screen.getByRole('heading', { name: 'Scan into fridge', hidden: true })).not.toBeVisible();
  });

  // Scan says what its screen is titled, even though the button itself, beside
  // the title, reads the shorter label.
  it.each([
    ['en', 'Scan into fridge', 'Scan'],
    ['cs', 'Naskenovat do lednice', 'Naskenovat'],
  ] as const)('names Scan after its screen in %s, while it reads the short label', async (locale, full, short) => {
    useLocaleStore.setState({ locale, explicit: true });
    await show();
    const scan = screen.getByRole('button', { name: full });
    expect(scan).toHaveTextContent(short);
    expect(screen.getByRole('heading', { name: full, hidden: true })).toBeInTheDocument();
  });

  describe('the scan screen', () => {
    const mockedScan = scanReceipt as ReturnType<typeof vi.fn>;
    const mockedMerge = mergeFridgeItems as ReturnType<typeof vi.fn>;
    const listOf = () => screen.getByRole('heading', { name: 'Fridge', hidden: true }).closest('section')!;
    const upload = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.upload(screen.getByLabelText('Select receipt image or PDF'), new File(['x'], 'r.jpg', { type: 'image/jpeg' }));
      await screen.findByDisplayValue('Butter');
    };

    beforeEach(() => {
      mockedScan.mockReset();
      mockedMerge.mockReset();
      mockedScan.mockResolvedValue({
        generation_id: 3,
        items: [{ name: 'Butter', quantity_grams: 250, need_to_use: false, item_type: 'ingredient' }],
      });
    });

    it('opens as its own screen, the focus on its way back, and closes back onto Scan', async () => {
      const { user } = await show();
      const scan = screen.getByRole('button', { name: 'Scan into fridge' });
      await user.click(scan);
      expect(window.location.pathname).toBe('/app/fridge/scan');
      const title = screen.getByRole('heading', { name: 'Scan into fridge' });
      expect(title).toBeVisible();
      expect(listOf()).not.toBeVisible();
      // A desktop closes with × at the end of the bar (board D-Scan).
      const close = screen.getByRole('button', { name: 'Back to the fridge' });
      expect(close).toHaveTextContent('×');
      expect(title.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(close).toHaveFocus();
      expect(sheet).toMatch(/\.scanScreen\[hidden\] \{\s*display: none;/);

      fireEvent.click(close);
      await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
      expect(listOf()).toBeVisible();
      expect(title).not.toBeVisible();
      expect(scan).toHaveFocus();
    });

    it('on a phone, goes back with the arrow before the title', async () => {
      setMobileViewport(true);
      const { user } = await show();
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      const back = screen.getByRole('button', { name: 'Back to the fridge' });
      expect(back).toHaveTextContent('‹');
      const title = screen.getByRole('heading', { name: 'Scan into fridge' });
      expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('keeps a review of paid scans when the screen is left and opened again', async () => {
      const { user } = await show();
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      await upload(user);
      act(() => window.history.back());
      await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      expect(screen.getByDisplayValue('Butter')).toBeVisible();
      expect(mockedScan).toHaveBeenCalledTimes(1);
    });

    it('adds the rows, goes back to the list and says so there, once it shows', async () => {
      const { user } = await show();
      mockedMerge.mockResolvedValue([]);
      const status = screen.getAllByRole('status').find((s) => s.classList.contains(styles.status))!;
      // A live region changed while hidden is never read out: record whether
      // the list was hidden each time this one got its text.
      const listHiddenWhenSaid: boolean[] = [];
      new MutationObserver(() => {
        if (status.textContent) listHiddenWhenSaid.push(listOf().hidden);
      }).observe(status, { childList: true, subtree: true, characterData: true });
      // Nor in the same moment the list shows: it must be on screen first.
      const saidWhenShown: string[] = [];
      new MutationObserver(() => {
        if (!listOf().hidden) saidWhenShown.push(status.textContent ?? '');
      }).observe(listOf(), { attributes: true, attributeFilter: ['hidden'] });
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      await upload(user);
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      await waitFor(() => expect(status).toHaveTextContent('Items added to fridge!'));
      expect(window.location.pathname).toBe('/app/fridge');
      expect(mockedMerge).toHaveBeenCalledTimes(1);
      expect(status).toBeVisible();
      expect(listHiddenWhenSaid).toEqual([false]);
      expect(saidWhenShown).toEqual(['']);
    });

    it('steps back once when an add lands while its own Back is on the way', async () => {
      let land = () => {};
      mockedMerge.mockImplementation(() => new Promise((resolve) => { land = () => resolve([]); }));
      const { user } = await show();
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      await upload(user);
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      // A step back that has not landed yet: the URL still reads the scan.
      const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      try {
        fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
        await act(async () => {
          land();
          await new Promise((r) => setTimeout(r, 50));
        });
        expect(window.location.pathname).toBe('/app/fridge/scan');
        expect(back).toHaveBeenCalledTimes(1);
      } finally {
        back.mockRestore();
      }
    });

    it('leaves the user where they went when an add lands after they left the scan', async () => {
      let land = () => {};
      mockedMerge.mockImplementation(() => new Promise((resolve) => { land = () => resolve([]); }));
      const { user } = await show();
      // The list was reached from another screen, so a stray step back would leave it.
      act(() => navigate('today'));
      act(() => navigate('fridge'));
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      await upload(user);
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
      await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
      await act(async () => {
        land();
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(window.location.pathname).toBe('/app/fridge');
      expect(screen.getAllByRole('status').some((s) => s.textContent === 'Items added to fridge!')).toBe(true);
    });

    it('lets go of the camera when the scan screen is left', async () => {
      const stop = vi.fn();
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: vi.fn(() => Promise.resolve({ getTracks: () => [{ stop }] })) },
      });
      try {
        const { user } = await show();
        await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
        await user.click(screen.getByRole('button', { name: 'Take photo' }));
        await screen.findByLabelText(/camera preview/i);
        fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
        await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
        expect(stop).toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(navigator, 'mediaDevices');
      }
    });

    it('shows the scan screen on a reload of its path, and closes it onto Scan', async () => {
      window.history.replaceState(null, '', '/app/fridge/scan');
      await show();
      expect(window.location.pathname).toBe('/app/fridge/scan');
      expect(screen.getByRole('heading', { name: 'Scan into fridge' })).toBeVisible();
      // Nothing was clicked to open it, yet the way out still lands on Scan.
      fireEvent.click(screen.getByRole('button', { name: 'Back to the fridge' }));
      await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
      expect(screen.getByRole('button', { name: 'Scan into fridge' })).toHaveFocus();
    });

    it('takes no focus while the list loads', async () => {
      await show();
      expect(screen.getByRole('button', { name: 'Scan into fridge' })).not.toHaveFocus();
    });
  });

  it('says a failed save floating over whichever screen is up, the editor included', async () => {
    const { user } = await show();
    // The save is still on its way when the next editor opens.
    let fail = () => {};
    mockedAuthFetch.mockImplementation((_path: string, opts?: { method?: string }) =>
      opts?.method === 'PUT'
        ? new Promise((resolve) => {
            fail = () => resolve({ ok: false, status: 500, headers: new Headers(), json: () => Promise.resolve({}) });
          })
        : Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'X-Fridge-Version': '1:4' }), json: () => Promise.resolve(FOOD) }),
    );
    await user.click(screen.getByRole('button', { name: 'Edit Milk, 500 g' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    await user.click(screen.getByRole('button', { name: 'Add ingredient' }));
    expect(screen.getByRole('heading', { name: 'Add ingredient' })).toBeInTheDocument();

    await act(async () => fail());
    const notice = await screen.findByText(/failed to save/i);
    expect(notice).toBeVisible();
    expect(notice.closest('[role="alert"]')).not.toBeNull();
    // Out of the list (hidden under the editor), so it pushes nothing down.
    expect(notice.closest('section')).toBeNull();
  });

  it('shows no count and no sort on an empty fridge', async () => {
    serve([]);
    render(<Fridge />, { wrapper: createWrapper() });
    expect(await screen.findByText('Fridge is empty.')).toHaveClass(styles.muted);
    expect(screen.queryByRole('group', { name: 'Sort by' })).toBeNull();
    expect(screen.queryByText(/items?$/)).toBeNull();
  });

  it('says a failed load out loud, and an unreachable server quietly', async () => {
    mockedAuthFetch.mockResolvedValue({ ok: false, status: 500, json: () => Promise.resolve({}) });
    const failed = render(<Fridge />, { wrapper: createWrapper() });
    expect(await screen.findByRole('alert')).toHaveTextContent('Error: Something went wrong on our side. Please try again in a moment. (500)');
    expect(screen.getByRole('alert')).toHaveClass(ui.alert);
    failed.unmount();

    mockedAuthFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<Fridge />, { wrapper: createWrapper() });
    expect(await screen.findByText('Connecting to server…')).toHaveClass(styles.muted);
    expect(screen.queryByRole('alert')).toBeNull();
    // Not read is not empty.
    expect(screen.queryByText('Fridge is empty.')).toBeNull();
  });

  it('leaves no untranslated English in Czech, packs open and menu included', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { user, container } = await show(FOOD, { onStartRestock: vi.fn() });
    expect(screen.getByText('3 položky')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Řadit podle' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Rice/ }));
    await user.click(screen.getByLabelText('Akce lednice'));
    expect(screen.getByText('2 balení', { exact: false })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  // A timer still pending when a test ends fires after jsdom is torn down:
  // react-dom's setState then throws `window is not defined` and fails the CI
  // job after every test has passed (the same leak #744 closed in the scanner).
  describe('timers', () => {
    const mockedScan = scanReceipt as ReturnType<typeof vi.fn>;
    const mockedMerge = mergeFridgeItems as ReturnType<typeof vi.fn>;
    const ADDED = 'Items added to fridge!';
    const saidAdded = () => screen.getAllByRole('status').some((s) => s.textContent === ADDED);

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockedScan.mockReset();
      mockedMerge.mockReset();
      mockedScan.mockResolvedValue({
        generation_id: 3,
        items: [{ name: 'Butter', quantity_grams: 250, need_to_use: false, item_type: 'ingredient' }],
      });
      mockedMerge.mockResolvedValue([]);
    });
    afterEach(() => vi.useRealTimers());

    // gcTime Infinity: react-query schedules no garbage-collection timers, so
    // vi.getTimerCount() counts only what the fridge itself left behind.
    async function showOnFakeTimers() {
      serve(FOOD);
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: Infinity },
          mutations: { retry: false, gcTime: Infinity },
        },
      });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const view = render(
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <Fridge />
          </AuthProvider>
        </QueryClientProvider>,
      );
      await screen.findByText('Milk');
      return { user, ...view };
    }

    // Lets react-query's 0 ms notify batch run, short of any real timer.
    const flushZeroDelay = () => vi.advanceTimersByTime(1);

    async function failASave(user: ReturnType<typeof userEvent.setup>) {
      mockedAuthFetch.mockImplementation((_path: string, opts?: { method?: string }) =>
        Promise.resolve(
          opts?.method === 'PUT'
            ? { ok: false, status: 500, headers: new Headers(), json: () => Promise.resolve({}) }
            : { ok: true, status: 200, headers: new Headers({ 'X-Fridge-Version': '1:4' }), json: () => Promise.resolve(FOOD) },
        ),
      );
      await user.click(screen.getByRole('button', { name: 'Edit Milk, 500 g' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText(/failed to save/i)).toBeInTheDocument();
    }

    async function addAScan(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: 'Scan into fridge' }));
      await user.upload(screen.getByLabelText('Select receipt image or PDF'), new File(['x'], 'r.jpg', { type: 'image/jpeg' }));
      await screen.findByDisplayValue('Butter');
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      await waitFor(() => expect(window.location.pathname).toBe('/app/fridge'));
    }

    it('a failed save is still said a minute later', async () => {
      const { user } = await showOnFakeTimers();
      await failASave(user);
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(screen.getByText(/failed to save/i)).toBeInTheDocument();
    });

    it('"Items added" is said for 3 s', async () => {
      const { user } = await showOnFakeTimers();
      await addAScan(user);
      await waitFor(() => expect(saidAdded()).toBe(true));
      // The words are on the page before the effect that starts their 3 s has
      // run. An empty sync act does not wait for it, an async one does.
      await act(async () => {});
      act(() => { vi.advanceTimersByTime(3000); });
      expect(saidAdded()).toBe(false);
    });

    it('unmounting while "Items added" is said leaves no pending timer', async () => {
      const { user, unmount } = await showOnFakeTimers();
      await addAScan(user);
      await waitFor(() => expect(saidAdded()).toBe(true));
      unmount();
      flushZeroDelay();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('unmounting as the list comes back, before "Items added" is said, leaves no pending timer', async () => {
      const { user, unmount } = await showOnFakeTimers();
      await addAScan(user);
      expect(saidAdded()).toBe(false);
      unmount();
      flushZeroDelay();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('the right panel\'s "+" for use-soon food (B6)', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    mockedAuthFetch.mockReset();
    mockedFetchProfile.mockResolvedValue(profileFixture());
    localStorage.clear();
    loginUser();
    setMobileViewport(false);
    window.history.replaceState(null, '', '/app/new');
  });

  afterEach(() => {
    mockedAuthFetch.mockReset();
    mockedFetchProfile.mockReset();
    document.querySelectorAll('[data-test-panel]').forEach((n) => n.remove());
  });

  const FOOD: Omit<StockItem, 'id'>[] = [
    { name: 'Milk', quantity_grams: 500, need_to_use: false, expiration_date: addDaysISO(todayISO(), 9) },
    { name: 'Apple', quantity_grams: 300, need_to_use: true, expiration_date: addDaysISO(todayISO(), 2) },
    { name: 'Yoghurt', quantity_grams: 150, need_to_use: true, expiration_date: '2000-01-01' },
    { name: 'Eggs', quantity_grams: 120, need_to_use: false, expiration_date: addDaysISO(todayISO(), 20) },
    { name: 'Eggs', quantity_grams: 60, need_to_use: true, expiration_date: addDaysISO(todayISO(), 1) },
  ];

  async function show(panelled = true, food: Omit<StockItem, 'id'>[] = FOOD) {
    mockedAuthFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'X-Fridge-Version': '1:3' }),
      json: () => Promise.resolve(food),
    });
    const panel = panelled ? document.createElement('div') : null;
    if (panel) {
      panel.dataset.testPanel = '';
      document.body.appendChild(panel);
    }
    const user = userEvent.setup();
    render(<Fridge panel={panel} />, { wrapper: createWrapper() });
    await waitFor(() => expect(screen.getByText('Milk')).toBeInTheDocument());
    return { user, panel };
  }

  const ADD_APPLE = 'Add Apple to the ingredients to use up';

  // Beside the panel Today lists what is in the fridge; anywhere else only this screen does.
  it.each([[true, 'freezer'], [false, 'both']])('lists what is left of cooked meals (panel: %s)', async (panelled, kept) => {
    await show(panelled);
    expect(screen.getByText(`RESTS ${kept}`)).toBeInTheDocument();
  });

  it('adds a use-soon row to the plan form on screen, shows it added, and takes it out again', async () => {
    useUseUpStore.getState().claim('plan_ahead');
    const { user, panel } = await show();
    const add = within(panel!).getByRole('button', { name: ADD_APPLE });
    expect(add).toHaveAttribute('aria-pressed', 'false');
    expect(add).toHaveClass(styles.add);

    await user.click(add);
    expect(useUseUpStore.getState().lists.plan_ahead.chips).toEqual(['Apple']);
    // The same button, so the keyboard focus stays where it was.
    expect(add).toHaveAttribute('aria-pressed', 'true');
    expect(add).toHaveFocus();

    await user.click(add);
    expect(useUseUpStore.getState().lists.plan_ahead.chips).toEqual([]);
    expect(add).toHaveAttribute('aria-pressed', 'false');
  });

  it('offers it only on use-soon food: not on other rows, nor on food past its date', async () => {
    useUseUpStore.getState().claim('plan_ahead');
    const { panel } = await show();
    const adds = within(panel!).getAllByRole('button', { name: /^Add .* to the ingredients to use up$/ });
    // Apple, and the Eggs group for its use-soon pack; not Milk, not Yoghurt.
    expect(adds.map((b) => b.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining([ADD_APPLE, 'Add Eggs to the ingredients to use up']),
    );
    expect(adds).toHaveLength(2);
  });

  it('does not offer food the confirmed plans use up', async () => {
    useUseUpStore.getState().claim('plan_ahead');
    const { panel } = await show(true, FOOD.map((item) => ({ ...item, planned_grams: item.quantity_grams })));
    expect(within(panel!).getAllByText('use soon').length).toBeGreaterThan(0);
    expect(within(panel!).queryByRole('button', { name: /to the ingredients to use up$/ })).toBeNull();
  });

  it('shows as added what the user already typed, whatever the case', async () => {
    useUseUpStore.getState().claim('cook_now');
    useUseUpStore.getState().edit('cook_now', ['apple']);
    const { panel } = await show();
    expect(within(panel!).getByRole('button', { name: 'Add Apple to the ingredients to use' }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  it('is not there while use-soon tracking is off, even on a list fetched before it was', async () => {
    mockedFetchProfile.mockResolvedValue(profileFixture({ need_to_use_enabled: false }));
    useUseUpStore.getState().claim('plan_ahead');
    const { panel } = await show();
    // The tag shares the gate: once it has gone, the profile has been read.
    await waitFor(() => expect(within(panel!).queryByText('use soon')).not.toBeInTheDocument());
    expect(within(panel!).queryByRole('button', { name: ADD_APPLE })).not.toBeInTheDocument();
  });

  it('is not there while no New form is on screen', async () => {
    const { panel } = await show();
    expect(within(panel!).queryByRole('button', { name: ADD_APPLE })).not.toBeInTheDocument();
  });

  it('is not on the fridge screen of a narrower window (no panel beside the form)', async () => {
    useUseUpStore.getState().claim('plan_ahead');
    window.history.replaceState(null, '', '/app/fridge');
    await show(false);
    expect(screen.queryByRole('button', { name: ADD_APPLE })).not.toBeInTheDocument();
  });

  it('draws the + and the tick as the board does: 44px, ink outline, then the soft green', () => {
    expect(moduleRule('.add')).toMatch(/width: 44px/);
    expect(moduleRule('.add')).toMatch(/height: 44px/);
    expect(moduleRule('.add')).toMatch(/border: 1px solid var\(--line-strong\)/);
    expect(moduleRule('.add[aria-pressed="true"]')).toMatch(/background: var\(--primary-soft\)/);
    expect(moduleRule('.add[aria-pressed="true"]')).toMatch(/color: var\(--primary-text\)/);
  });
});
