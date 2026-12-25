import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getI18n } from './i18n';
import { ResetLinkDeadError } from './contexts/authErrors';
import {
  authFetch,
  createInvite,
  fetchInvites,
  changeEmail,
  changePassword,
  deleteAccount,
  fetchUserProfile,
  mergeFridgeItems,
  answerRestockPrompt,
  fetchRestockStatus,
  redeemInvite,
  resendVerificationEmail,
  requestPasswordReset,
  resetPassword,
  generateRecipe,
  PaywallError,
  revokeInvite,
  scanReceipt,
  updateMeal,
  updateUserProfile,
} from './api';
import { ConflictError } from './utils/httpError';
import { DEFAULT_LOCALE, useLocaleStore } from './store/useLocaleStore';

// Mirror api.ts's resolution so this test passes whether VITE_API_BASE is
// unset (CI: resolves to "/api") or set by docker-compose.override.yml.
const MOCK_BASE = import.meta.env.VITE_API_BASE ?? '/api';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  document.cookie = 'mealbot_csrf=; Path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
});

afterEach(() => {
  document.cookie = 'mealbot_csrf=; Path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  // The store is module-level state shared by every test in the run; leaving it
  // on 'cs' would leak into whatever file vitest picks up next.
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
});

function mockFetch(status: number, body: unknown = {}) {
  (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  });
}

describe('authFetch', () => {
  it('always sends credentials: "include" so cookies travel with the request', async () => {
    mockFetch(200);
    await authFetch('/test');
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe(`${MOCK_BASE}/test`);
    expect(call[1].credentials).toBe('include');
  });

  it('does NOT send Authorization header (cookie-based auth)', async () => {
    mockFetch(200);
    await authFetch('/test');
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].headers['Authorization']).toBeUndefined();
  });

  it('sends the picked UI locale as Accept-Language', async () => {
    // Not the browser's Accept-Language: the backend uses this to write error
    // `detail` sentences on the LOGGED-OUT paths (forgot/reset password), where
    // there is no User.language to read. A Czech UI on an English machine is
    // exactly the case the browser default gets wrong.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    mockFetch(200);
    await authFetch('/test');
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].headers['Accept-Language']).toBe('cs');
  });

  it('lets an explicit per-call Accept-Language win', async () => {
    // The spread order puts caller-supplied headers last on purpose.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    mockFetch(200);
    await authFetch('/test', { headers: { 'Accept-Language': 'en' } });
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].headers['Accept-Language']).toBe('en');
  });

  it("sends the user's local date as X-User-Date, not the UTC one", async () => {
    // The server's clock is UTC; a write that prunes shopping ticks must judge
    // them on the user's day. 12:00 UTC is already tomorrow at UTC+14.
    const tz = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    try {
      mockFetch(200);
      await authFetch('/test', { method: 'PUT' });
      const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(call[1].headers['X-User-Date']).toBe('2026-12-19');
    } finally {
      vi.useRealTimers();
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it('lets an explicit per-call X-User-Date win', async () => {
    mockFetch(200);
    await authFetch('/test', { headers: { 'X-User-Date': '2026-01-02' } });
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].headers['X-User-Date']).toBe('2026-01-02');
  });

  it('attaches X-CSRF-Token from cookie on POST', async () => {
    document.cookie = 'mealbot_csrf=tok-abc; Path=/';
    mockFetch(200);

    await authFetch('/users', { method: 'POST', body: JSON.stringify({}) });

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].headers['X-CSRF-Token']).toBe('tok-abc');
  });

  it('omits X-CSRF-Token on safe methods (GET/HEAD/OPTIONS)', async () => {
    document.cookie = 'mealbot_csrf=tok-abc; Path=/';
    mockFetch(200);

    await authFetch('/users');

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].headers['X-CSRF-Token']).toBeUndefined();
  });

  it('on 401 attempts /auth/refresh and retries the original request', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    // 1st: original 401 → 2nd: refresh 204 → 3rd: retried request 200
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, json: () => Promise.resolve({}) })
      .mockResolvedValueOnce({ ok: true, status: 204, json: () => Promise.resolve({}) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });

    const res = await authFetch('/users');
    expect(res.status).toBe(200);

    const calls = fetchMock.mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0][0]).toBe(`${MOCK_BASE}/users`);
    expect(calls[1][0]).toBe(`${MOCK_BASE}/auth/refresh`);
    expect(calls[2][0]).toBe(`${MOCK_BASE}/users`);
  });

  it('on 401 from /auth/* does NOT recurse into refresh', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: () => Promise.resolve({}) });

    const res = await authFetch('/auth/login', { method: 'POST', body: JSON.stringify({}) });
    expect(res.status).toBe(401);
    // Only the original call — no /auth/refresh attempt.
    expect(fetchMock.mock.calls).toHaveLength(1);
  });

  it('dispatches mealbot:logout when refresh fails', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, json: () => Promise.resolve({}) })
      .mockResolvedValueOnce({ ok: false, status: 401, json: () => Promise.resolve({}) });

    const handler = vi.fn();
    window.addEventListener('mealbot:logout', handler);
    try {
      await authFetch('/users');
    } finally {
      window.removeEventListener('mealbot:logout', handler);
    }
    expect(handler).toHaveBeenCalled();
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Load failed'))],
    ['a restarting backend', () => Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({}) })],
  ])('keeps the session when the refresh meets %s: a dropped connection, not a sign-out', async (_, refresh) => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, json: () => Promise.resolve({}) })
      .mockImplementationOnce(refresh);
    const onLogout = vi.fn();
    window.addEventListener('mealbot:logout', onLogout);
    try {
      const failed = await authFetch('/fridge').catch((e: unknown) => e);
      expect(failed).toBeInstanceOf(TypeError);
      expect((failed as Error).message).toBe(getI18n().t('error.connection'));
    } finally {
      window.removeEventListener('mealbot:logout', onLogout);
    }
    expect(onLogout).not.toHaveBeenCalled();
  });

  it('single-flight refresh: concurrent 401s share one /auth/refresh call', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    // For each of N concurrent calls: original 401 + retry 200. Plus one
    // shared /auth/refresh 204 in the middle.
    // We script it so the first two requests both 401, then one /auth/refresh
    // 204, then both retries succeed. With single-flight, this works; without,
    // there would be TWO refresh calls and the test would fail.
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith('/auth/refresh')) {
        return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
      }
      // Track per-URL retry: first call 401, second call 200.
      if (!fetchMock.mock.results.some((r) =>
        (fetchMock.mock.calls[fetchMock.mock.results.indexOf(r)] as [string, RequestInit])[0] === url &&
        // Find matching prior 200 for same URL
        false
      )) {
        // Fallback simpler counter via closure below.
      }
      return null as never;
    });

    // Simpler: use a per-URL call counter.
    const counts: Record<string, number> = {};
    fetchMock.mockImplementation((url: string) => {
      counts[url] = (counts[url] ?? 0) + 1;
      if (url.endsWith('/auth/refresh')) {
        return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
      }
      // First call to a non-auth URL = 401, subsequent = 200.
      if (counts[url] === 1) {
        return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    });

    const [r1, r2] = await Promise.all([authFetch('/a'), authFetch('/b')]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(counts[`${MOCK_BASE}/auth/refresh`]).toBe(1);
  });
});

describe('fetchUserProfile', () => {
  it('returns parsed JSON on success', async () => {
    const profile = { id: 1, email: 'a@b.com', country: null };
    mockFetch(200, profile);

    const result = await fetchUserProfile();

    expect(result).toEqual(profile);
  });

  it('throws on non-ok response', async () => {
    // Two 401s so refresh fails and the original 401 surfaces unwrapped.
    mockFetch(403);

    await expect(fetchUserProfile()).rejects.toThrow('Profile fetch failed: 403');
  });
});

describe('updateUserProfile', () => {
  it('sends PATCH with body and CSRF header when cookie set', async () => {
    document.cookie = 'mealbot_csrf=patch-token; Path=/';
    const updated = { id: 1, country: 'US' };
    mockFetch(200, updated);

    await updateUserProfile({ country: 'US' });

    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1].method).toBe('PATCH');
    expect(JSON.parse(call[1].body)).toEqual({ country: 'US' });
    expect(call[1].headers['X-CSRF-Token']).toBe('patch-token');
  });

  it('throws on non-ok response', async () => {
    mockFetch(400);

    await expect(updateUserProfile({ country: 'US' })).rejects.toThrow(
      'Profile update failed: 400',
    );
  });
});

describe('admin invites', () => {
  it('createInvite POSTs and returns the minted link', async () => {
    const body = {
      id: 3,
      invite_url: 'http://localhost:5173/?invite=tok',
      expires_at: '2026-07-25T10:00:00Z',
      is_comped: true,
      note: null,
    };
    mockFetch(201, body);
    const res = await createInvite({ is_comped: true, expires_in_hours: 48 });
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe(`${MOCK_BASE}/admin/invites`);
    expect(call[1].method).toBe('POST');
    expect(res.invite_url).toBe('http://localhost:5173/?invite=tok');
  });

  it('fetchInvites GETs the list', async () => {
    mockFetch(200, { invites: [] });
    const res = await fetchInvites();
    expect(res.invites).toEqual([]);
  });

  it('revokeInvite surfaces the backend detail on 409', async () => {
    mockFetch(409, { detail: "This invite has already been used and can't be revoked." });
    await expect(revokeInvite(1)).rejects.toThrow(/already been used/i);
  });
});

describe('redeemInvite', () => {
  it('resolves on 201', async () => {
    mockFetch(201);
    await expect(redeemInvite('tok', 'a@b.com', 'GoodPass123', true)).resolves.toBeUndefined();
  });

  it('sends the UI locale, which the backend stores as the new account language', async () => {
    // The owner's 2026-12-16 test signed up in a Czech invite dialog and got an
    // English account. The server reads this header for User.language.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    mockFetch(201);
    await redeemInvite('tok', 'a@b.com', 'GoodPass123', true);
    const call = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe(`${MOCK_BASE}/users/register-invite`);
    expect(call[1].headers['Accept-Language']).toBe('cs');
  });

  it('maps a 400 to the backend opaque detail', async () => {
    mockFetch(400, { detail: 'This invite link is invalid or has expired.' });
    await expect(redeemInvite('tok', 'a@b.com', 'GoodPass123', true)).rejects.toThrow(
      /invalid or has expired/i,
    );
  });

  it('maps a 409 to an email-taken message', async () => {
    mockFetch(409, { detail: 'Email already registered' });
    await expect(redeemInvite('tok', 'a@b.com', 'GoodPass123', true)).rejects.toThrow(
      /already registered/i,
    );
  });

  it('maps a 422 Pydantic list to the address, in the language of the app', async () => {
    // The form lets no password through that the server would refuse, and the
    // server words a field error in English only.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    mockFetch(422, { detail: [{ msg: 'value is not a valid email address' }] });
    await expect(redeemInvite('tok', 'a@b', 'GoodPass123', true)).rejects.toThrow(
      /^Zadejte prosím platnou e-mailovou adresu\.$/,
    );
  });

  it('maps a 429 to a rate-limit message', async () => {
    mockFetch(429, {});
    await expect(redeemInvite('tok', 'a@b.com', 'GoodPass123', true)).rejects.toThrow(
      /too many attempts/i,
    );
  });
});

/** The /auth/refresh that authFetchWithFreshSession sends first. */
function mockRefresh(status = 204) {
  mockFetch(status);
}

const EMAIL_COPY = { invalidEmail: 'Not an address.', rateLimited: 'Wait.', fallback: 'Email not changed.' };

// Every signed-in /auth/* call that refreshes before it sends. Each row resolves
// to undefined on a 204, and `fallback` is the copy it throws when it has no
// server sentence to show.
const FRESH_SESSION_CALLS = [
  {
    name: 'changePassword',
    endpoint: '/auth/password',
    fallback: 'Password not changed.',
    call: () => changePassword('Secret123', 'NewPass123', { rateLimited: 'Wait.', fallback: 'Password not changed.' }),
  },
  {
    name: 'changeEmail',
    endpoint: '/auth/email',
    fallback: EMAIL_COPY.fallback,
    call: () => changeEmail('Secret123', 'new@example.com', EMAIL_COPY),
  },
  {
    name: 'deleteAccount',
    endpoint: '/auth/delete-account',
    fallback: 'Account not deleted.',
    call: () => deleteAccount('Secret123', { rateLimited: 'Wait.', fallback: 'Account not deleted.' }),
  },
  {
    name: 'resendVerificationEmail',
    endpoint: '/auth/resend-verification',
    fallback: 'Could not resend the confirmation email.',
    call: () => resendVerificationEmail(),
  },
];

describe.each(FRESH_SESSION_CALLS)('$name with a fresh session', ({ endpoint, fallback, call }) => {
  const fetchMock = () => globalThis.fetch as ReturnType<typeof vi.fn>;
  const urls = () => fetchMock().mock.calls.map(([url]) => url);
  const onLogout = vi.fn();
  beforeEach(() => {
    onLogout.mockClear();
    window.addEventListener('mealbot:logout', onLogout);
  });
  afterEach(() => window.removeEventListener('mealbot:logout', onLogout));

  it('waits for the refresh, then sends the CSRF token the refresh issued', async () => {
    // The real /auth/refresh always sets a NEW mealbot_csrf
    // (_issue_session_and_set_cookies). Sending before it settles, or reading
    // the cookie too early, carries the old token into the CSRF check.
    document.cookie = 'mealbot_csrf=before-refresh; Path=/';
    let settle: () => void = () => {};
    fetchMock().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = () => {
            document.cookie = 'mealbot_csrf=after-refresh; Path=/';
            resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
          };
        }),
    );
    mockFetch(204);

    const pending = call();
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(urls()).toEqual([`${MOCK_BASE}/auth/refresh`]);
    } finally {
      // A refresh left pending is shared by every later test (single-flight).
      settle();
    }
    await expect(pending).resolves.toBeUndefined();
    expect(urls()).toEqual([`${MOCK_BASE}/auth/refresh`, `${MOCK_BASE}${endpoint}`]);
    expect(fetchMock().mock.calls[1][1].headers['X-CSRF-Token']).toBe('after-refresh');
  });

  it('logs out on a session that ended and does not send the request', async () => {
    // A password change on another device bumps token_version, so refresh
    // answers 401. Sending anyway earns get_current_user's English "Could not
    // validate credentials", shown verbatim in a translated modal.
    mockRefresh(401);
    await expect(call()).rejects.toThrow(new Error(fallback));
    expect(urls()).toEqual([`${MOCK_BASE}/auth/refresh`]);
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a network error', () => failFetch()],
    ['a 502 mid-deploy', () => mockFetch(502)],
  ])('still sends the request when the refresh hits %s, without logging out', async (_, fail) => {
    // No verdict on the session: the request's own answer is what counts.
    fail();
    mockFetch(204);
    await expect(call()).resolves.toBeUndefined();
    expect(urls()).toEqual([`${MOCK_BASE}/auth/refresh`, `${MOCK_BASE}${endpoint}`]);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("shows the caller's copy, not the browser's English, when the request cannot be sent", async () => {
    mockRefresh();
    failFetch();
    await expect(call()).rejects.toThrow(new Error(fallback));
  });
});

describe('changeEmail', () => {
  beforeEach(() => mockRefresh());

  it('posts the address and password to /auth/email', async () => {
    // The wire contract had no coverage at all: a renamed field would have
    // 422'd in production with every test still green.
    mockFetch(204);
    await expect(changeEmail('Secret123', 'new@example.com', EMAIL_COPY)).resolves.toBeUndefined();
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).toBe(`${MOCK_BASE}/auth/refresh`);
    const [url, init] = calls[1];
    expect(String(url)).toContain('/auth/email');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      current_password: 'Secret123',
      new_email: 'new@example.com',
    });
  });

  it('maps a 401 to the backend detail', async () => {
    mockFetch(401, { detail: 'Current password is incorrect' });
    await expect(changeEmail('wrong', 'new@example.com', EMAIL_COPY)).rejects.toThrow(
      /current password is incorrect/i,
    );
  });

  it('maps a 409 to an email-taken message', async () => {
    mockFetch(409, { detail: 'Email already registered' });
    await expect(changeEmail('Secret123', 'taken@example.com', EMAIL_COPY)).rejects.toThrow(
      /already registered/i,
    );
  });

  it('maps a 422 Pydantic list to the caller copy, not the English msg or a bare status', async () => {
    // EmailStr rejection is a LIST detail, which extractErrorDetail refuses to
    // render, so without the explicit branch the user saw "(422)".
    mockFetch(422, { detail: [{ msg: 'value is not a valid email address' }] });
    await expect(changeEmail('Secret123', 'a@b', EMAIL_COPY)).rejects.toThrow(
      /^Not an address\.$/,
    );
  });

  it('maps a 429 to the caller copy', async () => {
    // slowapi's envelope has no `detail` key at all.
    mockFetch(429, { error: 'Rate limit exceeded' });
    await expect(changeEmail('Secret123', 'new@example.com', EMAIL_COPY)).rejects.toThrow(
      /^Wait\.$/,
    );
  });
});

describe('changePassword', () => {
  const PW_COPY = { rateLimited: 'Wait a minute.', fallback: 'Password not changed.' };
  const change = (current = 'Secret123') => changePassword(current, 'NewPass123', PW_COPY);
  const fetchMock = () => globalThis.fetch as ReturnType<typeof vi.fn>;
  const urls = () => fetchMock().mock.calls.map(([url]) => url);

  it('posts exactly the two fields PasswordChangeRequest takes, with the CSRF header', async () => {
    // The endpoint is not CSRF-exempt, and a renamed or extra field would 422
    // in production with every component test still green.
    document.cookie = 'mealbot_csrf=tok-pw; Path=/';
    mockRefresh();
    mockFetch(204);
    await expect(change()).resolves.toBeUndefined();
    const [url, init] = fetchMock().mock.calls[1];
    expect(url).toBe(`${MOCK_BASE}/auth/password`);
    expect(init.method).toBe('POST');
    expect(init.headers['X-CSRF-Token']).toBe('tok-pw');
    expect(JSON.parse(init.body)).toEqual({
      current_password: 'Secret123',
      new_password: 'NewPass123',
    });
  });

  it('shows a wrong current password verbatim, sends it once, and does not log the user out', async () => {
    // The session was refreshed up front, so this 401 is the wrong password.
    // No retry after it: a second request would verify the same wrong
    // password again and spend a second slot of the 5/minute limit.
    const onLogout = vi.fn();
    window.addEventListener('mealbot:logout', onLogout);
    try {
      mockRefresh();
      mockFetch(401, { detail: 'Současné heslo není správné' });
      await expect(change('Secret124')).rejects.toThrow('Současné heslo není správné');
      expect(urls()).toEqual([`${MOCK_BASE}/auth/refresh`, `${MOCK_BASE}/auth/password`]);
      expect(onLogout).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('mealbot:logout', onLogout);
    }
  });

  it('shows the same-as-current 400 verbatim', async () => {
    mockRefresh();
    mockFetch(400, { detail: 'New password must be different from the current password' });
    await expect(change()).rejects.toThrow(/must be different/);
  });

  it('maps a 429 to the caller copy', async () => {
    mockRefresh();
    mockFetch(429, { error: 'Rate limit exceeded' });
    await expect(change()).rejects.toThrow(/^Wait a minute\.$/);
  });

  it('never renders a Pydantic 422 list', async () => {
    mockRefresh();
    mockFetch(422, { detail: [{ msg: 'Value error, Password must contain at least one digit' }] });
    await expect(change()).rejects.toThrow('Password not changed. (422)');
  });

  it('shows the caller copy, not the browser\'s English, when the refresh is unreachable and the request then fails too', async () => {
    // Offline: the refresh fails first (and is swallowed), then the request.
    failFetch();
    failFetch();
    await expect(change()).rejects.toThrow(/^Password not changed\.$/);
  });
});

describe('deleteAccount', () => {
  const DEL_COPY = { rateLimited: 'Wait a minute.', fallback: 'Account not deleted.' };

  it('refreshes the session first, then posts the current password', async () => {
    // Same dead end as changePassword: an access cookie that expired on the
    // confirmation screen answered "Not authenticated" to every retry.
    mockRefresh();
    mockFetch(204);
    await expect(deleteAccount('Secret123', DEL_COPY)).resolves.toBeUndefined();
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.map(([url]) => url)).toEqual([
      `${MOCK_BASE}/auth/refresh`,
      `${MOCK_BASE}/auth/delete-account`,
    ]);
    expect(JSON.parse(calls[1][1].body)).toEqual({ current_password: 'Secret123' });
  });

  it('shows a wrong current password verbatim without a second attempt', async () => {
    mockRefresh();
    mockFetch(401, { detail: 'Current password is incorrect' });
    await expect(deleteAccount('Secret124', DEL_COPY)).rejects.toThrow(
      'Current password is incorrect',
    );
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
});

const COPY = { rateLimited: 'Slow down, please.', fallback: 'Scan went wrong.' };
const MERGE_COPY = { ...COPY, connectionLost: 'Lost the line; check before retrying.' };

/** fetch itself rejects: no Response at all (offline, DNS, aborted). */
function failFetch() {
  (globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new TypeError('Failed to fetch'));
}

describe('scanReceipt 429 split', () => {
  const scan = () => scanReceipt(new File(['x'], 'r.jpg', { type: 'image/jpeg' }), 'receipt', COPY);

  it('keeps the usage-cap sentence the server wrote', async () => {
    mockFetch(429, {
      detail: {
        code: 'usage_cap_reached',
        user_detail: 'You have used your allowance for this month.',
        cap_eur: 2,
      },
    });
    await expect(scan()).rejects.toThrow('You have used your allowance for this month.');
  });

  it.each([
    ['no detail (slowapi envelope)', { error: 'Rate limit exceeded' }],
    ['a raw English detail', { detail: '5 per 1 minute' }],
    ['an object detail of another code', { detail: { code: 'other', user_detail: 'nope' } }],
  ])('any other 429 shows the rate-limit copy: %s', async (_shape, body) => {
    mockFetch(429, body);
    await expect(scan()).rejects.toThrow(/^Slow down, please\.$/);
  });

  it('a 429 without a JSON body shows the rate-limit copy', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: () => Promise.reject(new SyntaxError('not json')),
      text: () => Promise.resolve('Too Many Requests'),
    });
    await expect(scan()).rejects.toThrow(/^Slow down, please\.$/);
  });

  it('other failures use the server detail, else the fallback copy', async () => {
    mockFetch(403, { detail: 'Please confirm your email address first.' });
    await expect(scan()).rejects.toThrow('Please confirm your email address first.');
    mockFetch(500, {});
    await expect(scan()).rejects.toThrow('Scan went wrong. (500)');
  });

  it('a network failure shows the fallback copy, not the browser\'s English', async () => {
    failFetch();
    await expect(scan()).rejects.toThrow(/^Scan went wrong\.$/);
  });
});

describe('mergeFridgeItems', () => {
  const lastUrl = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as string;

  it('sends one generation_id per scan, and none for an empty list', async () => {
    mockFetch(200, []);
    await mergeFridgeItems([], [7, 8], MERGE_COPY);
    expect(lastUrl()).toBe(`${MOCK_BASE}/fridge/merge?generation_id=7&generation_id=8`);

    mockFetch(200, []);
    await mergeFridgeItems([], [], MERGE_COPY);
    expect(lastUrl()).toBe(`${MOCK_BASE}/fridge/merge`);
  });

  it('sends 20 ids, but none at all past the server limit (never a prefix)', async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    mockFetch(200, []);
    await mergeFridgeItems([], ids(20), MERGE_COPY);
    expect(new URL(lastUrl(), 'http://x').searchParams.getAll('generation_id')).toHaveLength(20);

    mockFetch(200, []);
    await mergeFridgeItems([], ids(21), MERGE_COPY);
    expect(lastUrl()).toBe(`${MOCK_BASE}/fridge/merge`);
  });

  it('a network failure says the outcome is unknown, so nobody blindly retries', async () => {
    failFetch();
    await expect(mergeFridgeItems([], [7], MERGE_COPY)).rejects.toThrow(
      /^Lost the line; check before retrying\.$/,
    );
  });

  it('shows the server detail, else the fallback copy, never a raw status dump', async () => {
    mockFetch(422, { detail: 'Too many items (501); maximum is 500.' });
    await expect(mergeFridgeItems([], [], MERGE_COPY)).rejects.toThrow('Too many items (501); maximum is 500.');
    mockFetch(500, { oops: true });
    await expect(mergeFridgeItems([], [], MERGE_COPY)).rejects.toThrow('Scan went wrong. (500)');
    mockFetch(429, { error: 'Rate limit exceeded' });
    await expect(mergeFridgeItems([], [], MERGE_COPY)).rejects.toThrow(/^Slow down, please\.$/);
  });
});

describe('updateMeal', () => {
  const save = () => updateMeal(1, 0, 0, { name: 'Stew', ingredients: [], steps: [] });

  it('tells a meal that changed meanwhile (409) from any other refusal', async () => {
    mockFetch(409, { detail: 'This meal changed.' });
    await expect(save()).rejects.toThrow(new ConflictError('This meal changed.'));
    mockFetch(409, { detail: 'This meal changed.' });
    await expect(save()).rejects.toBeInstanceOf(ConflictError);
    mockFetch(422, { detail: 'steps[0] exceeds 1000 characters' });
    await expect(save()).rejects.not.toBeInstanceOf(ConflictError);
  });
});

describe('the restock prompt calls', () => {
  const lastCall = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.at(-1);

  it('GETs the status and POSTs an answer with no body', async () => {
    mockFetch(200, { due: true, days_since_write: 23 });
    await expect(fetchRestockStatus()).resolves.toEqual({ due: true, days_since_write: 23 });
    expect(lastCall()?.[0]).toBe(`${MOCK_BASE}/fridge/restock`);
    expect(lastCall()?.[1].method).toBe('GET');

    mockFetch(200, { due: false, days_since_write: null });
    await expect(answerRestockPrompt()).resolves.toEqual({ due: false, days_since_write: null });
    expect(lastCall()?.[0]).toBe(`${MOCK_BASE}/fridge/restock/answer`);
    expect(lastCall()?.[1].method).toBe('POST');
    expect(lastCall()?.[1].body).toBeUndefined();
  });

  it('throws on a refusal, so the query errors and the mutation fails', async () => {
    mockFetch(500);
    await expect(fetchRestockStatus()).rejects.toThrow('Restock status failed: 500');
    mockFetch(429);
    await expect(answerRestockPrompt()).rejects.toThrow('Restock answer failed: 429');
  });
});

describe('the sentences this module words itself follow the app language', () => {
  // What a newcomer meets: the paywall, a dropped connection, a reset that is
  // refused. The server's own sentences arrive translated; these did not.
  const RECIPE = {
    meal_type: 'main_course', diet_type: null, people_count: 2, taste_preferences: [],
    avoid_ingredients: [], ingredients_to_use: [], stock_only: false, note: null,
  } as const;
  const recipe = () => generateRecipe({ ...RECIPE, taste_preferences: [], avoid_ingredients: [], ingredients_to_use: [] });
  const htmlBody = (status: number) =>
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false, status, json: () => Promise.reject(new SyntaxError('<html>')),
    });

  beforeEach(() => useLocaleStore.setState({ locale: 'cs', explicit: true }));

  it('the paywall refusal', async () => {
    mockFetch(402, {});
    await expect(recipe()).rejects.toThrow('K této funkci potřebujete předplatné.');
    expect(new PaywallError().message).toBe('K této funkci potřebujete předplatné.');
  });

  it('a gateway error with no body to read', async () => {
    htmlBody(504);
    await expect(recipe()).rejects.toThrow('Recept se nepodařilo vytvořit. (504)');
  });

  it('a dropped connection, still a TypeError for the screens that tell it apart', async () => {
    failFetch();
    const err = await recipe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect((err as Error).message).toBe(
      'Nepodařilo se spojit s Mealbotem. Zkontrolujte připojení a zkuste to znovu.',
    );
  });

  it('an abort stays an abort', async () => {
    const abort = new DOMException('gone', 'AbortError');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(abort);
    await expect(authFetch('/fridge')).rejects.toBe(abort);
  });

  it('a forgotten password: too many tries, a bad address, a server error', async () => {
    mockFetch(429, {});
    await expect(requestPasswordReset('a@b.cz')).rejects.toThrow('Příliš mnoho pokusů');
    mockFetch(422, { detail: [] });
    await expect(requestPasswordReset('a@')).rejects.toThrow('Zadejte prosím platnou e-mailovou adresu.');
    mockFetch(500, {});
    await expect(requestPasswordReset('a@b.cz')).rejects.toThrow('E-mail se nepodařilo odeslat. (500)');
  });

  it('a new password that is refused, with the server sentence kept', async () => {
    mockFetch(429, {});
    await expect(resetPassword('t', 'x')).rejects.toThrow('Příliš mnoho pokusů');
    mockFetch(422, { detail: [{ msg: 'Value error, English' }] });
    await expect(resetPassword('t', 'x')).rejects.toThrow('Heslo se nepodařilo změnit. (422)');
    mockFetch(400, { detail: 'Odkaz vypršel.' });
    // Its own class: the dialog offers a new link for this one only.
    const dead = await resetPassword('t', 'x').catch((e: unknown) => e);
    expect(dead).toBeInstanceOf(ResetLinkDeadError);
    expect((dead as Error).message).toBe('Odkaz vypršel.');
    mockFetch(429, {});
    await expect(resetPassword('t', 'x')).rejects.not.toBeInstanceOf(ResetLinkDeadError);
  });
});
