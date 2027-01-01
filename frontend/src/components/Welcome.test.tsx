import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Welcome } from './Welcome';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { usePreferencesStore } from '../store/usePreferencesStore';
import { cameFrom } from '../navigation/view';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import type { UserProfile } from '../types';
import { QUESTIONS_VERSION, USUAL_QUICK } from '../utils/tastes';

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  resendVerificationEmail: vi.fn(),
}));

import { authFetch, fetchUserProfile, resendVerificationEmail, updateUserProfile } from '../api';

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchProfile = fetchUserProfile as ReturnType<typeof vi.fn>;
const mockedUpdateProfile = updateUserProfile as ReturnType<typeof vi.fn>;
const mockedResend = resendVerificationEmail as ReturnType<typeof vi.fn>;

// A brand-new account: every preference at its column default, never saved.
const freshProfile: UserProfile = {
  id: 1,
  email: 'new@example.test',
  country: null,
  language: 'English',
  measurement_system: 'metric',
  variability: 'traditional',
  include_spices: true,
  track_snacks: true,
  show_pieces: false,
  show_nutrition: false,
  need_to_use_enabled: true,
  waste_tracking_enabled: false,
  onboarding_completed: false,
  is_admin: false,
  default_day_layout: null,
  tastes: null,
  questions_seen: 0,
};
// Somebody the questions about taste are behind.
const asked: UserProfile = {
  ...freshProfile,
  questions_seen: QUESTIONS_VERSION,
};

/** GET /fridge as the server answers it: the list and its version token. */
const fridgeReply = (items: unknown[]) =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'X-Fridge-Version': '1:3' }),
    json: () => Promise.resolve(items),
  }) as Response;

function signIn({ verified }: { verified: boolean }) {
  localStorage.setItem('mealbot_user_id', '1');
  localStorage.setItem('mealbot_user_email', 'new@example.test');
  if (!verified) localStorage.setItem('mealbot_email_verified', 'false');
}

/** MainLayout's half: Welcome while first run lasts, as App shows it on Today. */
function renderWelcome(profile = asked) {
  const onShown = vi.fn();
  function Harness() {
    const { onboardingCompleted } = useAuth();
    return onboardingCompleted ? <p>ONBOARDING_DONE</p> : <Welcome onShown={onShown} />;
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  queryClient.setQueryData(['userProfile', 1], profile);
  mockedFetchProfile.mockResolvedValue(profile);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
  return { ...render(<Harness />, { wrapper }), onShown };
}

const card = (name: RegExp) => screen.getByRole('button', { name });

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/app');
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  usePreferencesStore.setState({ mode: 'plan_ahead' });
  mockedAuthFetch.mockReset();
  mockedAuthFetch.mockImplementation((url: string) => {
    if (url === '/fridge') return Promise.resolve(fridgeReply([]));
    if (url === '/config') return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    // The bootstrap's GET /users: the session hints above stand.
    return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
  });
  mockedFetchProfile.mockReset();
  mockedFetchProfile.mockResolvedValue(freshProfile);
  mockedUpdateProfile.mockReset();
  mockedUpdateProfile.mockResolvedValue({ ...freshProfile, onboarding_completed: true });
  mockedResend.mockReset();
  mockedResend.mockResolvedValue(undefined);
});

describe('Welcome', () => {
  it('offers the plan for several days first, and asks for no other preferences first', async () => {
    signIn({ verified: true });
    renderWelcome();

    expect(screen.getByRole('heading', { name: 'Where shall we start?' })).toBeInTheDocument();
    expect(screen.getByText('Welcome to Mealbot')).toBeInTheDocument();
    expect(screen.getAllByRole('button')[0]).toBe(card(/Recommended Plan meals for several days/));
    expect(card(/Scan your shopping/)).toBeInTheDocument();
    expect(card(/Get a meal idea for now/)).toBeInTheDocument();
    expect(card(/Country, cuisine style, units Set preferences/)).toBeInTheDocument();
    // No forced step: no preferences form, no dialog, nothing saved yet.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockedUpdateProfile).not.toHaveBeenCalled();
  });

  it('the plan completes onboarding and opens New in Plan ahead mode', async () => {
    usePreferencesStore.setState({ mode: 'cook_now' });
    signIn({ verified: true });
    renderWelcome();
    await userEvent.setup().click(card(/Plan meals for several days/));

    expect(screen.getByText('ONBOARDING_DONE')).toBeInTheDocument();
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({ onboarding_completed: true });
    expect(window.location.pathname).toBe('/app/new');
    expect(usePreferencesStore.getState().mode).toBe('plan_ahead');
  });

  it('Scan completes onboarding and opens the scan screen, with the fridge list behind it', async () => {
    signIn({ verified: true });
    renderWelcome();
    await userEvent.setup().click(card(/Scan your shopping/));

    expect(screen.getByText('ONBOARDING_DONE')).toBeInTheDocument();
    expect(localStorage.getItem('mealbot_onboarding')).toBe('true');
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({ onboarding_completed: true });
    expect(window.location.pathname).toBe('/app/fridge/scan');
    // Its Back (or adding the items) returns to the list it fills.
    expect(cameFrom()).toBe('fridge');
  });

  it('Cook now completes onboarding and opens New in Cook now mode', async () => {
    signIn({ verified: true });
    renderWelcome();
    await userEvent.setup().click(card(/Get a meal idea for now/));

    expect(screen.getByText('ONBOARDING_DONE')).toBeInTheDocument();
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({ onboarding_completed: true });
    expect(window.location.pathname).toBe('/app/new');
    expect(usePreferencesStore.getState().mode).toBe('cook_now');
  });

  it('the preferences row completes onboarding and opens Settings at Preferences', async () => {
    signIn({ verified: true });
    renderWelcome();
    await userEvent.setup().click(card(/Set preferences/));

    expect(screen.getByText('ONBOARDING_DONE')).toBeInTheDocument();
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({ onboarding_completed: true });
    expect(window.location.pathname).toBe('/app/settings/preferences');
  });

  it('comes back when the server did not record the choice', async () => {
    mockedUpdateProfile.mockRejectedValue(new Error('Profile update failed: 500'));
    signIn({ verified: true });
    renderWelcome();
    await userEvent.setup().click(card(/Get a meal idea for now/));

    // The server still says first run, so the flag follows it back.
    expect(await screen.findByRole('heading', { name: 'Where shall we start?' })).toBeInTheDocument();
    expect(localStorage.getItem('mealbot_onboarding')).toBeNull();
  });

  it('tells MainLayout while it is on screen, so the email banner gives way to its card', () => {
    signIn({ verified: true });
    const { onShown, unmount } = renderWelcome();
    expect(onShown).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onShown).toHaveBeenLastCalledWith(false);
  });
});

describe('Welcome, the questions about taste', () => {
  const answer = (name: string) => screen.getByRole('button', { name });
  const title = (name: string) => screen.getByRole('heading', { name });

  it('asks five, saves the answers once and goes on to the three ways in', async () => {
    signIn({ verified: true });
    renderWelcome(freshProfile);
    const user = userEvent.setup();

    // Cuisines first: many stop after one question.
    expect(title('Which cuisines do you like?')).toBeInTheDocument();
    expect(screen.getByText('Your taste, 1 of 5')).toBeInTheDocument();
    expect(screen.getByText(/^You set diets and allergies when you make a plan, not here/)).toBeInTheDocument();
    await user.click(answer('Italian'));
    await user.click(answer('Next'));
    await user.click(answer('porridge'));
    await user.click(answer('pancakes'));
    await user.click(answer('pancakes')); // and off again
    await user.type(screen.getByLabelText('Something else'), 'shakshuka, Porridge{Enter}');
    expect(answer('shakshuka')).toHaveAttribute('aria-pressed', 'true');
    await user.click(answer('Next'));

    // The next title has the focus. A question left empty is no answer.
    expect(title('What do you like for lunch?')).toHaveFocus();
    await user.click(answer('Next'));
    await user.click(answer('Back'));
    // Typed and not added: counts all the same.
    await user.type(screen.getByLabelText('Something else'), 'big salads');
    await user.click(answer('Next'));
    await user.click(answer('Back'));
    expect(answer('big salads')).toHaveAttribute('aria-pressed', 'true');
    await user.click(answer('Next'));
    await user.type(screen.getByLabelText('Something else'), 'goulash');
    await user.click(answer('Next'));
    expect(screen.getByRole('heading', { name: 'When should a meal be quick?' })).toHaveFocus();
    expect(mockedUpdateProfile).not.toHaveBeenCalled();
    await user.click(answer('Done'));

    expect(await screen.findByRole('heading', { name: 'Where shall we start?' })).toHaveFocus();
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({
      tastes: { breakfasts: ['porridge', 'shakshuka'], lunches: ['big salads'], dinners: ['goulash'], likes: ['Italian'], quick: USUAL_QUICK },
      questions_seen: QUESTIONS_VERSION,
    });
  });

  it('skipped at once, saves only that they were asked', async () => {
    signIn({ verified: true });
    renderWelcome(freshProfile);
    await userEvent.setup().click(answer('Skip the questions'));
    expect(title('Where shall we start?')).toHaveFocus();
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({ questions_seen: QUESTIONS_VERSION });
  });

  it('skipped halfway, keeps what was answered', async () => {
    signIn({ verified: true });
    renderWelcome(freshProfile);
    const user = userEvent.setup();
    await user.click(answer('Italian'));
    await user.click(answer('Skip the questions'));
    expect(await screen.findByRole('heading', { name: 'Where shall we start?' })).toBeInTheDocument();
    expect(mockedUpdateProfile).toHaveBeenCalledExactlyOnceWith({
      tastes: { breakfasts: [], lunches: [], dinners: [], likes: ['Italian'], quick: null },
      questions_seen: QUESTIONS_VERSION,
    });
  });

  it('says so when the answers were not saved, and keeps them', async () => {
    mockedUpdateProfile.mockRejectedValueOnce(new Error('Profile update failed: 500'));
    signIn({ verified: true });
    renderWelcome(freshProfile);
    const user = userEvent.setup();
    await user.click(answer('Italian'));
    await user.click(answer('Skip the questions'));
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't save your answers");
    expect(answer('Italian')).toHaveAttribute('aria-pressed', 'true');
    await user.click(answer('Skip the questions'));
    expect(await screen.findByRole('heading', { name: 'Where shall we start?' })).toBeInTheDocument();
  });

  it('stops at ten of a list', async () => {
    signIn({ verified: true });
    renderWelcome(freshProfile);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Something else'), 'a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11{Enter}');
    expect(screen.queryByRole('button', { name: 'a11' })).not.toBeInTheDocument();
    expect(answer('Italian')).toBeDisabled();
    expect(screen.getByText(/^You have picked 10/)).toBeInTheDocument();
    await user.click(answer('a1'));
    expect(answer('Italian')).toBeEnabled();
  });
});

describe('Welcome email card', () => {
  const cardTitle = 'Confirm your email before you create your first meal plan';

  it('is there only while the address is unconfirmed', () => {
    signIn({ verified: true });
    const verified = renderWelcome();
    expect(screen.queryByText(cardTitle)).not.toBeInTheDocument();
    verified.unmount();

    localStorage.clear();
    signIn({ verified: false });
    renderWelcome();
    const status = screen.getByRole('status');
    expect(within(status).getByText(cardTitle)).toBeInTheDocument();
    expect(within(status).getByText('We sent the link to new@example.test.')).toBeInTheDocument();
    // The board's card, not the accent banner: the same component, one state.
    expect(within(status).queryByText('Confirm your email address')).not.toBeInTheDocument();
  });

  it('sends the link again, and keeps the way out of a mistyped address', async () => {
    signIn({ verified: false });
    renderWelcome();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Send again' }));

    expect(mockedResend).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Sent ✓')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wrong address?' })).toBeInTheDocument();
    // Resending is not a way in: first run goes on.
    expect(mockedUpdateProfile).not.toHaveBeenCalled();
  });

  it('says so when the resend fails', async () => {
    mockedResend.mockRejectedValue(new Error('429'));
    signIn({ verified: false });
    renderWelcome();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send again' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't resend just now");
  });
});

describe('Welcome in Czech', () => {
  it('uses the board wording, and leaves no English behind', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    signIn({ verified: false });
    renderWelcome();

    expect(screen.getByRole('heading', { name: 'Čím začneme?' })).toBeInTheDocument();
    await screen.findByText('Naplánujte si jídla na víc dní, nebo začněte tím, co máte doma.');
    // Raw textContent: Testing Library's matchers fold the no-break spaces
    // after single-letter prepositions into plain ones, and those are copy.
    const text = document.body.textContent ?? '';
    for (const exact of [
      'Vítejte v\u00a0Mealbotu',
      'Naplánujte si jídla na víc dní, nebo začněte tím, co máte doma.',
      'Doporučujeme',
      'Naplánovat jídla na víc dní',
      'Recepty i\u00a0nákupní seznam najednou. V\u00a0dalším kroku nastavíte počet lidí, diety a\u00a0alergie.',
      'Naskenovat nákup',
      'Vyfoťte účtenku nebo potraviny. Položky zkontrolujete a\u00a0přidáte do lednice.',
      'Rovnou vymyslet jídlo',
      'Jeden recept na teď podle toho, na co máte chuť. Lednici doplníte později.',
      'Země, styl kuchyně, jednotky',
      'Nastavit předvolby',
      'Potvrďte e-mail, než vytvoříte první jídelníček',
      'Odkaz jsme poslali na new@example.test.',
      'Podívejte se i\u00a0do spamu.',
    ]) {
      expect(text).toContain(exact);
    }
    expect(screen.getByRole('button', { name: 'Poslat znovu' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});
