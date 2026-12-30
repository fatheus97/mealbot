import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth, useShowPieces } from './AuthContext';
import { useUserProfile } from '../hooks/useServerState';
import { DEFAULT_LOCALE, useLocaleStore } from '../store/useLocaleStore';
import { useUseUpStore } from '../store/useUseUpStore';
import { keepList, readKeptList } from '../utils/keptShopping';
import type { ReactNode } from 'react';

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

const okEmpty = () =>
  ({
    ok: true,
    status: 200,
    json: () => Promise.resolve({}),
    text: () => Promise.resolve('{}'),
  }) as unknown as Response;

beforeEach(() => {
  // AuthProvider mounts and fires authFetch("/config") (and /users when a
  // localStorage hint exists). Default everything to a harmless ok-empty
  // response; specific tests override per URL.
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okEmpty()));
  localStorage.clear();
});

describe('AuthContext bootstrap', () => {
  it('initializes userId from localStorage hint', () => {
    localStorage.setItem('mealbot_user_id', '42');
    localStorage.setItem('mealbot_user_email', 'test@x.com');

    const { result } = renderHook(() => useAuth(), { wrapper });

    expect(result.current.userId).toBe(42);
    expect(result.current.email).toBe('test@x.com');
  });

  it('returns null userId when localStorage is empty', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.userId).toBeNull();
  });

  it('reads the settings and the account until the server answers, then no more', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      localStorage.setItem('mealbot_user_id', '42');
      let signal = false;
      const asked: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const path = url.replace(/^.*\/api/, '');
        asked.push(path);
        if (!signal) throw new TypeError('Failed to fetch');
        return Response.json(path === '/config'
          ? { registration_enabled: false, households_enabled: true, annual_billing_available: true }
          : { id: 42, email: 'test@x.com', onboarding_completed: true, can_send_feedback: true });
      }));
      const { result } = renderHook(() => useAuth(), { wrapper });

      // Closed only when the server says so: this one has said nothing.
      await waitFor(() => expect(result.current.registrationEnabled).toBe(true));
      expect(result.current.userId).toBe(42);
      expect(result.current.householdsEnabled).toBe(false);

      signal = true;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(result.current.registrationEnabled).toBe(false);
      expect(result.current.householdsEnabled).toBe(true);
      expect(result.current.annualBillingAvailable).toBe(true);
      expect(result.current.canSendFeedback).toBe(true);

      const before = asked.length;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(asked).toHaveLength(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('useAuth throws outside provider', () => {
    expect(() => renderHook(() => useAuth())).toThrow(
      'useAuth must be used within an AuthProvider',
    );
  });
});

describe('AuthContext login', () => {
  it('login posts JSON to /auth/login and stores profile from response', async () => {
    const profile = {
      id: 7,
      email: 'user@test.com',
      country: null,
      language: 'English',
      measurement_system: 'metric',
      variability: 'traditional',
      include_spices: true,
      track_snacks: true,
      onboarding_completed: true,
      default_day_layout: null,
    };

    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes('/auth/login')) {
        // JSON body — verify shape
        expect(opts?.method).toBe('POST');
        expect(JSON.parse(opts?.body as string)).toEqual({
          email: 'user@test.com',
          password: 'pass',
        });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(profile),
        });
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.login('user@test.com', 'pass');
    });

    expect(result.current.userId).toBe(7);
    expect(result.current.email).toBe('user@test.com');
    expect(result.current.onboardingCompleted).toBe(true);
    expect(localStorage.getItem('mealbot_user_id')).toBe('7');
    expect(localStorage.getItem('mealbot_user_email')).toBe('user@test.com');
    // No token written to localStorage anymore — cookie-only auth.
    expect(localStorage.getItem('mealbot_token')).toBeNull();
  });

  it('login throws on non-ok response', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/auth/login')) {
        return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    await expect(
      act(async () => {
        await result.current.login('bad@test.com', 'wrong');
      }),
    ).rejects.toThrow('Login failed');
  });
});

describe('AuthContext register', () => {
  afterEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('sends the UI locale, which the backend stores as the new account language', async () => {
    // AuthBar's sign-up: a Czech UI must make a Czech account, and the server
    // reads this header for User.language.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      // The follow-up login gets the ok-empty default and fails; only the
      // register request matters here.
      await result.current.register('new@test.com', 'GoodPass123', true).catch(() => undefined);
    });

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      ([url]) => String(url).endsWith('/users/register'),
    );
    expect(call).toBeDefined();
    expect((call![1] as RequestInit & { headers: Record<string, string> }).headers['Accept-Language']).toBe('cs');
  });
});

describe('AuthContext logout', () => {
  it('logout posts to /auth/logout and clears localStorage + state', async () => {
    localStorage.setItem('mealbot_kept_ticks', '{}');
    localStorage.setItem('mealbot_kept_list', '{}');
    localStorage.setItem('cookmode:7:0:1', '{"step":3}');
    localStorage.setItem('cookmode:cooknow', '{"step":1}');
    localStorage.setItem('mealbot-locale', '{}');
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_user_email', 'a@b.com');
    localStorage.setItem('mealbot_onboarding', 'true');

    let logoutCalled = false;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/auth/logout')) {
        logoutCalled = true;
        return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.logout();
    });

    expect(logoutCalled).toBe(true);
    expect(result.current.userId).toBeNull();
    expect(result.current.email).toBe('');
    expect(localStorage.getItem('mealbot_user_id')).toBeNull();
    expect(localStorage.getItem('mealbot_user_email')).toBeNull();
    expect(localStorage.getItem('mealbot_onboarding')).toBeNull();
    expect(localStorage.getItem('mealbot_kept_ticks')).toBeNull();
    expect(localStorage.getItem('mealbot_kept_list')).toBeNull();
    // The privacy policy: of what the page stored, only the language stays.
    expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))).toEqual(['mealbot-locale']);
  });

  it("logout forgets the New forms' use-up chips, which name this account's food", async () => {
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_user_email', 'a@b.com');
    const { result } = renderHook(() => useAuth(), { wrapper });
    useUseUpStore.getState().sync('plan_ahead', ['chicken']);

    await act(async () => {
      await result.current.logout();
    });

    expect(useUseUpStore.getState().lists.plan_ahead.chips).toEqual([]);
  });

  it('logout still clears local state when server call fails', async () => {
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_user_email', 'a@b.com');

    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/auth/logout')) {
        return Promise.reject(new Error('network down'));
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.userId).toBeNull();
    expect(localStorage.getItem('mealbot_user_id')).toBeNull();
  });
});

describe('AuthContext admin flag', () => {
  const adminProfile = {
    id: 9,
    email: 'admin@test.com',
    country: null,
    language: 'English',
    measurement_system: 'metric',
    variability: 'traditional',
    include_spices: true,
    track_snacks: true,
    onboarding_completed: true,
    is_admin: true,
    default_day_layout: null,
  };

  it('login sets isAdmin and persists the hint for an admin profile', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/auth/login')) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(adminProfile) });
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => {
      await result.current.login('admin@test.com', 'pass');
    });

    expect(result.current.isAdmin).toBe(true);
    expect(localStorage.getItem('mealbot_is_admin')).toBe('true');
  });

  it('logout clears isAdmin and its hint', async () => {
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_is_admin', 'true');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/auth/logout')) {
        return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.isAdmin).toBe(true); // seeded from the hint

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.isAdmin).toBe(false);
    expect(localStorage.getItem('mealbot_is_admin')).toBeNull();
  });

  it('bootstrap downgrades a stale admin hint when /users returns is_admin:false', async () => {
    // The exact scenario the PR claims to have verified: a browser carrying a
    // stale mealbot_is_admin=true whose live session is now a non-admin.
    localStorage.setItem('mealbot_user_id', '5');
    localStorage.setItem('mealbot_user_email', 'x@y.com');
    localStorage.setItem('mealbot_is_admin', 'true');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (url.includes('/users')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ...adminProfile, id: 5, email: 'x@y.com', is_admin: false }),
        });
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    // Reconciled to false once /users resolves; the stale hint is cleared.
    await waitFor(() => expect(result.current.isAdmin).toBe(false));
    expect(localStorage.getItem('mealbot_is_admin')).toBeNull();
  });
});

describe('AuthContext Stripe customer flag', () => {
  it('seeds hasStripeCustomer from its hint and reconciles it with the server', async () => {
    localStorage.setItem('mealbot_user_id', '5');
    localStorage.setItem('mealbot_user_email', 'x@y.com');
    localStorage.setItem('mealbot_has_stripe_customer', 'true');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/users')
          ? ({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ id: 5, email: 'x@y.com', is_comped: true, has_stripe_customer: false }),
            } as unknown as Response)
          : okEmpty(),
      ),
    );

    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.hasStripeCustomer).toBe(true); // first paint, from the hint

    // The server says otherwise: the state and the stale hint both follow it.
    await waitFor(() => expect(result.current.hasStripeCustomer).toBe(false));
    expect(localStorage.getItem('mealbot_has_stripe_customer')).toBeNull();
  });
});

describe('AuthContext misc', () => {
  it('granting health consent refreshes the household, which shows a profile only with consent', async () => {
    const profile = { id: 7, email: 'user@test.com', health_consent_at: '2026-11-08T08:00:00Z' };
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/users/health-consent')
          ? ({ ok: true, status: 200, json: () => Promise.resolve(profile) } as unknown as Response)
          : okEmpty(),
      ),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const own = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    );

    const { result } = renderHook(() => useAuth(), { wrapper: own });
    await act(async () => {
      await result.current.grantHealthConsent();
    });

    // The last two warn about the saved allergies, now that they may be used.
    for (const key of ['household', 'cookbook', 'mealEntries']) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: [key] });
    }
  });

  it('a change of the health consent leaves no list on the phone that says otherwise', async () => {
    localStorage.setItem('mealbot_user_id', '7');
    const profile = { id: 7, email: 'user@test.com', onboarding_completed: true };
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      // The list itself cannot be read now.
      url.includes('/shopping') ? Response.json({}, { status: 500 }) : Response.json(profile)));
    const { result } = renderHook(() => useAuth(), { wrapper });
    const kept = { items: [{ name: 'rice', quantity_grams: 100 }], ticked: [], traces: ['peanuts'] };
    for (const change of ['withdrawHealthConsent', 'grantHealthConsent'] as const) {
      keepList(kept);
      expect(readKeptList()).toEqual(kept);
      await act(() => result.current[change]());
      expect(readKeptList()).toBeUndefined();
    }
  });

  // Welcome's choices end first run: at once here, then on the server.
  const onboardingPatch = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith('/users') && (init as RequestInit | undefined)?.method === 'PATCH',
    );

  it('completeOnboarding keeps the flag and saves it on the server', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.completeOnboarding();
    });
    expect(result.current.onboardingCompleted).toBe(true);
    expect(localStorage.getItem('mealbot_onboarding')).toBe('true');
    await waitFor(() => expect(onboardingPatch(fetchMock)).toHaveLength(1));
    expect(JSON.parse(String((onboardingPatch(fetchMock)[0][1] as RequestInit).body))).toEqual({
      onboarding_completed: true,
    });
    await act(async () => {});
    expect(result.current.onboardingCompleted).toBe(true);
  });

  it('completeOnboarding takes the flag back when the server did not save it', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      Promise.resolve(
        String(url).endsWith('/users') && init?.method === 'PATCH'
          ? ({ ...okEmpty(), ok: false, status: 500 } as Response)
          : okEmpty(),
      ),
    );
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.completeOnboarding();
    });
    expect(result.current.onboardingCompleted).toBe(true);
    await waitFor(() => expect(result.current.onboardingCompleted).toBe(false));
    expect(localStorage.getItem('mealbot_onboarding')).toBeNull();
  });

  it('listens for mealbot:logout event and clears state without re-calling /auth/logout', async () => {
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_user_email', 'a@b.com');

    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    // Track whether /auth/logout was called by the listener — it must NOT be,
    // otherwise we'd loop back into the 401-refresh-dispatch cycle.
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/auth/logout')) {
        // Make this loud so the test fails if we ever wire the listener wrong.
        throw new Error('listener should not call /auth/logout');
      }
      return Promise.resolve(okEmpty());
    });

    const { result } = renderHook(() => useAuth(), { wrapper });

    expect(result.current.userId).toBe(1);
    // Somebody else's address: a dialog that outlives the session must not show it.
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ id: 1, email: 'a@b.com', household_access_email: 'partner@example.com', household_access_lasts: true }),
          { status: 200 },
        ),
      ),
    );
    await act(async () => { await result.current.refreshProfile(); });
    expect(result.current.householdAccessEmail).toBe('partner@example.com');
    expect(result.current.householdAccessLasts).toBe(true);
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/auth/logout')) throw new Error('listener should not call /auth/logout');
      return Promise.resolve(okEmpty());
    });

    act(() => {
      window.dispatchEvent(new Event('mealbot:logout'));
    });

    await waitFor(() => {
      expect(result.current.userId).toBeNull();
    });
    expect(localStorage.getItem('mealbot_user_id')).toBeNull();
    expect(result.current.householdAccessEmail).toBeNull();
    expect(result.current.householdAccessLasts).toBe(false);
  });
});

// One language, set in one place: the app's. The account follows it, because
// emails are written from the account (and plans by a request that names none).
// Through the real api.ts, so what is asserted is what reaches the server.
describe('the account takes the language of the app', () => {
  let accountLanguage = 'English';
  let saveFails = false;
  let reads = 0;

  beforeEach(() => {
    accountLanguage = 'English';
    saveFails = false;
    reads = 0;
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_user_email', 'test@test.com');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string, init?: RequestInit) => {
      if (!url.endsWith('/users')) return Promise.resolve(okEmpty());
      if (init?.method === 'PATCH') {
        if (saveFails) return Promise.resolve({ ...okEmpty(), ok: false, status: 500 } as Response);
        accountLanguage = (JSON.parse(String(init.body)) as { language: string }).language;
      }
      // No two reads are the same object: anything else may have changed too.
      reads += 1;
      const profile = { id: 1, email: 'test@test.com', language: accountLanguage, current_period_end: String(reads) };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(profile) } as unknown as Response);
    });
  });

  afterEach(() => act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false })));

  const requests = (method: string) =>
    (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([url, init]) => String(url).endsWith('/users') && (init as RequestInit | undefined)?.method === method,
    );
  const saved = () => requests('PATCH').map(([, init]) => JSON.parse(String((init as RequestInit).body)) as unknown);

  // A screen reading the profile, as Fridge and MealPlanner do on every load.
  const renderScreen = () =>
    renderHook(() => useUserProfile(useAuth().userId), { wrapper });
  /** Time for a request nobody should make. */
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

  it('on load: an app in Czech over an account in English', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { result } = renderScreen();

    await waitFor(() => expect(result.current.data?.language).toBe('Czech'));
    await settle();
    expect(saved()).toEqual([{ language: 'Czech' }]);
  });

  it('on a switch, and back', async () => {
    const { result } = renderScreen();
    await waitFor(() => expect(result.current.data?.language).toBe('English'));
    await settle();
    expect(saved()).toEqual([]);

    act(() => useLocaleStore.getState().setLocale('cs'));
    await waitFor(() => expect(result.current.data?.language).toBe('Czech'));
    act(() => useLocaleStore.getState().setLocale('en'));
    await waitFor(() => expect(result.current.data?.language).toBe('English'));
    expect(saved()).toEqual([{ language: 'Czech' }, { language: 'English' }]);
  });

  it('ends on the last of two quick switches', async () => {
    const { result } = renderScreen();
    await waitFor(() => expect(result.current.data?.language).toBe('English'));

    // The second is made while the first one's save is still out.
    act(() => useLocaleStore.getState().setLocale('cs'));
    act(() => useLocaleStore.getState().setLocale('en'));

    await waitFor(() => expect(saved()).toEqual([{ language: 'Czech' }, { language: 'English' }]));
    await settle();
    expect(accountLanguage).toBe('English');
    expect(saved()).toHaveLength(2);
  });

  it('tries a failed save once, not in a loop', async () => {
    saveFails = true;
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    renderScreen();

    await waitFor(() => expect(saved()).toEqual([{ language: 'Czech' }]));
    // The failed save reads the profile again, which still says English.
    await waitFor(() => expect(requests('GET').length).toBeGreaterThan(2));
    await settle();
    expect(saved()).toHaveLength(1);
  });
});

// Owner, 2026-12-18: a setting switched on another device never reached the
// iPhone app, a page that stays open for days. Run with the app's own query
// defaults (main.tsx), since those are what kept the old copy.
describe('preferences saved on another device', () => {
  let showPieces = false;
  let billing: Record<string, unknown> = {};
  let profileReads = 0;

  function appClient() {
    return new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 5 * 60_000 } },
    });
  }

  beforeEach(() => {
    showPieces = false;
    billing = {};
    profileReads = 0;
    localStorage.setItem('mealbot_user_id', '1');
    localStorage.setItem('mealbot_user_email', 'test@test.com');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      if (!url.endsWith('/users')) return Promise.resolve(okEmpty());
      profileReads += 1;
      const profile = { id: 1, email: 'test@test.com', show_pieces: showPieces, show_nutrition: false, ...billing };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(profile) } as unknown as Response);
    });
  });

  // A screen reading the profile, as MealPlanner and Settings do, and a
  // recipe reading the pieces preference from the context.
  function renderScreen(queryClient: QueryClient) {
    return renderHook(
      () => {
        useUserProfile(useAuth().userId);
        return { pieces: useShowPieces(), auth: useAuth() };
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            <AuthProvider>{children}</AuthProvider>
          </QueryClientProvider>
        ),
      },
    );
  }

  it('shows pieces once the page comes back into view after another device switched them on', async () => {
    const queryClient = appClient();
    const { result } = renderScreen(queryClient);
    await waitFor(() => expect(queryClient.getQueryState(['userProfile', 1])?.status).toBe('success'));
    expect(result.current.pieces).toBe(false);

    showPieces = true;
    // Away for a minute, then back.
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(result.current.pieces).toBe(true));
    expect(localStorage.getItem('mealbot_show_pieces')).toBe('true');
  });

  it('notices a subscription paid for or changed in another tab', async () => {
    // Stripe's page often opens beside the app (a phone's browser and the
    // installed app, two tabs). The one left open went on offering the trial,
    // and its button starts a second subscription.
    billing = { subscription_status: 'none', is_subscribed: false, trial_available: true };
    const queryClient = appClient();
    const { result } = renderScreen(queryClient);
    await waitFor(() => expect(queryClient.getQueryState(['userProfile', 1])?.status).toBe('success'));
    expect(result.current.auth.isSubscribed).toBe(false);
    expect(result.current.auth.appleSubscription).toBeNull();

    const apple = { plan: 'monthly', expires_at: '2026-12-29T10:00:00Z', will_renew: true, payment_failed: false };
    billing = {
      subscription_status: 'trialing',
      is_subscribed: true,
      trial_available: false,
      has_stripe_customer: true,
      current_period_end: '2026-12-29T10:00:00Z',
      cancel_at_period_end: true,
      apple_subscription: apple,
    };
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(result.current.auth.isSubscribed).toBe(true));
    expect(result.current.auth).toMatchObject({
      subscriptionStatus: 'trialing',
      trialAvailable: false,
      hasStripeCustomer: true,
      currentPeriodEnd: '2026-12-29T10:00:00Z',
      cancelAtPeriodEnd: true,
      appleSubscription: apple,
    });

    // The next person on this browser must not inherit it.
    act(() => { window.dispatchEvent(new Event('mealbot:logout')); });
    expect(result.current.auth.appleSubscription).toBeNull();
  });

  it('does not read the profile again for a return within half a minute', async () => {
    const queryClient = appClient();
    renderScreen(queryClient);
    await waitFor(() => expect(queryClient.getQueryState(['userProfile', 1])?.status).toBe('success'));
    const before = profileReads;

    act(() => { window.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    expect(profileReads).toBe(before);
  });
});

describe('an address confirmed somewhere else', () => {
  // An ad opens in Facebook's or Instagram's own browser; the confirmation link
  // in the mail opens in the phone's. Back in the first one the banner went on
  // asking, and "send it again" answered "Sent" while the server sent nothing.
  let verified: boolean;
  const reads = () =>
    vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/users')).length;

  beforeEach(() => {
    verified = false;
    vi.mocked(fetch).mockImplementation((input) =>
      Promise.resolve(
        String(input).endsWith('/users')
          ? ({ ok: true, status: 200, json: () => Promise.resolve({ id: 7, email: 'a@b.cz', email_verified: verified }) } as unknown as Response)
          : okEmpty(),
      ));
    localStorage.setItem('mealbot_user_id', '7');
    localStorage.setItem('mealbot_email_verified', 'false');
  });

  const signedIn = async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(reads()).toBe(1));
    expect(result.current.emailVerified).toBe(false);
    return result;
  };

  it('is noticed when the person comes back to the page', async () => {
    const result = await signedIn();
    verified = true;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(result.current.emailVerified).toBe(true));
    // Confirmed: coming back asks no more.
    const before = reads();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(reads()).toBe(before);
  });

  it('is noticed when they ask for the link again', async () => {
    const result = await signedIn();
    verified = true;
    await act(() => result.current.resendVerification());
    expect(result.current.emailVerified).toBe(true);
  });
});
