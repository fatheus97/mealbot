import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { stubLocationReload } from '../test/location';
import { setMobileViewport } from '../test/media';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Settings } from './Settings';
import { navigate, openSettings } from '../navigation/view';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../store/usePreferencesStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { AuthProvider } from '../contexts/AuthContext';
import type { ReactNode } from 'react';

// Factory mock: anything the component imports from `../api` and is NOT listed
// here arrives as `undefined` and only explodes when CALLED, so a new import in
// the component has to be added here too.
vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  downloadMyData: vi.fn(),
  deleteAccount: vi.fn(),
  changePassword: vi.fn(),
  fetchHousehold: vi.fn(),
  createHouseholdInvite: vi.fn(),
  revokeHouseholdInvite: vi.fn(),
  joinHousehold: vi.fn(),
  leaveHousehold: vi.fn(),
  createCheckoutSession: vi.fn(),
  createPortalSession: vi.fn(),
}));

vi.mock('../health/appleHealth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../health/appleHealth')>()),
  canSaveMeals: vi.fn(() => false),
  canImportMeals: vi.fn(() => false),
  importMeals: vi.fn(),
}));
import { canImportMeals, canSaveMeals, importMeals } from '../health/appleHealth';
import { useHealthStore } from '../store/useHealthStore';
vi.mock('../appstore/mealbotStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../appstore/mealbotStore')>()),
  inApp: vi.fn(() => false),
}));
import { inApp } from '../appstore/mealbotStore';
import type { Tastes } from '../types';

import {
  authFetch,
  createCheckoutSession,
  createPortalSession,
  fetchUserProfile,
  updateUserProfile,
  downloadMyData,
} from '../api';

const mockedFetchProfile = fetchUserProfile as ReturnType<typeof vi.fn>;
const mockedUpdateProfile = updateUserProfile as ReturnType<typeof vi.fn>;
const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedDownload = downloadMyData as ReturnType<typeof vi.fn>;

const mockProfile = {
  id: 1,
  email: 'test@test.com',
  country: 'Germany',
  language: 'English',
  measurement_system: 'metric' as const,
  variability: 'traditional' as const,
  include_spices: true,
  track_snacks: true,
  onboarding_completed: true,
  default_day_layout: null,
};

// PreferencesForm fetches /countries, AuthProvider /config and /users,
// PantryStaples /staples. `canSendFeedback` is the server's audience.
function stubAuthFetch({
  canSendFeedback = false,
  logout,
  user = {},
  staples = [],
}: {
  canSendFeedback?: boolean;
  logout?: () => Promise<unknown>;
  user?: Record<string, unknown>;
  staples?: string[];
} = {}) {
  mockedAuthFetch.mockImplementation((url: string) => {
    if (url === '/countries') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ entries: [{ code: 'DE', name: 'Germany' }, { code: 'FR', name: 'France' }, { code: 'IT', name: 'Italy' }] }) });
    }
    if (url === '/config') return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    if (url === '/users') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ...mockProfile, can_send_feedback: canSendFeedback, ...user }),
      });
    }
    if (url === '/staples') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(staples) });
    if (url === '/auth/logout' && logout) return logout();
    return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
  });
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function renderSettings(client = newClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
  return { client, ...render(<Settings />, { wrapper }) };
}

function loginUser() {
  localStorage.setItem('mealbot_user_id', '1');
  localStorage.setItem('mealbot_user_email', 'test@test.com');
}

/** The form has its saved values and the country list. */
async function formReady() {
  await waitFor(() => expect(screen.getByDisplayValue('Germany')).toBeInTheDocument());
  await screen.findByRole('option', { name: 'France' });
}

/** The save state, as the live region announces it. */
const saveStatus = () => screen.getByRole('status');
const piecesSwitch = () => screen.getByRole('checkbox', { name: /show pieces instead of grams/i });
const patches = () => mockedUpdateProfile.mock.calls.map(([change]) => change);

beforeEach(() => {
  mockedAuthFetch.mockReset();
  mockedUpdateProfile.mockReset();
  mockedFetchProfile.mockReset();
  mockedFetchProfile.mockResolvedValue(mockProfile);
  stubAuthFetch();
  stubLocationReload();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  window.history.replaceState(null, '', '/app/settings');
  loginUser();
});

describe('Settings on a desktop', () => {
  it('shows the section nav with Preferences open, under the account', async () => {
    renderSettings();

    expect(screen.getByRole('heading', { level: 1, name: 'Account and settings' })).toBeInTheDocument();
    expect(screen.getByText('test@test.com', { selector: 'header p' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Preferences',
      'Pantry',
      'Diet and allergy data',
      'Nutrition',
      'Account',
      'Subscription',
      'Your data',
      'App language',
    ]);
    expect(within(nav).getByRole('button', { name: 'Preferences' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { level: 2, name: 'Preferences' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Logout' })).toBeInTheDocument();
  });

  it('opens a section in place, without a history entry per click', async () => {
    const user = userEvent.setup();
    renderSettings();
    const before = window.history.length;

    await user.click(screen.getByRole('button', { name: 'Pantry' }));

    expect(window.location.pathname).toBe('/app/settings/pantry');
    expect(window.history.length).toBe(before);
    expect(screen.getByRole('button', { name: 'Pantry' })).toHaveAttribute('aria-current', 'page');
    // The board's pane heading is longer than its nav label.
    expect(screen.getByRole('heading', { level: 2, name: 'Pantry staples' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Preferences' })).not.toBeInTheDocument();
  });

  it('opens the section a link names', () => {
    window.history.replaceState(null, '', '/app/settings/language');
    renderSettings();
    expect(screen.getByRole('heading', { level: 2, name: 'App language' })).toBeInTheDocument();
  });

  it('opens the first section for a section it does not show', async () => {
    // Households are off here, so its link has nothing to show.
    window.history.replaceState(null, '', '/app/settings/household');
    renderSettings();
    expect(screen.getByRole('heading', { level: 2, name: 'Preferences' })).toBeInTheDocument();
  });

  it('shows the loading state before the profile loads', () => {
    mockedFetchProfile.mockReturnValue(new Promise(() => {}));
    renderSettings();
    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('loads the saved preferences', async () => {
    renderSettings();
    await formReady();
    expect(screen.getByRole('radio', { name: /traditional/i })).toBeChecked();
  });

  it('has no Save button: a setting saves the moment it changes', async () => {
    mockedUpdateProfile.mockResolvedValue(mockProfile);
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    await user.click(piecesSwitch());

    expect(mockedUpdateProfile).toHaveBeenCalledTimes(1);
    expect(mockedUpdateProfile).toHaveBeenCalledWith({ show_pieces: true });
    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));
  });

  // Each change sends its own field, so every control has to reach the API on
  // its own: a field the form shows but never forwards saves nothing, and
  // `Partial<Pick<…>>` type-checks that omission.
  it('sends each control type as the field it changed, and only that field', async () => {
    mockedUpdateProfile.mockResolvedValue(mockProfile);
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.selectOptions(screen.getByRole('combobox', { name: /^country/i }), 'France');
    await user.selectOptions(screen.getByRole('combobox', { name: /^country/i }), '');
    await user.click(screen.getByRole('radio', { name: /experimental/i }));
    await user.click(screen.getByRole('radio', { name: /imperial/i }));
    await user.click(screen.getByRole('checkbox', { name: /include spices/i }));
    await user.click(piecesSwitch());
    await user.click(screen.getByRole('checkbox', { name: /track snacks/i }));
    await user.click(screen.getByRole('checkbox', { name: /enable "need to use" tracking/i }));
    await user.click(screen.getByRole('checkbox', { name: /ask where food went/i }));
    // The day layout's buttons fire no change event of their own.
    await user.click(screen.getByRole('button', { name: /add slot/i }));
    // Taste: the whole answer each time, so nothing else in it is lost.
    await user.click(screen.getByText('What do you like for breakfast?'));
    await user.click(screen.getByRole('button', { name: 'porridge' }));
    await user.click(screen.getByText('What do you like for dinner?'));
    await user.click(screen.getByRole('button', { name: 'pizza' }));
    await user.click(screen.getByRole('button', { name: 'porridge' }));
    // Nothing is suggested here: a day is quick once somebody marks it.
    await user.click(screen.getByText('When should a meal be quick?'));
    await user.click(within(screen.getByRole('group', { name: 'Lunch in 30 minutes' })).getByRole('button', { name: 'Tuesday' }));
    expect(screen.getByText('Lunch in 30 minutes: Tue')).toBeInTheDocument();

    await waitFor(() => expect(mockedUpdateProfile).toHaveBeenCalledTimes(14));
    expect(patches()).toEqual([
      { country: 'France' },
      // Blank is "no country", stored NULL.
      { country: null },
      { variability: 'experimental' },
      { measurement_system: 'imperial' },
      { include_spices: false },
      { show_pieces: true },
      { track_snacks: false },
      { need_to_use_enabled: false },
      { waste_tracking_enabled: true },
      { default_day_layout: ['main_course'] },
      { tastes: { breakfasts: ['porridge'], lunches: [], dinners: [], likes: [], quick: null } },
      { tastes: { breakfasts: ['porridge'], lunches: [], dinners: ['pizza'], likes: [], quick: null } },
      { tastes: { breakfasts: [], lunches: [], dinners: ['pizza'], likes: [], quick: null } },
      { tastes: { breakfasts: [], lunches: [], dinners: ['pizza'], likes: [], quick: { breakfasts: [], lunches: [2], dinners: [] } } },
    ]);
  });

  // A stored value the whitelist no longer has stays flagged and is never
  // sent: a switch beside it saves on its own.
  it('never sends a stored value the list no longer has, and still saves a switch', async () => {
    mockedFetchProfile.mockResolvedValue({ ...mockProfile, country: 'Atlantis' });
    mockedUpdateProfile.mockResolvedValue(mockProfile);
    const user = userEvent.setup();
    renderSettings();

    expect(await screen.findByText('Pick a country from the list.')).toBeInTheDocument();
    await user.click(piecesSwitch());

    expect(patches()).toEqual([{ show_pieces: true }]);
  });

  // need_to_use_enabled changes what GET /fridge masks, and a cached fridge
  // would otherwise keep the pre-toggle masking and PUT it back on the next
  // edit. Saving any preference must invalidate ['fridge'] too.
  it('invalidates the fridge cache after saving', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, need_to_use_enabled: false });
    const user = userEvent.setup();
    const client = newClient();
    client.setQueryData(['fridge', 1], { items: [{ name: 'chicken', quantity_grams: 500, need_to_use: false }], token: null });
    renderSettings(client);
    await formReady();
    expect(client.getQueryState(['fridge', 1])?.isInvalidated).toBe(false);

    await user.click(screen.getByRole('checkbox', { name: /enable "need to use" tracking/i }));

    await waitFor(() => expect(client.getQueryState(['fridge', 1])?.isInvalidated).toBe(true));
  });

  it('says it is saving, then saved, beside the group of the changed setting', async () => {
    let finish: (value: unknown) => void = () => {};
    mockedUpdateProfile.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(piecesSwitch());
    expect(saveStatus()).toHaveTextContent('Saving...');
    const group = screen.getByRole('group', { name: /fridge/i });
    expect(within(group).getByText('Saving...')).toBeInTheDocument();

    await act(async () => finish(mockProfile));
    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));
    expect(within(group).getByText('Saved')).toBeInTheDocument();
    // In the group's heading, but not in its name.
    expect(screen.getByRole('group', { name: /fridge/i })).toBe(group);
    expect(within(screen.getByRole('group', { name: /recipes/i })).queryByText('Saved')).not.toBeInTheDocument();
  });

  it('keeps the form, and the focus on the switch, through its own save', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, show_pieces: true });
    // The server holds the new value only once the save has reached it.
    mockedFetchProfile.mockImplementation(() =>
      Promise.resolve(mockedUpdateProfile.mock.calls.length ? { ...mockProfile, show_pieces: true } : mockProfile),
    );
    const countryLoads = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/countries').length;
    const user = userEvent.setup();
    renderSettings();
    await formReady();
    const before = { profileLoads: mockedFetchProfile.mock.calls.length, countryLoads: countryLoads() };

    const pieces = piecesSwitch();
    await user.click(pieces);
    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));

    // The save waits for its refetch, which brought back the value just sent.
    expect(mockedFetchProfile.mock.calls.length).toBeGreaterThan(before.profileLoads);
    expect(piecesSwitch()).toBe(pieces);
    expect(pieces).toBeChecked();
    expect(pieces).toHaveFocus();
    expect(countryLoads()).toBe(before.countryLoads);
  });

  // The refetch between two saves lacks the second change: restarting the
  // form on it would show the switch off until the second save came back.
  it('keeps a change made while an earlier one is saving', async () => {
    let server = { ...mockProfile, show_pieces: false, waste_tracking_enabled: false };
    // Each PATCH lands when the test answers it.
    const answers: (() => void)[] = [];
    mockedUpdateProfile.mockImplementation((change: object) => new Promise((resolve) => {
      answers.push(() => { server = { ...server, ...change }; resolve(server); });
    }));
    mockedFetchProfile.mockImplementation(() => Promise.resolve(server));
    const user = userEvent.setup();
    renderSettings();
    await formReady();
    const waste = () => screen.getByRole('checkbox', { name: /ask where food went/i });

    await user.click(piecesSwitch());
    await user.click(waste());
    // One at a time: the second waits for the first.
    expect(patches()).toEqual([{ show_pieces: true }]);

    await act(async () => answers[0]());
    await waitFor(() => expect(patches()).toHaveLength(2));
    // The first save's refetch (the second switch still off) has rendered by now.
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(waste()).toBeChecked();

    await act(async () => answers[1]());
    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));
    expect(patches()).toEqual([{ show_pieces: true }, { waste_tracking_enabled: true }]);
    expect(piecesSwitch()).toBeChecked();
    expect(waste()).toBeChecked();
    expect(server).toMatchObject({ show_pieces: true, waste_tracking_enabled: true });
  });

  // Two quick taps on one switch, against a server that applies a PATCH when
  // it answers it and answers the first one LATER: sent side by side, the
  // first would land last and leave the server on while the switch shows
  // off. The mutation's scope sends the second only after the first.
  it('two quick taps on one switch end where the switch does, on the server too', async () => {
    let server = { ...mockProfile, show_pieces: false };
    const delays = [80, 0];
    mockedUpdateProfile.mockImplementation((change: object) => new Promise((resolve) => {
      setTimeout(() => {
        server = { ...server, ...change };
        resolve(server);
      }, delays.shift() ?? 0);
    }));
    mockedFetchProfile.mockImplementation(() => Promise.resolve(server));
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(piecesSwitch());
    await user.click(piecesSwitch());

    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'), { timeout: 2000 });
    expect(patches()).toEqual([{ show_pieces: true }, { show_pieces: false }]);
    expect(piecesSwitch()).not.toBeChecked();
    expect(server.show_pieces).toBe(false);
  });

  // The server keeps "no day" and "no taste at all" as nothing. Read back in
  // another shape than the form sent, it looked like a change from elsewhere,
  // and the form started again with everything closed.
  it('stays as it is when the last taste and the last quick day are taken away', async () => {
    let server: typeof mockProfile & { tastes: Tastes | null } = { ...mockProfile, tastes: null };
    mockedUpdateProfile.mockImplementation((change: object) => {
      server = { ...server, ...change };
      const said = server.tastes;
      if (said && !said.quick && !said.breakfasts.length) server = { ...server, tastes: null };
      return Promise.resolve(server);
    });
    mockedFetchProfile.mockImplementation(() => Promise.resolve(server));
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByText('What do you like for breakfast?'));
    await user.click(screen.getByText('When should a meal be quick?'));
    const tuesday = () => within(screen.getByRole('group', { name: 'Lunch in 30 minutes' })).getByRole('button', { name: 'Tuesday' });
    const steps = [() => screen.getByRole('button', { name: 'porridge' }), tuesday, tuesday, () => screen.getByRole('button', { name: 'porridge' })];
    for (const [n, step] of steps.entries()) {
      await user.click(step());
      await waitFor(() => expect(mockedUpdateProfile).toHaveBeenCalledTimes(n + 1));
      await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));
      await waitFor(() => expect(mockedFetchProfile.mock.calls.length).toBeGreaterThan(n + 1));
      expect(step()).toHaveFocus();
      expect(step().closest('details')).toHaveAttribute('open');
    }
    expect(server.tastes).toBeNull();
  });

  it('puts a switch back, and says why, when its save fails', async () => {
    mockedUpdateProfile.mockRejectedValueOnce(new Error('Server error'));
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(piecesSwitch());

    await waitFor(() => expect(saveStatus()).toHaveTextContent('Failed to save preferences. Please try again.'));
    expect(piecesSwitch()).not.toBeChecked();
    const group = screen.getByRole('group', { name: /fridge/i });
    expect(within(group).getByText('Failed to save preferences. Please try again.')).toBeInTheDocument();
  });

  // The changes are separate PATCHes: one that failed is not in a later one,
  // so "Saved" after the last would be false, and the switch must go back.
  it('says it failed, and puts back only what failed, when a later save succeeds', async () => {
    let server = { ...mockProfile, show_pieces: false, waste_tracking_enabled: false };
    let failFirst: () => void = () => {};
    mockedUpdateProfile
      .mockImplementationOnce(() => new Promise((_, reject) => (failFirst = () => reject(new Error('down')))))
      .mockImplementation((change: object) => {
        server = { ...server, ...change };
        return Promise.resolve(server);
      });
    mockedFetchProfile.mockImplementation(() => Promise.resolve(server));
    const user = userEvent.setup();
    renderSettings();
    await formReady();
    const waste = () => screen.getByRole('checkbox', { name: /ask where food went/i });

    await user.click(piecesSwitch());
    await user.click(waste());
    await act(async () => failFirst());

    await waitFor(() => expect(saveStatus()).toHaveTextContent('Failed to save preferences. Please try again.'));
    expect(piecesSwitch()).not.toBeChecked();
    expect(waste()).toBeChecked();
  });

  // Its own saves are recognised while they run. After that, values arriving
  // from elsewhere are an outside change like any other.
  it('starts again from an outside change after its own save', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, show_pieces: true });
    mockedFetchProfile.mockImplementation(() =>
      Promise.resolve(mockedUpdateProfile.mock.calls.length ? { ...mockProfile, show_pieces: true } : mockProfile),
    );
    const user = userEvent.setup();
    const { client } = renderSettings();
    await formReady();

    await user.click(piecesSwitch());
    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));

    act(() => client.setQueryData(['userProfile', 1], { ...mockProfile, show_pieces: false }));
    await waitFor(() => expect(piecesSwitch()).not.toBeChecked());
    act(() => client.setQueryData(['userProfile', 1], { ...mockProfile, show_pieces: true }));
    await waitFor(() => expect(piecesSwitch()).toBeChecked());
  });

  // Settings stays mounted, and the form reads its values once: without the
  // restart, a profile changed meanwhile would show the old values.
  it('starts the form again from new saved values', async () => {
    const { client } = renderSettings();
    await formReady();

    act(() => client.setQueryData(['userProfile', 1], { ...mockProfile, country: 'France' }));

    expect(await screen.findByDisplayValue('France')).toBeInTheDocument();
  });

  it('leaves no English string anywhere when switched to Czech', async () => {
    // Every section is mounted, hidden ones included, so this reads them all.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = renderSettings();
    // The saved country, named in Czech once the list is there.
    await screen.findByDisplayValue('Německo');

    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('switches the app language from its section', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/app/settings/language');
    renderSettings();

    await user.click(screen.getByRole('radio', { name: 'Čeština' }));

    expect(useLocaleStore.getState()).toMatchObject({ locale: 'cs', explicit: true });
    expect(screen.getByRole('heading', { level: 2, name: 'Jazyk aplikace' })).toBeInTheDocument();
    // The account follows (AuthContext), with no setting of its own to find.
    await waitFor(() => expect(patches()).toEqual([{ language: 'Czech' }]));
  });

  // One language, set in one place (owner, 2026-12-20).
  it.each([
    ['en', 'English', /new meal plans and recipes, and our emails are in this language/i],
    ['cs', 'Czech', /pro celou aplikaci, nové jídelníčky a\u00a0recepty i\u00a0naše e-maily/i],
  ] as const)('offers no other language setting, and says what this one covers (%s)', async (locale, language, hint) => {
    useLocaleStore.setState({ locale, explicit: true });
    mockedFetchProfile.mockResolvedValue({ ...mockProfile, language });
    window.history.replaceState(null, '', '/app/settings/language');
    renderSettings();

    expect(screen.getByText((_, node) => node?.tagName === 'P' && hint.test(node.textContent ?? ''))).toBeInTheDocument();
    // Every section is mounted, hidden ones included: Preferences has loaded.
    await screen.findByRole('option', { name: locale === 'cs' ? 'Německo' : 'Germany', hidden: true });
    const pickers = [
      ...screen.getAllByRole('combobox', { hidden: true }),
      ...screen.getAllByRole('radiogroup', { hidden: true }),
    ].map((el) => el.getAttribute('aria-label') ?? el.closest('label')?.textContent ?? '');
    expect(pickers.filter((name) => /language|jazyk/i.test(name))).toEqual([
      locale === 'cs' ? 'Jazyk aplikace' : 'App language',
    ]);
  });
});

describe('Settings: nutrition section', () => {
  beforeEach(() => window.history.replaceState(null, '', '/app/settings/nutrition'));
  afterEach(() => {
    vi.mocked(canSaveMeals).mockReturnValue(false);
    useHealthStore.setState({ on: true });
  });
  const shown = () => screen.findByRole('switch', { name: 'Show approximate nutrition' });
  const toHealth = () => screen.queryByRole('switch', { name: 'Add cooked meals to Apple Health' });

  it('saves whether figures are shown, and in a browser offers nothing else', async () => {
    let server = { ...mockProfile, show_nutrition: false };
    mockedFetchProfile.mockImplementation(() => Promise.resolve(server));
    mockedUpdateProfile.mockImplementation((change: object) => {
      server = { ...server, ...change };
      return Promise.resolve(server);
    });
    renderSettings();
    expect(await shown()).not.toBeChecked();
    expect(toHealth()).not.toBeInTheDocument();

    await userEvent.click(await shown());

    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));
    expect(await shown()).toBeChecked();
    expect(patches()).toEqual([{ show_nutrition: true }]);
  });

  it('puts the switch back, and says why, when its save fails', async () => {
    mockedUpdateProfile.mockRejectedValueOnce(new Error('down'));
    renderSettings();
    await userEvent.click(await shown());

    await waitFor(() => expect(saveStatus()).toHaveTextContent('Failed to save preferences. Please try again.'));
    expect(await shown()).not.toBeChecked();
  });

  describe('meals cooked before', () => {
    const meal = (id: number, day: string) => ({
      meal_entry_id: id, name: 'Dal', meal_type: 'lunch', day, cooked_at: '2026-12-30T07:00:00Z',
      per_serving: { kcal: 540, kj: 2259, protein: 21, fat: 12, carbohydrate: 80 },
    });
    const figures = (body: object, ok = true) => mockedAuthFetch.mockImplementation((url: string) =>
      Promise.resolve(url === '/plan/cooked-figures' ? { ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) } : { ok: true, json: () => Promise.resolve([]) }));
    const ask = async () => {
      vi.mocked(canSaveMeals).mockReturnValue(true);
      vi.mocked(canImportMeals).mockReturnValue(true);
      renderSettings();
      await userEvent.click(await screen.findByRole('button', { name: 'Add meals cooked before' }));
    };
    afterEach(() => vi.mocked(canImportMeals).mockReturnValue(false));

    it('says how many and of which days, and adds them only after a yes', async () => {
      const meals = [meal(1, '2026-12-18'), meal(2, '2026-12-29')];
      figures({ meals, incomplete: 3 });
      vi.mocked(importMeals).mockResolvedValue(2);
      await ask();
      const dialog = await screen.findByRole('dialog', { name: 'Add 2 meals?' });
      expect(dialog).toHaveTextContent('from December 18, 2026 to December 29, 2026');
      expect(dialog).toHaveTextContent('3 more cooked meals have incomplete figures and stay out.');
      expect(importMeals).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
      expect(await screen.findByText('2 meals added.')).toBeVisible();
      expect(vi.mocked(importMeals).mock.calls[0][0]).toEqual(meals);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('when the phone refuses, says where to allow it', async () => {
      figures({ meals: [meal(1, '2026-12-18')], incomplete: 0 });
      vi.mocked(importMeals).mockRejectedValue(Object.assign(new Error('no'), { code: 'DENIED' }));
      await ask();
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }));
      expect(await within(screen.getByRole('dialog')).findByText(/not allowed to write there/)).toBeVisible();
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add meals cooked before' })).toHaveFocus();
    });

    it('names a single day once', async () => {
      figures({ meals: [meal(1, '2026-12-29')], incomplete: 0 });
      await ask();
      expect(await screen.findByRole('dialog', { name: 'Add 1 meal?' })).toHaveTextContent('One serving per meal, on December 29, 2026.');
    });

    it.each([
      ['none', { meals: [], incomplete: 4 }, true, 'No cooked meal with complete figures yet.'],
      ['a failure', {}, false, 'That did not work. Please try again, no meal is added twice.'],
    ])('%s is said without a dialog', async (_, body, ok, said) => {
      figures(body, ok);
      await ask();
      expect(await screen.findByText(said)).toBeVisible();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('is not offered while nothing goes to Health', async () => {
      useHealthStore.setState({ on: false });
      vi.mocked(canSaveMeals).mockReturnValue(true);
      vi.mocked(canImportMeals).mockReturnValue(true);
      renderSettings();
      await shown();
      expect(screen.queryByRole('button', { name: 'Add meals cooked before' })).not.toBeInTheDocument();
    });
  });

  it('in the phone app switches Apple Health on its own, on this phone', async () => {
    vi.mocked(canSaveMeals).mockReturnValue(true);
    renderSettings();
    await shown();
    expect(toHealth()).toBeChecked();
    expect(screen.getByText(/then Apps, then Mealbot/)).toBeVisible();

    await userEvent.click(toHealth()!);

    expect(toHealth()).not.toBeChecked();
    expect(screen.getByText(/^Nothing new is added/)).toBeVisible();
    expect(await shown()).not.toBeChecked();
    expect(mockedUpdateProfile).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem('mealbot_health')!).state).toEqual({ on: false });
  });
});

describe('Settings: account section', () => {
  beforeEach(() => window.history.replaceState(null, '', '/app/settings/account'));

  it('shows the address with a Change control', () => {
    // The banner's way out exists only for UNVERIFIED users; a verified user
    // who loses their inbox has only this.
    renderSettings();
    expect(screen.getByText('Email address')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^change$/i })).toBeInTheDocument();
  });

  it('warns before the change what it pauses and who it signs out', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'What changing your email does' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      /new plans, recipes and scans are paused\. Your other devices are also signed out/i,
    );
  });

  it('opens the change-password form', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByLabelText(/confirm new password/i)).toBeInTheDocument();
  });
});

describe('Settings: subscription section', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/app/settings/subscription');
    // A same-page URL: following it moves nothing in jsdom.
    vi.mocked(createPortalSession).mockReset().mockResolvedValue('#portal');
    vi.mocked(createCheckoutSession).mockReset().mockResolvedValue('#checkout');
  });

  const active = {
    subscription_status: 'active',
    is_subscribed: true,
    current_period_end: '2027-01-03T10:00:00Z',
  };

  it("opens the Customer Portal from Manage, as the banner does", async () => {
    stubAuthFetch({ user: active });
    mockedFetchProfile.mockResolvedValue({ ...mockProfile, subscription_plan: 'annual' });
    const user = userEvent.setup();
    renderSettings();

    expect(screen.getByRole('heading', { level: 2, name: 'Subscription' })).toBeInTheDocument();
    expect(await screen.findByText('Annual')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Manage' }));

    expect(createPortalSession).toHaveBeenCalledTimes(1);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('opens the dialog with both plans without a subscription, as the banner does', async () => {
    stubAuthFetch({ user: { trial_available: false } });
    const opened = vi.fn();
    window.addEventListener('mealbot:paywall', opened, { once: true });
    const user = userEvent.setup();
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Subscribe' }));

    expect(opened).toHaveBeenCalledTimes(1);
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(createPortalSession).not.toHaveBeenCalled();
  });

  it('puts the state in the phone row', async () => {
    setMobileViewport(true);
    window.history.replaceState(null, '', '/app/settings');
    stubAuthFetch({ user: active });
    mockedFetchProfile.mockResolvedValue({ ...mockProfile, subscription_plan: 'monthly' });
    renderSettings();

    expect(
      await screen.findByRole('button', { name: /^Subscription Monthly, renews .*2027$/ }),
    ).toBeInTheDocument();
  });
});

describe('Settings: your data section', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/app/settings/data');
    mockedDownload.mockReset();
  });

  it('downloads the export and shows progress while it runs', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    mockedDownload.mockReturnValue(new Promise<void>((res) => { release = res; }));
    renderSettings();

    await user.click(screen.getByRole('button', { name: /download my data/i }));
    expect(mockedDownload).toHaveBeenCalledTimes(1);
    // Disabled in flight, so a second click spends none of the hourly five.
    expect(screen.getByRole('button', { name: /preparing/i })).toBeDisabled();

    release();
    await waitFor(() => expect(screen.getByRole('button', { name: /download my data/i })).toBeEnabled());
  });

  it('surfaces an export failure and stays usable', async () => {
    const user = userEvent.setup();
    mockedDownload.mockRejectedValue(new Error('You have requested this a few times already.'));
    renderSettings();

    await user.click(screen.getByRole('button', { name: /download my data/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/few times already/i);
    expect(screen.getByRole('button', { name: /download my data/i })).toBeEnabled();
  });

  it('opens the delete-account dialog', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: /delete my account/i }));
    expect(await screen.findByText(/permanent and takes effect immediately/i)).toBeInTheDocument();
  });
});

describe('Settings: feedback section', () => {
  it('is gone for someone outside the feedback audience', async () => {
    renderSettings();
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/users'));
    expect(screen.queryByRole('button', { name: 'Feedback' })).not.toBeInTheDocument();
  });

  it('opens the feedback form for someone in it', async () => {
    const user = userEvent.setup();
    stubAuthFetch({ canSendFeedback: true });
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Feedback' }));
    await user.click(screen.getByRole('button', { name: /send feedback/i }));
    expect(await screen.findByRole('dialog', { name: 'Send feedback' })).toBeInTheDocument();
  });

  it.each([
    ['a Stripe subscriber', {}, 1],
    ['free access', { is_comped: true }, 0],
    [
      'an App Store subscriber',
      { apple_subscription: { plan: 'monthly', expires_at: '2027-01-03T10:00:00Z', will_renew: true, payment_failed: false } },
      0,
    ],
    [
      'a Google Play subscriber',
      { google_subscription: { plan: 'monthly', expires_at: '2027-01-03T10:00:00Z', will_renew: true, payment_failed: false } },
      0,
    ],
  ])('offers the reward only where there is an invoice of ours to take it off: %s', async (_who, over, times) => {
    stubAuthFetch({ canSendFeedback: true, user: over });
    renderSettings();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Feedback' }));
    expect(screen.getByRole('button', { name: /send feedback/i })).toBeVisible();
    expect(screen.queryAllByText(/Earn €1 off/)).toHaveLength(times);
  });
});

describe('Settings: logout', () => {
  it('revokes the session on the server and clears this browser', async () => {
    const user = userEvent.setup();
    stubAuthFetch({ logout: () => Promise.resolve({ ok: true, status: 204 }) });
    usePreferencesStore.getState().toggleDietType('vegan');
    usePreferencesStore.getState().setTastePreferences('private taste notes');
    const client = newClient();
    client.setQueryData(['planList', 1], [{ id: 99, label: 'A secret plan' }]);
    renderSettings(client);

    await user.click(screen.getByRole('button', { name: 'Logout' }));

    const calls = mockedAuthFetch.mock.calls.filter((c) => c[0] === '/auth/logout');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({ method: 'POST' });
    // Nothing of this account may reach the next one on this browser.
    await waitFor(() => expect(localStorage.getItem('mealbot_user_id')).toBeNull());
    expect(usePreferencesStore.getState().dietTypes).toEqual(DEFAULT_PREFERENCES.dietTypes);
    expect(usePreferencesStore.getState().tastePreferences).toBe(DEFAULT_PREFERENCES.tastePreferences);
    expect(client.getQueryData(['planList', 1])).toBeUndefined();
  });

  // A save still on its way, or queued behind one, would go with the session.
  it('waits for every save still on its way before logging out', async () => {
    const answers: (() => void)[] = [];
    mockedUpdateProfile.mockImplementation((change: object) => new Promise((resolve) => {
      answers.push(() => resolve({ ...mockProfile, ...change }));
    }));
    const user = userEvent.setup();
    stubAuthFetch({ logout: () => Promise.resolve({ ok: true, status: 204 }) });
    renderSettings();
    await formReady();
    const logouts = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/auth/logout');

    await user.click(piecesSwitch());
    await user.click(piecesSwitch());
    await user.click(screen.getByRole('button', { name: 'Logout' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(logouts()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Logout' })).toBeDisabled();

    await act(async () => answers[0]());
    await waitFor(() => expect(patches()).toHaveLength(2));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(logouts()).toHaveLength(0);

    await act(async () => answers[1]());
    await waitFor(() => expect(logouts()).toHaveLength(1));
    expect(patches()).toEqual([{ show_pieces: true }, { show_pieces: false }]);
  });

  it('logs out anyway after 10 s when a save hangs', async () => {
    mockedUpdateProfile.mockImplementation(() => new Promise(() => {}));
    stubAuthFetch({ logout: () => Promise.resolve({ ok: true, status: 204 }) });
    const user = userEvent.setup();
    renderSettings();
    await formReady();
    const logouts = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/auth/logout');
    await user.click(piecesSwitch());

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Logout' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(9_900); });
      expect(logouts()).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(logouts()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Every change is saved as it is made: there is no unsaved form to ask about.
  it('logs out at once after a change, with nothing to ask', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, variability: 'experimental' });
    const user = userEvent.setup();
    stubAuthFetch({ logout: () => Promise.resolve({ ok: true, status: 204 }) });
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('radio', { name: /experimental/i }));
    await waitFor(() => expect(saveStatus()).toHaveTextContent('Saved'));
    await user.click(screen.getByRole('button', { name: 'Logout' }));

    await waitFor(() => expect(mockedAuthFetch.mock.calls.filter(([url]) => url === '/auth/logout')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('still clears this browser when the server call fails', async () => {
    const user = userEvent.setup();
    stubAuthFetch({ logout: () => Promise.reject(new Error('network down')) });
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Logout' }));

    await waitFor(() => expect(localStorage.getItem('mealbot_user_id')).toBeNull());
  });
});

describe('Settings on a phone', () => {
  beforeEach(() => setMobileViewport(true));
  afterEach(() => vi.mocked(inApp).mockReturnValue(false));

  it('shows the index of sections with their state, and Logout', async () => {
    renderSettings();

    expect(screen.getByRole('heading', { name: 'Account and settings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cooking and household' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Account and subscription' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'App' })).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Preferences Germany, metric units' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Pantry 0 items, never on the shopping list' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nutrition On screen: off' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account test@test.com, password' })).toBeInTheDocument();
    // The stubbed profile has no subscription, and billing is on for it.
    expect(screen.getByRole('button', { name: 'Subscription No subscription' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'App language English' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Logout' })).toBeInTheDocument();
    // No section is open on the index.
    expect(screen.queryByRole('radio', { name: /traditional/i })).not.toBeInTheDocument();
  });

  it.each([
    ['en', 'Privacy Policy', '/privacy', 'Terms of Service', '/terms'],
    ['cs', 'Zásady ochrany osobních údajů', '/cs/privacy', 'Obchodní podmínky', '/cs/terms'],
  ] as const)('in the phone apps the list ends with the policy and the terms (%s)', async (locale, ...expected) => {
    useLocaleStore.setState({ locale, explicit: true });
    vi.mocked(inApp).mockReturnValue(true);
    renderSettings();
    const links = await screen.findAllByRole('link');
    expect(links.flatMap((link) => [link.textContent!.replace('↗', ''), link.getAttribute('href')])).toEqual(expected);
    // Outside /app, so the phone opens them in its browser.
    links.forEach((link) => expect(link).toHaveAttribute('target', '_blank'));
  });

  it('on the website they are not in the list: its footer has them', () => {
    renderSettings();
    expect(screen.queryAllByRole('link')).toEqual([]);
  });

  // The top bar's account button that opened Settings is gone on a phone.
  it('puts the focus on Back when it comes in from another screen', async () => {
    window.history.replaceState({ from: 'today' }, '', '/app/settings');
    renderSettings();
    expect(screen.getByRole('button', { name: 'Back' })).toHaveFocus();

    // Kept mounted after a visit: the next visit needs it as much.
    act(() => navigate('today'));
    screen.getByRole('button', { name: 'Back' }).blur();
    act(() => openSettings(null));
    expect(screen.getByRole('button', { name: 'Back' })).toHaveFocus();
  });

  it('leaves the focus alone on a page opened at its address', () => {
    renderSettings();
    expect(screen.getByRole('button', { name: 'Back' })).not.toHaveFocus();
  });

  it('says a consent to an older text needs renewing', async () => {
    stubAuthFetch({ user: { health_consent: false, health_consent_at: '2026-04-03T10:00:00Z' } });
    renderSettings();

    expect(await screen.findByRole('button', { name: 'Diet and allergy data Consent needs renewing' })).toBeInTheDocument();
  });

  it('reads all Czech on the index, plural forms included', async () => {
    stubAuthFetch({ staples: ['flour', 'rice', 'oil'] });
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = renderSettings();

    expect(
      await screen.findByRole('button', { name: 'Spíž 3 položky, nikdy na nákupním seznamu' }),
    ).toBeInTheDocument();
    // The stored country is an English name; the row names it in Czech.
    expect(
      await screen.findByRole('button', { name: 'Předvolby Německo, metrické jednotky' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Účet test@test.com, heslo' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Účet a\spředplatné$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Předplatné Bez předplatného' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('names the stored country as it is while the list is not there', async () => {
    stubAuthFetch();
    const stubbed = mockedAuthFetch.getMockImplementation() as (url: string) => Promise<unknown>;
    mockedAuthFetch.mockImplementation((url: string) =>
      url === '/countries' ? Promise.reject(new Error('network')) : stubbed(url),
    );
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    renderSettings();

    expect(
      await screen.findByRole('button', { name: 'Předvolby Germany, metrické jednotky' }),
    ).toBeInTheDocument();
  });

  it('opens a section as its own screen and goes back to its row', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: /^Pantry/ }));

    expect(window.location.pathname).toBe('/app/settings/pantry');
    expect(window.history.state).toEqual({ from: 'account' });
    expect(screen.getByRole('heading', { name: 'Pantry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to settings' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Logout' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to settings' }));

    await waitFor(() => expect(window.location.pathname).toBe('/app/settings'));
    expect(screen.getByRole('button', { name: /^Pantry/ })).toHaveFocus();
  });

  it('puts the index in place of a section reached by a link', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/app/settings/language');
    renderSettings();
    const before = window.history.length;

    await user.click(screen.getByRole('button', { name: 'Back to settings' }));

    expect(window.location.pathname).toBe('/app/settings');
    expect(window.history.length).toBe(before);
  });

  it('leaves for Today from an index reached by a link', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(window.location.pathname).toBe('/app');
  });

  it('shows the section a desktop had open after a rotation', async () => {
    setMobileViewport(false);
    window.history.replaceState(null, '', '/app/settings/data');
    const { rerender } = renderSettings();

    setMobileViewport(true);
    rerender(<Settings />);

    expect(screen.getByRole('heading', { name: 'Your data' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to settings' })).toHaveFocus();
  });
});
