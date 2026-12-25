import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { captureAttribution, __resetAttributionForTests } from '../utils/attribution';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
// Whether the page runs in the phone app.
let app = false;
vi.mock('../appstore/mealbotStore', async (original) => ({
  ...(await original<typeof import('../appstore/mealbotStore')>()),
  inApp: () => app,
}));

import { AuthBar } from './AuthBar';
import { AuthProvider } from '../contexts/AuthContext';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import type { ReactNode } from 'react';
import { setMobileViewport } from '../test/media';
import ui from '../theme/ui.module.css';
import styles from './AuthBar.module.css';

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  requestPasswordReset: vi.fn(),
}));

import { authFetch } from '../api';

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;

function createWrapper(queryClient?: QueryClient) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <AuthProvider>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

const okEmpty = () =>
  ({
    ok: true,
    status: 200,
    json: () => Promise.resolve({}),
  }) as unknown as Response;

const profile = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  email: 'test@x.com',
  country: null,
  language: 'English',
  measurement_system: 'metric',
  variability: 'traditional',
  include_spices: true,
  track_snacks: true,
  onboarding_completed: false,
  is_demo: false,
  default_day_layout: null,
  ...overrides,
});

beforeEach(() => {
  vi.stubGlobal('alert', vi.fn());
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  localStorage.clear();
  mockedAuthFetch.mockClear();
  mockedAuthFetch.mockImplementation((url: string) => {
    if (url === '/config') return Promise.resolve(okEmpty());
    if (url === '/users') return Promise.resolve(okEmpty());
    return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
  });
});

describe('AuthBar', () => {
  it('renders login form by default', () => {
    render(<AuthBar />, { wrapper: createWrapper() });

    expect(screen.getByText('Login')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Email')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Password')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
  });

  it('marks its fields as a login for password managers: username + current-password', () => {
    render(<AuthBar />, { wrapper: createWrapper() });
    const email = screen.getByPlaceholderText('Email');
    const password = screen.getByPlaceholderText('Password');
    expect(email.closest('form')).toBe(password.closest('form'));
    expect(email).toHaveAttribute('autocomplete', 'username');
    expect(email).toHaveAttribute('name', 'email');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(password).toHaveAttribute('name', 'current-password');
  });

  it('calls login on sign in', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(profile({ id: 1, email: 'test@x.com' })),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'test@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(localStorage.getItem('mealbot_user_id')).toBe('1');
    });
  });

  it('submits the login form when Enter is pressed in a field (no mouse click)', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(profile({ id: 1, email: 'test@x.com' })),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'test@x.com');
    // The reported bug: Enter did nothing because the inputs weren't in a <form>.
    // Trailing {Enter} triggers implicit form submission — no Sign In click.
    await user.type(screen.getByPlaceholderText('Password'), 'password123{Enter}');

    await waitFor(() => {
      expect(localStorage.getItem('mealbot_user_id')).toBe('1');
    });
  });

  it('hides Register button when registration_enabled=false', async () => {
    render(<AuthBar />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByPlaceholderText('Email')).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: /^register$/i }),
    ).not.toBeInTheDocument();
  });

  it('offers Register, and does not speak of a closed alpha, when the settings did not come', async () => {
    mockedAuthFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(await screen.findByRole('button', { name: /^register$/i })).toBeInTheDocument();
    expect(screen.queryByText(/closed alpha/)).not.toBeInTheDocument();
  });

  it('opens the forgot-password modal, carrying over the typed email', async () => {
    // The reset flow must be reachable even in a closed alpha — grandfathered
    // users still forget passwords. Shown regardless of registration_enabled.
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByPlaceholderText('Email')).toBeInTheDocument();
    });
    await user.type(screen.getByPlaceholderText('Email'), 'forgot@me.com');
    await user.click(screen.getByRole('button', { name: /forgot your password/i }));

    expect(await screen.findByRole('dialog', { name: /reset your password/i })).toBeInTheDocument();
    // The email typed into the login form is prefilled into the reset form.
    const emailFields = screen.getAllByDisplayValue('forgot@me.com');
    expect(emailFields.length).toBeGreaterThanOrEqual(1);
  });

  it('shows Register button when registration_enabled=true and auto-logs in after register', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ registration_enabled: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () => Promise.resolve({ message: 'Registered' }),
        } as unknown as Response);
      }
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(profile({ id: 9, email: 'new@x.com' })),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    const registerBtn = await screen.findByRole('button', { name: /^register$/i });
    // The consent checkbox gates registration, so tick it first.
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));

    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    await user.click(registerBtn);

    await waitFor(() => {
      expect(localStorage.getItem('mealbot_user_id')).toBe('9');
    });

    const callUrls = mockedAuthFetch.mock.calls.map((c) => c[0] as string);
    expect(callUrls).toContain('/users/register');
    expect(callUrls).toContain('/auth/login');
  });

  it('replays stored first-touch attribution into the register payload', async () => {
    // A prior landing captured this; register must forward it so the signup is
    // traceable to its campaign.
    // Captured from the URL/referrer rather than seeded into localStorage:
    // attribution lives in memory now, so it needs no cookie consent.
    __resetAttributionForTests();
    window.history.replaceState(null, '', '/?utm_source=google&utm_medium=cpc');
    Object.defineProperty(document, 'referrer', {
      value: 'https://ph.example',
      configurable: true,
    });
    captureAttribution();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ registration_enabled: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () => Promise.resolve({ message: 'Registered' }),
        } as unknown as Response);
      }
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(profile({ id: 9, email: 'new@x.com' })),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    const registerBtn = await screen.findByRole('button', { name: /^register$/i });
    // The consent checkbox gates registration, so tick it first.
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    await user.click(registerBtn);

    await waitFor(() => {
      expect(
        mockedAuthFetch.mock.calls.some((c) => c[0] === '/users/register'),
      ).toBe(true);
    });
    const registerCall = mockedAuthFetch.mock.calls.find((c) => c[0] === '/users/register')!;
    const body = JSON.parse((registerCall[1] as RequestInit).body as string);
    expect(body).toMatchObject({
      email: 'new@x.com',
      utm_source: 'google',
      utm_medium: 'cpc',
      referrer: 'https://ph.example',
    });
  });

  it('shows "account created" message when registration succeeds but auto-login fails', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ registration_enabled: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () => Promise.resolve({ message: 'Registered' }),
        } as unknown as Response);
      }
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 429,
          json: () => Promise.resolve({}),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    // The consent checkbox gates registration, so tick it first.
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.click(await screen.findByRole('button', { name: /^register$/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toMatch(/account created/i);
    // No userId — the login phase failed.
    expect(localStorage.getItem('mealbot_user_id')).toBeNull();
  });

  it('clears authError on next input change (stale-error UX guard)', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: () => Promise.resolve({}),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'bad@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Password'), 'x');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('hides closed-alpha notice until /config resolves (no flash)', async () => {
    let resolveConfig: (r: unknown) => void = () => {};
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return new Promise((res) => {
          resolveConfig = res;
        });
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    render(<AuthBar />, { wrapper: createWrapper() });

    expect(screen.queryByText(/closed alpha/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^register$/i }),
    ).not.toBeInTheDocument();

    resolveConfig({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ registration_enabled: true }),
    });

    expect(
      await screen.findByRole('button', { name: /^register$/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/closed alpha/i)).not.toBeInTheDocument();
  });

  it('shows inline error when register fails and does not log in', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ registration_enabled: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: () => Promise.resolve({ detail: 'email taken' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'dup@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    // The consent checkbox gates registration, so tick it first.
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.click(await screen.findByRole('button', { name: /^register$/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toMatch(/registration failed/i);
    // The address may be theirs already: say what to do about it, without
    // saying that it is taken (the same sentence covers every refusal).
    expect(banner.textContent).toMatch(/if you already have an account, sign in/i);
    expect(localStorage.getItem('mealbot_user_id')).toBeNull();
  });

  it('tells a rate-limited registrant to come back later, in the language they switch to', async () => {
    // Register's per-IP limits. "Please try again" walks straight back into
    // them. The server's own sentence is NOT rendered: it is in the language of
    // the request, and the switcher beside this panel must re-translate it.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ registration_enabled: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') {
        return Promise.resolve({
          ok: false,
          status: 429,
          json: () =>
            Promise.resolve({ detail: 'Too many sign-up attempts from your network today.' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    useLocaleStore.setState({ locale: 'en', explicit: false });
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'many@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.click(await screen.findByRole('button', { name: /^register$/i }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many sign-up attempts from your network. Please try again later.',
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'cs');

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Z vaší sítě přišlo příliš mnoho pokusů o registraci. Zkuste to prosím znovu později.',
      );
    });
  });

  it('opens the reset dialog for someone who comes from the landing page for it, once', async () => {
    window.history.replaceState(null, '', '/app?forgot=1&utm_content=ad42');
    const { unmount } = render(<AuthBar />, { wrapper: createWrapper() });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(window.location.search).toBe('?utm_content=ad42');
    unmount();
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    window.history.replaceState(null, '', '/');
  });

  it('takes along the address typed on the landing page, once', async () => {
    window.sessionStorage.setItem('mealbot_typed_email', 'eva@example.com');
    window.history.replaceState(null, '', '/app?forgot=1');
    render(<AuthBar />, { wrapper: createWrapper() });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('textbox')).toHaveValue('eva@example.com');
    expect(window.sessionStorage.getItem('mealbot_typed_email')).toBeNull();
    window.history.replaceState(null, '', '/');
  });

  it('says that the demo started on the landing page did not start, once', async () => {
    mockedAuthFetch.mockImplementation((url: string) => url === '/config'
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ demo_mode: true }) } as unknown as Response)
      : Promise.reject(new Error(`Unexpected authFetch: ${url}`)));
    window.history.replaceState(null, '', '/app?demo=failed&utm_content=ad42');
    const { unmount } = render(<AuthBar />, { wrapper: createWrapper() });
    expect(await screen.findByRole('alert')).toHaveTextContent("The demo didn't start.");
    expect(screen.getByRole('button', { name: /try demo/i })).toBeInTheDocument();
    expect(window.location.search).toBe('?utm_content=ad42');
    unmount();
    render(<AuthBar />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: /try demo/i });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    window.history.replaceState(null, '', '/');
  });

  it('says what a household invite needs, and leaves it in the address for after the sign-in', () => {
    window.history.replaceState(null, '', '/app/settings/household?join=abc123');
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(screen.getByText(/You're invited to share a household/)).toBeInTheDocument();
    expect(window.location.search).toBe('?join=abc123');
    window.history.replaceState(null, '', '/');
  });

  it('offers the e-mail keyboard, without a capital first letter', () => {
    render(<AuthBar />, { wrapper: createWrapper() });
    const email = screen.getByPlaceholderText('Email');
    expect(email).toHaveAttribute('inputmode', 'email');
    expect(email).toHaveAttribute('autocapitalize', 'none');
  });

  it.each([
    ['weakpass1', /upper-case letter/i],
    ['WEAKPASS1', /lower-case letter/i],
    ['Weakpassword', /digit/i],
  ])('names the rule %s breaks, not just that registration failed', async (password, rule) => {
    mockedAuthFetch.mockImplementation((url: string) =>
      Promise.resolve({
        ok: true, status: 200, json: () => Promise.resolve(url === '/config' ? { registration_enabled: true } : {}),
      } as unknown as Response));
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), password);
    await user.click(await screen.findByRole('checkbox', { name: /i accept the/i }));
    await user.click(screen.getByRole('button', { name: /^register$/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(rule);
    expect(mockedAuthFetch.mock.calls.filter((c) => c[0] === '/users/register')).toHaveLength(0);
  });

  it('blocks short-password register client-side before hitting the backend', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ registration_enabled: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'short');
    // The consent checkbox gates registration, so tick it first.
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.click(await screen.findByRole('button', { name: /^register$/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toMatch(/at least 8/i);
    const registerCalls = mockedAuthFetch.mock.calls.filter(
      (c) => c[0] === '/users/register',
    );
    expect(registerCalls).toHaveLength(0);
  });

  it('shows inline error on login failure (no window.alert)', async () => {
    const alertSpy = vi.spyOn(window, 'alert');

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ detail: 'bad' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'bad@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toBe('Login failed. Check your credentials.');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('tells a DISABLED account it is disabled, not to check its credentials', async () => {
    // /auth/login answers 403 only for a disabled account (401 is the
    // credential failure). Before this, both collapsed into "Check your
    // credentials" — advice a disabled user can follow forever with the
    // correct password. The backend returns 403 rather than 401 precisely so
    // the SPA can tell them apart.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 403,
          json: () => Promise.resolve({ detail: 'This account has been disabled.' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'off@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('This account has been disabled.');
    // The generic advice must be GONE, not merely accompanied.
    expect(banner.textContent).not.toContain('Check your credentials');
    // The support address is interpolated, not left as a literal placeholder.
    expect(banner.textContent).toContain('info@trymealbot.com');
  });

  it('tells a rate-limited user to wait, not to check their credentials', async () => {
    // /auth/login is capped at 10/minute. "Check your credentials" sends that
    // user straight back into the limit they just hit — the same wrong-advice
    // failure as the disabled-account case, on a different status.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 429,
          json: () => Promise.resolve({ detail: 'Rate limit exceeded' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'fast@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'whatever123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('Too many sign-in attempts');
    expect(banner.textContent).not.toContain('Check your credentials');
  });

  it('falls back to the generic message on an unmapped status (500)', async () => {
    // The status map must stay a allow-list: a 5xx says nothing useful about
    // what the user should do, so the honest answer is the generic one.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({}),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'boom@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'whatever123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toBe('Login failed. Check your credentials.');
  });

  it('re-translates the disabled-account error on a language switch', async () => {
    // Same invariant as the login-failure case below: this branch stores a KEY
    // too. Pinned separately because it is the one branch that could plausibly
    // have been written to render the server's (already-Czech) sentence, which
    // would strand the alert in the old language on a switch.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 403,
          json: () => Promise.resolve({ detail: 'This account has been disabled.' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    useLocaleStore.setState({ locale: 'en', explicit: false });
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'off@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'This account has been disabled.',
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'cs');

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'Tento účet byl zablokován.',
      );
    });
  });

  it('shows inline error when Try Demo fails', async () => {
    const alertSpy = vi.spyOn(window, 'alert');

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ demo_mode: true }),
        } as unknown as Response);
      }
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/demo') {
        return Promise.resolve({
          ok: false,
          status: 503,
          json: () => Promise.resolve({}),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });

    const demoBtn = await screen.findByRole('button', { name: /try demo/i });
    await user.click(demoBtn);

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toBe("The demo didn't start. Please try again in a minute.");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('re-translates a standing error when the language changes', async () => {
    // The bug this pins: the error used to be stored as already-translated
    // TEXT, so switching language re-rendered every other label in the panel
    // and left the red alert stranded in the previous language — for as long
    // as the user left it on screen. It stores the KEY now.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ detail: 'bad' }),
        } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    const user = userEvent.setup();
    useLocaleStore.setState({ locale: 'en', explicit: false });
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.type(screen.getByPlaceholderText('Email'), 'bad@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Login failed. Check your credentials.',
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'cs');

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Přihlášení se nezdařilo. Zkontrolujte přihlašovací údaje.',
      );
    });
  });

  it('keeps the whole panel in one language after a switch', async () => {
    const user = userEvent.setup();
    useLocaleStore.setState({ locale: 'en', explicit: false });
    render(<AuthBar />, { wrapper: createWrapper() });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'cs');

    expect(await screen.findByRole('heading', { name: 'Přihlášení' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Přihlásit se' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Heslo')).toBeInTheDocument();
    // No English survivor anywhere in the panel.
    expect(screen.queryByText(/forgot your password/i)).toBeNull();
  });
});

// The new look (step 11b): one column, and each request's error under the
// button that sent it, so it moves only what is below that button.
describe('AuthBar layout', () => {
  /** True when `later` comes after `earlier` in the document. */
  const follows = (earlier: Element, later: Element) =>
    (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  const config = (body: Record<string, unknown>) => ({
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
  }) as unknown as Response;

  afterEach(() => setMobileViewport(false));

  it('puts a sign-in error under Sign In, above creating an account', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ registration_enabled: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    const register = await screen.findByRole('button', { name: /^register$/i });

    await user.type(screen.getByPlaceholderText('Email'), 'bad@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'wrong');
    const signIn = screen.getByRole('button', { name: /sign in/i });
    await user.click(signIn);

    const alert = await screen.findByRole('alert');
    expect(follows(signIn, alert)).toBe(true);
    expect(follows(alert, register)).toBe(true);
  });

  it('keeps a sign-in error when the terms box is ticked, so nothing below it moves', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ registration_enabled: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/login') {
        return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: /^register$/i });
    await user.type(screen.getByPlaceholderText('Email'), 'bad@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/login failed/i);

    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/login failed/i);
  });

  it('keeps "account created" when the box is unticked, so nobody registers twice', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ registration_enabled: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') {
        return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({}) } as unknown as Response);
      }
      if (url === '/auth/login') {
        return Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({}) } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    const register = await screen.findByRole('button', { name: /^register$/i });
    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    const box = screen.getByRole('checkbox', { name: /i accept the/i });
    await user.click(box);
    await user.click(register);
    expect(await screen.findByRole('alert')).toHaveTextContent(/account created/i);

    await user.click(box);
    expect(box).not.toBeChecked();
    expect(screen.getByRole('alert')).toHaveTextContent(/account created/i);
  });

  it('clears the accept-the-terms error when the box is ticked', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ registration_enabled: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    const register = await screen.findByRole('button', { name: /^register$/i });
    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    await user.click(register);
    expect(await screen.findByRole('alert')).toHaveTextContent(/accept the terms/i);

    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('puts a register error under Register, not under Sign In', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ registration_enabled: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    const register = await screen.findByRole('button', { name: /^register$/i });

    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1');
    // Terms left unticked: the client-side guard answers at once.
    await user.click(register);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/accept the terms/i);
    expect(follows(register, alert)).toBe(true);
    expect(screen.getByRole('button', { name: /sign in/i }).closest('form')).not.toContainElement(alert);
  });

  it('puts a demo error under the demo button', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ registration_enabled: true, demo_mode: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/auth/demo') {
        return Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) } as unknown as Response);
      }
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    const user = userEvent.setup();
    render(<AuthBar />, { wrapper: createWrapper() });
    const demo = await screen.findByRole('button', { name: /try demo/i });
    const register = screen.getByRole('button', { name: /^register$/i });

    await user.click(demo);

    const alert = await screen.findByRole('alert');
    expect(follows(demo, alert)).toBe(true);
    expect(follows(register, alert)).toBe(true);
  });

  it('shows what the demo is as text under its button, not in a title tooltip', async () => {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(config({ demo_mode: true }));
      if (url === '/users') return Promise.resolve(okEmpty());
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
    render(<AuthBar />, { wrapper: createWrapper() });
    const demo = await screen.findByRole('button', { name: /try demo/i });

    // On screen, not in a title tooltip a touch screen never shows.
    expect(demo).not.toHaveAttribute('title');
    expect(demo).toHaveAccessibleDescription(/no signup needed/i);
    expect(demo.nextElementSibling).toBe(screen.getByText(/no signup needed/i));
  });

  it('keeps the closed-alpha sentence one paragraph, not flex items of the block', async () => {
    // .block is a flex column, and <Trans> returns bare text runs around the
    // link: as direct children of the block, the sentence broke into three
    // lines (the text, the address, a lone full stop). jsdom does no layout,
    // so this pins the structure that prevents it. The default /config here
    // leaves registration closed, as it is in production.
    render(<AuthBar />, { wrapper: createWrapper() });
    const mail = await screen.findByRole('link', { name: 'info@trymealbot.com' });
    const sentence = mail.parentElement!;
    expect(sentence.tagName).toBe('P');
    expect(sentence).not.toHaveClass(styles.block);
    expect(sentence.parentElement).toHaveClass(styles.block);
  });

  it('gives the buttons the taller phone size on a phone only', async () => {
    setMobileViewport(true);
    const { unmount } = render(<AuthBar />, { wrapper: createWrapper() });
    expect(screen.getByRole('button', { name: /sign in/i })).toHaveClass(ui.primary, ui.tall);
    unmount();

    setMobileViewport(false);
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(screen.getByRole('button', { name: /sign in/i })).toHaveClass(ui.primary);
    expect(screen.getByRole('button', { name: /sign in/i })).not.toHaveClass(ui.tall);
  });
});

describe('AuthBar in the phone app', () => {
  const answer = (status: number, body: unknown) =>
    ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as unknown as Response;
  let settings: Record<string, unknown>;
  let loginStatus: number;

  beforeEach(() => {
    app = true;
    window.history.replaceState(null, '', '/app');
    settings = { registration_enabled: true, demo_mode: true, demo_enabled: true };
    loginStatus = 200;
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(answer(200, settings));
      if (url === '/users') return Promise.resolve(okEmpty());
      if (url === '/users/register') return Promise.resolve(answer(201, { message: 'Registered' }));
      if (url === '/auth/login') return Promise.resolve(answer(loginStatus, loginStatus < 400 ? profile() : {}));
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });
  });
  afterEach(() => {
    app = false;
  });

  const intro = () => screen.getByRole('heading', { name: 'Dinner from your own fridge' });
  const press = async (name: string) => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name }));
    return user;
  };

  it('opens with what Mealbot does, and no form', () => {
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(intro()).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByPlaceholderText('Email')).toBeNull();
  });

  it('draws the brand mark itself, as in its file, so it is there without a connection', () => {
    const { container } = render(<AuthBar />, { wrapper: createWrapper() });
    const file = readFileSync(resolve(import.meta.dirname, '../../public/brand/mark-full.svg'), 'utf8');
    const brand = new DOMParser().parseFromString(file, 'image/svg+xml');
    const drawing = (root: ParentNode) => ['rect', 'path'].flatMap((tag) => [...root.querySelectorAll(tag)].map((shape) => shape.getAttribute('d') ?? shape.getAttribute('fill')));
    expect(drawing(brand)).toHaveLength(4);
    expect(drawing(container)).toEqual(drawing(brand));
    expect(container.querySelector('img')).toBeNull();
  });

  it('never shows the intro on the web', () => {
    app = false;
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(screen.queryByText('Dinner from your own fridge')).toBeNull();
    expect(screen.getByPlaceholderText('Email')).toBeInTheDocument();
  });

  it('creates an account on a screen of its own, sent with Enter', async () => {
    render(<AuthBar />, { wrapper: createWrapper() });
    const user = await press('Create account');
    expect(screen.getByRole('heading', { name: 'Create your account' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Sign In' })).toBeNull();
    const password = screen.getByPlaceholderText('Password');
    expect(password).toHaveAttribute('autocomplete', 'new-password');
    expect(password).toHaveAccessibleDescription(/at least 8 characters/i);

    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.type(password, 'Correct-horse1{Enter}');
    await waitFor(() => expect(localStorage.getItem('mealbot_user_id')).toBe('1'));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/users/register', expect.anything());
  });

  it('does not create an account without the terms, and says so', async () => {
    render(<AuthBar />, { wrapper: createWrapper() });
    const user = await press('Create account');
    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/terms/i);
    expect(mockedAuthFetch).not.toHaveBeenCalledWith('/users/register', expect.anything());
  });

  it('turns to signing in when the account was made but the sign-in after it failed', async () => {
    loginStatus = 429;
    render(<AuthBar />, { wrapper: createWrapper() });
    const user = await press('Create account');
    await user.type(screen.getByPlaceholderText('Email'), 'new@x.com');
    await user.click(screen.getByRole('checkbox', { name: /i accept the/i }));
    await user.type(screen.getByPlaceholderText('Password'), 'Correct-horse1{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/account created/i);
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Email')).toHaveValue('new@x.com');
  });

  it('signs in on a screen of its own, and goes back to the intro', async () => {
    loginStatus = 401;
    render(<AuthBar />, { wrapper: createWrapper() });
    const user = await press('I already have an account');
    expect(screen.getByRole('heading', { name: 'Login' })).toHaveFocus();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try Demo' })).toBeNull();
    await user.type(screen.getByPlaceholderText('Email'), 'test@x.com');
    await user.type(screen.getByPlaceholderText('Password'), 'wrong{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/login failed/i);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(intro()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'I already have an account' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByPlaceholderText('Email')).toHaveValue('test@x.com');
  });

  it('takes its history entry back once somebody is signed in, so Back leaves the app', async () => {
    const view = render(<AuthBar />, { wrapper: createWrapper() });
    await press('I already have an account');
    expect(window.history.state).toEqual({ auth: 'signIn' });
    view.unmount();
    await waitFor(() => expect(window.history.state).toBeNull());
  });

  it('leaves the history alone when it goes away from the intro', async () => {
    const back = vi.spyOn(window.history, 'back');
    render(<AuthBar />, { wrapper: createWrapper() }).unmount();
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });

  it('offers no account while registration is closed, and no demo where there is none', async () => {
    settings = { registration_enabled: false, demo_mode: false, demo_enabled: false };
    render(<AuthBar />, { wrapper: createWrapper() });
    expect(await screen.findByText(/closed alpha/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try Demo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeInTheDocument();
  });
});
