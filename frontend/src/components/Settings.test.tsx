import { describe, it, expect, vi, beforeEach } from 'vitest';
import { stubLocationReload } from '../test/location';
import { setMobileViewport } from '../test/media';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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
}));

import { authFetch, fetchUserProfile, updateUserProfile, downloadMyData } from '../api';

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

// PreferencesForm fetches /countries and /languages, AuthProvider /config and
// /users, PantryStaples /staples. `canSendFeedback` is the server's audience.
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
    if (url === '/languages') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ entries: [{ code: 'en', name: 'English' }, { code: 'cs', name: 'Czech' }, { code: 'es', name: 'Spanish' }] }) });
    }
    if (url === '/config') return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    if (url === '/users') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ...mockProfile, is_demo: false, can_send_feedback: canSendFeedback, ...user }),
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

/** The form only enables Save once the whitelist has confirmed 'Germany'. */
async function formReady() {
  await waitFor(() => expect(screen.getByDisplayValue('Germany')).toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole('button', { name: /save preferences/i })).toBeEnabled());
}

/** Pretend to be a demo session (the account and data sections go). */
async function asDemo({ householdsEnabled = false } = {}) {
  const AuthCtx = await import('../contexts/AuthContext');
  vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({
    userId: 1,
    email: 'demo-abc@mealbot.local',
    isDemo: true,
    householdsEnabled,
    logout: vi.fn(),
  } as unknown as ReturnType<typeof AuthCtx.useAuth>);
}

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
      'Pantry staples',
      'Health data',
      'Account',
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

    await user.click(screen.getByRole('button', { name: 'Pantry staples' }));

    expect(window.location.pathname).toBe('/app/settings/pantry');
    expect(window.history.length).toBe(before);
    expect(screen.getByRole('button', { name: 'Pantry staples' })).toHaveAttribute('aria-current', 'page');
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

  // The PATCH body is rebuilt field by field, and `Partial<Pick<…>>` type-checks
  // a dropped field: show_pieces once saved as if it worked and silently
  // reverted. Only an assertion on what reaches the API catches it.
  it('sends every preference, changed ones included', async () => {
    mockedUpdateProfile.mockResolvedValueOnce(mockProfile);
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('radio', { name: /experimental/i }));
    await user.click(screen.getByRole('radio', { name: /imperial/i }));
    await user.click(screen.getByRole('checkbox', { name: /show pieces instead of grams/i }));
    await user.click(screen.getByRole('checkbox', { name: /show approximate nutrition/i }));
    await user.click(screen.getByRole('checkbox', { name: /enable "need to use" tracking/i }));
    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    await waitFor(() =>
      expect(mockedUpdateProfile).toHaveBeenCalledWith({
        country: 'Germany',
        language: 'English',
        variability: 'experimental',
        measurement_system: 'imperial',
        include_spices: true,
        show_pieces: true,
        show_nutrition: true,
        track_snacks: true,
        need_to_use_enabled: false,
        waste_tracking_enabled: false,
        default_day_layout: [],
      }),
    );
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
    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    await waitFor(() => expect(client.getQueryState(['fridge', 1])?.isInvalidated).toBe(true));
  });

  it('says it saved and stays, until the next edit', async () => {
    mockedUpdateProfile.mockResolvedValueOnce(mockProfile);
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Preferences' })).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /experimental/i }));
    expect(screen.queryByText('Preferences saved.')).not.toBeInTheDocument();
  });

  it('keeps the form, and the focus on Save, through its own save', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, show_pieces: true });
    // The server holds the new value only once the save has reached it.
    mockedFetchProfile.mockImplementation(() =>
      Promise.resolve(mockedUpdateProfile.mock.calls.length ? { ...mockProfile, show_pieces: true } : mockProfile),
    );
    const countryLoads = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/countries').length;
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('checkbox', { name: /show pieces instead of grams/i }));
    const save = screen.getByRole('button', { name: /save preferences/i });
    const before = { profileLoads: mockedFetchProfile.mock.calls.length, countryLoads: countryLoads() };
    await user.click(save);
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();

    // The save waits for its refetch, which brought back the values just sent.
    expect(mockedFetchProfile.mock.calls.length).toBeGreaterThan(before.profileLoads);
    expect(screen.getByRole('checkbox', { name: /show pieces instead of grams/i })).toBeChecked();
    expect(screen.getByRole('button', { name: /save preferences/i })).toBe(save);
    expect(save).toHaveFocus();
    expect(countryLoads()).toBe(before.countryLoads);
  });

  // Its own save is recognised once. After that, the same values arriving
  // from elsewhere are an outside change like any other.
  it('starts again from an outside change back to what it last saved', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, show_pieces: true });
    mockedFetchProfile.mockImplementation(() =>
      Promise.resolve(mockedUpdateProfile.mock.calls.length ? { ...mockProfile, show_pieces: true } : mockProfile),
    );
    const user = userEvent.setup();
    const { client } = renderSettings();
    await formReady();
    const pieces = () => screen.getByRole('checkbox', { name: /show pieces instead of grams/i });

    await user.click(pieces());
    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();

    act(() => client.setQueryData(['userProfile', 1], { ...mockProfile, show_pieces: false }));
    await waitFor(() => expect(pieces()).not.toBeChecked());
    act(() => client.setQueryData(['userProfile', 1], { ...mockProfile, show_pieces: true }));
    await waitFor(() => expect(pieces()).toBeChecked());
  });

  it('does not say "Saved" over an edit made while the save ran', async () => {
    let finish: (value: unknown) => void = () => {};
    mockedUpdateProfile.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    const nutrition = screen.getByRole('checkbox', { name: /show approximate nutrition/i });
    await user.click(nutrition);
    await act(async () => finish(mockProfile));

    await waitFor(() => expect(screen.getByRole('button', { name: /save preferences/i })).not.toHaveAttribute('aria-disabled'));
    expect(screen.queryByText('Preferences saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /show approximate nutrition/i })).toBeChecked();
    // And it still counts as unsaved.
    await user.click(screen.getByRole('button', { name: 'Logout' }));
    expect(await screen.findByRole('dialog', { name: 'Log out without saving?' })).toBeInTheDocument();
  });

  it('clears "Saved" on a day-layout edit, which fires no change event', async () => {
    mockedUpdateProfile.mockResolvedValueOnce(mockProfile);
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add slot/i }));

    expect(screen.queryByText('Preferences saved.')).not.toBeInTheDocument();
  });

  it('shows an inline error when the save fails', async () => {
    mockedUpdateProfile.mockRejectedValueOnce(new Error('Server error'));
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('button', { name: /save preferences/i }));

    expect(await screen.findByText('Failed to save preferences. Please try again.')).toBeInTheDocument();
  });

  // Settings stays mounted, and the form reads its values once: without the
  // restart, a profile changed meanwhile would show, and save, the old values.
  it('starts the form again from new saved values', async () => {
    const { client } = renderSettings();
    await formReady();

    act(() => client.setQueryData(['userProfile', 1], { ...mockProfile, country: 'France' }));

    expect(await screen.findByDisplayValue('France')).toBeInTheDocument();
  });

  // The old popup asked before dropping unsaved staples on close. The screen
  // keeps every section mounted instead, so nothing is dropped.
  it('keeps unsaved staples while another section is open', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Pantry staples' }));
    await user.type(await screen.findByLabelText('New staple name'), 'flour');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(screen.getByRole('button', { name: 'Preferences' }));
    await user.click(screen.getByRole('button', { name: 'Pantry staples' }));

    expect(screen.getByRole('button', { name: 'Remove flour' })).toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('leaves no English string anywhere when switched to Czech', async () => {
    // Every section is mounted, hidden ones included, so this reads them all.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = renderSettings();
    await screen.findByDisplayValue('Germany');

    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('switches the app language from its section', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/app/settings/language');
    renderSettings();

    await user.click(screen.getByRole('radio', { name: 'Čeština' }));

    expect(useLocaleStore.getState()).toMatchObject({ locale: 'cs', explicit: true });
    expect(screen.getByRole('heading', { level: 2, name: 'Jazyk aplikace' })).toBeInTheDocument();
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

  it('is gone, with your data, for a demo session', async () => {
    // The address is server-generated, the password random, and a demo
    // account is swept within the hour: every one of these could only fail.
    // Households on, so only the demo rule can be what hides that section.
    await asDemo({ householdsEnabled: true });
    renderSettings();

    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).queryByRole('button', { name: 'Household' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Account' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: 'Your data' })).not.toBeInTheDocument();
    expect(screen.queryByText('Email address')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /download my data/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete my account/i })).not.toBeInTheDocument();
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

  it('asks before a logout drops unsaved pantry staples', async () => {
    const user = userEvent.setup();
    stubAuthFetch({ logout: () => Promise.resolve({ ok: true, status: 204 }) });
    renderSettings();
    const logoutCalls = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/auth/logout');

    await user.click(screen.getByRole('button', { name: 'Pantry staples' }));
    await user.type(await screen.findByLabelText('New staple name'), 'flour');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(screen.getByRole('button', { name: 'Logout' }));

    const dialog = await screen.findByRole('dialog', { name: 'Log out without saving?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(logoutCalls()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Remove flour' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Logout' }));
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Log out without saving?' })).getByRole('button', {
        name: 'Discard and log out',
      }),
    );
    await waitFor(() => expect(logoutCalls()).toHaveLength(1));
  });

  it('asks before a logout drops unsaved preferences', async () => {
    const user = userEvent.setup();
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('radio', { name: /experimental/i }));
    await user.click(screen.getByRole('button', { name: 'Logout' }));

    expect(await screen.findByRole('dialog', { name: 'Log out without saving?' })).toBeInTheDocument();
    expect(mockedAuthFetch.mock.calls.filter(([url]) => url === '/auth/logout')).toHaveLength(0);
  });

  it('logs out without asking once the edits are saved', async () => {
    mockedUpdateProfile.mockResolvedValueOnce({ ...mockProfile, variability: 'experimental' });
    const user = userEvent.setup();
    stubAuthFetch({ logout: () => Promise.resolve({ ok: true, status: 204 }) });
    renderSettings();
    await formReady();

    await user.click(screen.getByRole('radio', { name: /experimental/i }));
    await user.click(screen.getByRole('button', { name: /save preferences/i }));
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();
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

  it('shows the index of sections with their state, and Logout', async () => {
    renderSettings();

    expect(screen.getByRole('heading', { name: 'Account and settings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cooking and household' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Account' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'App' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Preferences Germany, English, Metric' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Pantry staples 0 items' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account test@test.com' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'App language English' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Logout' })).toBeInTheDocument();
    // No section is open on the index.
    expect(screen.queryByRole('button', { name: /save preferences/i })).not.toBeInTheDocument();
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

    expect(await screen.findByRole('button', { name: 'Health data Consent needs renewing' })).toBeInTheDocument();
  });

  it('reads all Czech on the index, plural forms included', async () => {
    stubAuthFetch({ staples: ['flour', 'rice', 'oil'] });
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = renderSettings();

    expect(await screen.findByRole('button', { name: 'Zásoby spíže 3 položky' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('opens a section as its own screen and goes back to its row', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: /^Pantry staples/ }));

    expect(window.location.pathname).toBe('/app/settings/pantry');
    expect(window.history.state).toEqual({ from: 'account' });
    expect(screen.getByRole('heading', { name: 'Pantry staples' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to settings' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Logout' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to settings' }));

    await waitFor(() => expect(window.location.pathname).toBe('/app/settings'));
    expect(screen.getByRole('button', { name: /^Pantry staples/ })).toHaveFocus();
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
