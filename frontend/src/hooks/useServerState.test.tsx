import { describe, it, expect, onTestFinished, vi, afterEach, beforeEach } from 'vitest';
import { stubLocationReload } from '../test/location';
import type { MealPlanResponse } from '../types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useFridge, useUserProfile, useUpdateFridge, useGeneratePlan, useDishAgain, useDishesAgain, useConfirmPlan, useDeletePlan, useRepeatPlan, useUnconfirmPlan, usePlanCalendar, useReschedulePlan, useSaveDietaryProfile, useDeleteDietaryProfile, useHousehold, useRestockStatus, useAnswerRestock, useUpdateStaples, useMergeFridge, useCookRecipe, useCookMeal, useUncookMeal, useReopenPlan, useFinishPlan, useUpdateMeal, useReadShoppingAtStart } from './useServerState';
import type { ReactNode } from 'react';
import { keepList, readKeptList } from '../utils/keptShopping';

// Mock the api module
vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  saveDietaryProfile: vi.fn(),
  deleteDietaryProfile: vi.fn(),
  fetchHousehold: vi.fn(),
  fetchRestockStatus: vi.fn(),
  answerRestockPrompt: vi.fn(),
  mergeFridgeItems: vi.fn(),
  cookRecipe: vi.fn(),
  updateMeal: vi.fn(),
}));

import { authFetch, fetchUserProfile, saveDietaryProfile, deleteDietaryProfile, fetchHousehold, fetchRestockStatus, answerRestockPrompt } from '../api';

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchUserProfile = fetchUserProfile as ReturnType<typeof vi.fn>;

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return {
    queryClient,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  };
}

beforeEach(() => {
  stubLocationReload();
});

describe('useFridge', () => {
  it('fetches fridge items when userId provided', async () => {
    const items = [{ name: 'Eggs', quantity_grams: 500, need_to_use: false }];
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve(items),
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useFridge(1), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(items);
  });

  it('is disabled when userId is null', () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useFridge(null), { wrapper });

    expect(result.current.fetchStatus).toBe('idle');
  });

  it('returns empty array on 404', async () => {
    mockedAuthFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: () => Promise.resolve(null),
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useFridge(1), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
  });
});

describe('useUserProfile', () => {
  it('fetches profile when userId provided', async () => {
    const profile = { id: 1, email: 'a@b.com', country: 'US' };
    mockedFetchUserProfile.mockResolvedValueOnce(profile);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useUserProfile(1), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(profile);
  });

  it('is disabled when userId is null', () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useUserProfile(null), { wrapper });

    expect(result.current.fetchStatus).toBe('idle');
  });
});

describe('useUpdateFridge', () => {
  it('sends PUT with items', async () => {
    const items = [{ name: 'Milk', quantity_grams: 1000, need_to_use: true }];
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve(items),
    });

    const { wrapper, queryClient } = createWrapper();
    const setQueryDataSpy = vi.spyOn(queryClient, 'setQueryData');
    const { result } = renderHook(() => useUpdateFridge(), { wrapper });

    result.current.mutate({ userId: 1, items, token: null });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge', {
      method: 'PUT',
      body: JSON.stringify(items),
    });
    // No X-Fridge-Version on the reply: the token is cached as unknown.
    expect(setQueryDataSpy).toHaveBeenCalledWith(['fridge', 1], { items, token: null });
  });

  it('puts one generation_id per scan on the path, and nothing when there are none', async () => {
    const items = [{ name: 'Milk', quantity_grams: 1000, need_to_use: true }];
    const ok = { ok: true, status: 200, json: () => Promise.resolve(items) };
    mockedAuthFetch.mockClear();
    mockedAuthFetch.mockResolvedValue(ok);

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useUpdateFridge(), { wrapper });
    await act(() => result.current.mutateAsync({ userId: 1, items, token: '1:3', generationIds: [4, 9] }));
    await act(() => result.current.mutateAsync({ userId: 1, items, token: '1:4', generationIds: [] }));

    expect(mockedAuthFetch.mock.calls.map((c) => String(c[0])).filter((url) => url.startsWith('/fridge'))).toEqual([
      '/fridge?generation_id=4&generation_id=9',
      '/fridge',
    ]);
  });
});

describe('useGeneratePlan', () => {
  it('sends POST with days param', async () => {
    const plan = { plan_id: 1, days: [], shopping_list: [] };
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve(plan),
    });

    const request = {
      ingredients: [],
      taste_preferences: [],
      avoid_ingredients: [],
      ingredients_to_use: [],
      diet_type: null,
      meals_per_day: 3,
      people_count: 2,
      past_meals: [],
    };

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useGeneratePlan(), { wrapper });

    result.current.mutate({ userId: 1, days: 3, request });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(plan);

    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan?days=3', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  });

  it('appends start_date to the query string when provided', async () => {
    const plan = { plan_id: 2, start_date: '2026-08-01', days: [], shopping_list: [] };
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve(plan),
    });
    const request = {
      ingredients: [],
      taste_preferences: [],
      avoid_ingredients: [],
      ingredients_to_use: [],
      diet_type: null,
      meals_per_day: 1,
      people_count: 2,
      past_meals: [],
    };

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useGeneratePlan(), { wrapper });
    result.current.mutate({ userId: 1, days: 2, startDate: '2026-08-01', request });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan?days=2&start_date=2026-08-01', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  });

  it('surfaces the backend fail-closed allergen detail on a 422 (not the raw JSON body)', async () => {
    // The plan-creation path is the flagship allergen surface: when the screen
    // exhausts, the banner must show the friendly 422 `detail`, not `${status} -
    // ${rawBody}`. Guards against a revert to the raw-body dump.
    mockedAuthFetch.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: () => Promise.resolve({
        detail:
          "We couldn't generate a meal that avoids Milk (incl. lactose). Very " +
          "restrictive combinations can be hard to satisfy. Try removing an " +
          "allergen or diet and generating again.",
      }),
    });
    const request = {
      ingredients: [], taste_preferences: [], avoid_ingredients: [],
      ingredients_to_use: [], diet_type: null, meals_per_day: 1,
      people_count: 2, past_meals: [],
    };
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useGeneratePlan(), { wrapper });
    result.current.mutate({ userId: 1, days: 1, request });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toMatch(/try removing an allergen/i);
    // Not the raw-body format.
    expect(result.current.error?.message).not.toMatch(/^Plan generation failed: 422/);
  });

  describe('when the answer never comes', () => {
    const request = {
      ingredients: [], taste_preferences: [], avoid_ingredients: [], ingredients_to_use: [],
      diet_type: null, meals_per_day: 1, people_count: 2, past_meals: [],
    };
    const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as unknown as Response;
    const plan = { plan_id: 8, days: [], shopping_list: [] };
    const old = { id: 7, status: 'draft' };
    const made = { id: 8, status: 'draft' };

    /** POST fails after `after` ms; each read of the list takes the next of
     *  `lists` (null: still offline, 401: logged out), the last one for good. */
    const run = async (after: number, lists: unknown[]) => {
      mockedAuthFetch.mockImplementation((url: string) => {
        if (url.startsWith('/plan?')) {
          return new Promise((_, reject) => setTimeout(() => reject(new TypeError('offline')), after));
        }
        if (url === '/plan/8') return Promise.resolve(ok(plan));
        const next = lists.length > 1 ? lists.shift() : lists[0];
        if (next === null) return Promise.reject(new TypeError('offline'));
        return Promise.resolve(next === 401 ? ({ ok: false, status: 401 } as Response) : ok(next));
      });
      const { wrapper, queryClient } = createWrapper();
      queryClient.setQueryData(['planList', 1], [old]);
      const { result } = renderHook(() => useGeneratePlan(), { wrapper });
      act(() => result.current.mutate({ userId: 1, days: 1, request }));
      await act(() => vi.advanceTimersByTimeAsync(after + 10));
      return { result, queryClient };
    };
    const reads = () => mockedAuthFetch.mock.calls.filter(([url]) => url === '/plan').length;

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('takes the plan the server made meanwhile, once online again, and asks for no second one', async () => {
      const { result, queryClient } = await run(5_000, [null, [old], [made, old]]);
      expect(result.current.isPending).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(4_100));
      expect(result.current.data).toEqual(plan);
      expect(mockedAuthFetch.mock.calls.filter(([url]) => url.startsWith('/plan?'))).toHaveLength(1);
      // Like an answered Generate: the lists show the new draft.
      expect(queryClient.getQueryState(['planList', 1])?.isInvalidated).toBe(true);
    });

    it('keeps looking until a minute after sending when the connection dropped early', async () => {
      const { result } = await run(5_000, [[old]]);
      await act(() => vi.advanceTimersByTimeAsync(52_000));
      expect(result.current.isPending).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(result.current.error?.message).toBe('offline');
      expect(reads()).toBe(28);
    });

    it('stops looking at once when the session has ended', async () => {
      const { result } = await run(5_000, [401, [made, old]]);
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(result.current.error?.message).toBe('offline');
      expect(reads()).toBe(1);
    });

    it('gives up with the connection error when no new draft turns up', async () => {
      const { result } = await run(90_000, [[old]]);
      expect(result.current.isPending).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(12_100));
      expect(result.current.error?.message).toBe('offline');
    });

    it('says so at once when the request never left', async () => {
      const { result } = await run(100, [[made, old]]);
      expect(result.current.error?.message).toBe('offline');
      expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces the usage-cap 429 user_detail instead of "Please try again"', async () => {
    // This hook had its OWN copy of extractErrorDetail, which understood only a
    // string `detail`. So a capped user was told to retry — the one piece of
    // advice that cannot work here, for up to a month. The copy is gone; this
    // pins that the shared helper is what this path uses.
    mockedAuthFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: () => Promise.resolve({
        detail: {
          user_detail:
            'You have used your €2.00 of AI generation for this month. Your ' +
            'allowance resets on 1 September 2026. New plans, recipes and ' +
            'receipt scanning are paused until then; everything you have ' +
            'already saved is unaffected.',
          code: 'usage_cap_reached',
          tier: 'paid',
          cap_eur: 2.0,
          reset_at: '2026-09-01T00:00:00',
        },
      }),
    });
    const request = {
      ingredients: [], taste_preferences: [], avoid_ingredients: [],
      ingredients_to_use: [], diet_type: null, meals_per_day: 1,
      people_count: 2, past_meals: [],
    };
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useGeneratePlan(), { wrapper });
    result.current.mutate({ userId: 1, days: 1, request });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toMatch(/allowance resets on 1 September 2026/);
    expect(result.current.error?.message).not.toMatch(/Please try again/);
    expect(result.current.error?.message).not.toMatch(/usage_cap_reached|cap_eur/);
  });
});

describe('useConfirmPlan', () => {
  it('invalidates mealEntries cache so a re-confirm refetches new entries', async () => {
    // Repro for the un-confirm → regenerate → re-confirm regression: a
    // prior un-confirm cycle leaves an empty array cached under
    // ['mealEntries', planId]. If confirm doesn't invalidate that key,
    // per-meal cook buttons and rating UI never appear after re-confirm.
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });

    const { wrapper, queryClient } = createWrapper();
    queryClient.setQueryData(['mealEntries', 7], []);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useConfirmPlan(), { wrapper });
    result.current.mutate({ planId: 7 });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['mealEntries', 7] });
  });

  it('sends the chosen start_date in the confirm body', async () => {
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useConfirmPlan(), { wrapper });
    result.current.mutate({ planId: 9, startDate: '2026-08-01' });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/9/confirm', {
      method: 'POST',
      body: JSON.stringify({ start_date: '2026-08-01' }),
    });
  });

  it('confirms with a null start_date body when the user picked no date', async () => {
    // authFetch always sends Content-Type: application/json, so we always send a
    // real body; null means "keep whatever date was set at generation".
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useConfirmPlan(), { wrapper });
    result.current.mutate({ planId: 3 });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/3/confirm', {
      method: 'POST',
      body: JSON.stringify({ start_date: null }),
    });
  });

  it('coerces a cleared date ("") to null (empty string would 422 as an invalid date)', async () => {
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve([]),
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useConfirmPlan(), { wrapper });
    result.current.mutate({ planId: 4, startDate: '' });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/4/confirm', {
      method: 'POST',
      body: JSON.stringify({ start_date: null }),
    });
  });
});

// Drafts are in the plan list and on the calendar (B1), so every way a draft
// appears, changes into a plan or goes refreshes both.
describe('plan writes refresh both the plan list and the calendar', () => {
  const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
  const request = {
    ingredients: [],
    taste_preferences: [],
    avoid_ingredients: [],
    ingredients_to_use: [],
    diet_type: null,
    meals_per_day: 1,
    people_count: 2,
    past_meals: [],
  };
  const cases: [string, () => { mutate: (v: never) => void; isSuccess: boolean }, unknown, unknown][] = [
    ['generate (a new draft, the old ones swept)', useGeneratePlan, { userId: 1, days: 1, request }, { plan_id: 1, days: [], shopping_list: [] }],
    ['repeat (a copy, as a draft)', useRepeatPlan, { planId: 3, startDate: null }, { plan_id: 9, days: [], shopping_list: [] }],
    ['unconfirm (back to a draft)', useUnconfirmPlan, 3, []],
    ['delete (a draft or a plan)', useDeletePlan, 3, null],
  ];

  it.each(cases)('%s', async (_name, hook, variables, body) => {
    mockedAuthFetch.mockResolvedValueOnce(ok(body));
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => hook(), { wrapper });
    act(() => result.current.mutate(variables as never));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['planList'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['planCalendar'] });
  });
});

describe('useRepeatPlan', () => {
  it('reads the household again when refused: somebody it names may be gone', async () => {
    mockedAuthFetch.mockResolvedValueOnce({ ok: false, status: 422, json: () => Promise.resolve({ detail: 'Somebody is gone.' }) });
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useRepeatPlan(), { wrapper });
    act(() => result.current.mutate({ planId: 3, startDate: null, who: { eaters: [1], people: [5] } }));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['household'] });
  });
});

describe('useDeletePlan', () => {
  it('refetches the fridge, since deleting an unfinished plan returns food to it', async () => {
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 204 });
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useDeletePlan(), { wrapper });
    result.current.mutate(5);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/5', { method: 'DELETE' });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['fridge'] });
  });
});

describe('useUpdateMeal', () => {
  it('refetches the fridge, since editing a confirmed meal moves its food in or out', async () => {
    // updateMeal itself is mocked above, so no authFetch answer is queued.
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useUpdateMeal(), { wrapper });
    result.current.mutate({ planId: 3, dayIndex: 0, mealIndex: 0, body: {} as never });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['fridge'] });
  });
});

describe('useCookMeal', () => {
  it('refetches the fridge, since cooking uses up what the meal lacked at confirm', async () => {
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve({}) });
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useCookMeal(), { wrapper });
    result.current.mutate({ planId: 3, mealEntryId: 4 });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/3/meals/4/cook', { method: 'POST' });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['fridge'] });
  });
});

describe('useUncookMeal', () => {
  it('refetches the fridge, since an uncooked meal gives back what it holds beyond its recipe', async () => {
    // uncook goes through authFetch itself, which consumes this answer.
    mockedAuthFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve({}) });
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useUncookMeal(), { wrapper });
    result.current.mutate({ planId: 3, mealEntryId: 4 });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/3/meals/4/uncook', { method: 'POST' });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['fridge'] });
  });
});

describe('useHousehold', () => {
  it('refreshes like the other shared queries: a partner changes their profile from their own phone', async () => {
    vi.mocked(fetchHousehold).mockResolvedValueOnce({ members: [], invites: [], max_members: 6, max_live_invites: 3 });
    const { wrapper, queryClient } = createWrapper();

    const { result } = renderHook(() => useHousehold(1, true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const options = queryClient.getQueryCache().find({ queryKey: ['household', 1] })?.options;
    expect(options).toMatchObject({ refetchOnWindowFocus: true, staleTime: 30_000 });
  });
});

describe('the restock prompt status', () => {
  it('is shared state: refetched on focus, keyed per user', async () => {
    vi.mocked(fetchRestockStatus).mockResolvedValueOnce({ due: true, days_since_write: 20 });
    const { wrapper, queryClient } = createWrapper();

    const { result } = renderHook(() => useRestockStatus(1, true), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual({ due: true, days_since_write: 20 }));
    const options = queryClient.getQueryCache().find({ queryKey: ['restock', 1] })?.options;
    expect(options).toMatchObject({ refetchOnWindowFocus: true, staleTime: 30_000 });
  });

  it('does not fetch when not enabled or logged out', () => {
    vi.mocked(fetchRestockStatus).mockClear();
    const { wrapper } = createWrapper();
    expect(renderHook(() => useRestockStatus(1, false), { wrapper }).result.current.fetchStatus).toBe('idle');
    expect(renderHook(() => useRestockStatus(null, true), { wrapper }).result.current.fetchStatus).toBe('idle');
    expect(fetchRestockStatus).not.toHaveBeenCalled();
  });

  it('an answer clears due in the cache', async () => {
    vi.mocked(answerRestockPrompt).mockResolvedValueOnce({ due: false, days_since_write: null });
    const { wrapper, queryClient } = createWrapper();
    queryClient.setQueryData(['restock', 1], { due: true, days_since_write: 20 });

    const { result } = renderHook(() => useAnswerRestock(), { wrapper });
    result.current.mutate();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(['restock', 1])).toEqual({ due: false, days_since_write: 20 });
  });

  it('a failed answer leaves the cache alone and leaves a warning in the log', async () => {
    const failure = new Error('Restock answer failed: 500');
    vi.mocked(answerRestockPrompt).mockRejectedValueOnce(failure);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { wrapper, queryClient } = createWrapper();
    queryClient.setQueryData(['restock', 1], { due: true, days_since_write: 20 });

    try {
      const { result } = renderHook(() => useAnswerRestock(), { wrapper });
      result.current.mutate();

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(queryClient.getQueryData(['restock', 1])).toEqual({ due: true, days_since_write: 20 });
      expect(warn).toHaveBeenCalledWith('Restock answer failed:', failure);
    } finally {
      // Restored even when an assertion fails, so the stub never leaks into later tests.
      warn.mockRestore();
    }
  });
});

describe('the saved dietary profile', () => {
  const copy = { fallback: 'x', rateLimited: 'y' };
  const saved = { diet_types: [], allergens: ['milk'], avoid_ingredients: [], updated_at: '2026-11-08T08:00:00Z' };

  it('refreshes the household after a save, whose members carry their profiles', async () => {
    vi.mocked(saveDietaryProfile).mockResolvedValueOnce(saved);
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useSaveDietaryProfile(), { wrapper });
    result.current.mutate({ body: { diet_types: [], allergens: ['milk'], avoid_ingredients: [], traces: [] }, copy });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['household'] });
    // And the cookbook, which warns about the allergies saved in it.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['cookbook'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['mealEntries'] });
    // The line about traces stands at the plan and in the list.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['openPlan'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sharedShopping'] });
  });

  it('refreshes the household after a removal', async () => {
    vi.mocked(deleteDietaryProfile).mockResolvedValueOnce(undefined);
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => useDeleteDietaryProfile(), { wrapper });
    result.current.mutate(copy);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['household'] });
    // And the cookbook, which warns about the allergies saved in it.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['cookbook'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['mealEntries'] });
    // The line about traces stands at the plan and in the list.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['openPlan'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sharedShopping'] });
  });
});

describe('useDishAgain', () => {
  const answer = (status: number, body: unknown) =>
    ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as unknown as Response;
  /** A plan with one dish a day. */
  const holds = (plan_id: number, ...dishes: string[]) =>
    ({ plan_id, days: dishes.map((name) => ({ meals: [{ name }] })), shopping_list: [] }) as unknown as MealPlanResponse;
  const tap = (day: number, dish: string, more = {}) => ({ planId: 5, day, meal: 0, dish, ...more });

  it('makes one dish after the other, and tells of each', async () => {
    const answers: ((res: Response) => void)[] = [];
    mockedAuthFetch.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => ({ again: useDishAgain(), last: useDishesAgain(holds(5, 'Soup', 'Stew')), other: useDishesAgain(holds(6)) }), { wrapper });
    const states = () => Object.fromEntries([...result.current.last].map(([at, { status }]) => [at, status]));

    result.current.again.mutate(tap(0, 'Soup', { wish: 'with eggs', startDate: '2027-03-06' }));
    result.current.again.mutate(tap(1, 'Stew'));
    await waitFor(() => expect(states()).toEqual({ '0-0': 'pending', '1-0': 'pending' }));
    expect(mockedAuthFetch.mock.calls).toEqual([['/plan/5/days/0/meals/0/again', {
      method: 'POST', body: JSON.stringify({ dish: 'Soup', wish: 'with eggs', start_date: '2027-03-06' }),
    }]]);

    // The first one fails: the second is asked for all the same, and each keeps its own end.
    act(() => answers[0](answer(422, { detail: "We couldn't make a meal without fish." })));
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledTimes(2));
    expect(mockedAuthFetch.mock.calls[1]).toEqual(['/plan/5/days/1/meals/0/again', { method: 'POST', body: JSON.stringify({ dish: 'Stew' }) }]);
    act(() => answers[1](answer(200, { plan_id: 5, days: [], shopping_list: [] })));
    await waitFor(() => expect(states()).toEqual({ '0-0': 'error', '1-0': 'success' }));
    expect(result.current.last.get('0-0')?.error?.message).toBe("We couldn't make a meal without fish.");
    expect(result.current.other.size).toBe(0);

    // The next tap on a dish is what counts for it, and is the last of them.
    result.current.again.mutate(tap(0, 'Soup'));
    await waitFor(() => expect([...result.current.last.keys()]).toEqual(['1-0', '0-0']));
    expect(states()['0-0']).toBe('pending');
  });

  it.each([
    // The dish was made and only the answer got lost; or somebody wrote their own there.
    ['a failure of a dish that is gone', () => { throw new Error('offline'); }, 'Curry', undefined],
    ['a failure of the dish that stands there', () => { throw new Error('offline'); }, 'Soup', 'error'],
    ['a refusal, because the dish was changed', () => answer(409, { detail: 'changed' }), 'Curry', 'error'],
    ['the dish that came', () => answer(200, holds(5, 'Risotto')), 'Risotto', 'success'],
    ['a dish that came and was renamed', () => answer(200, holds(5, 'Risotto')), 'Mine', undefined],
    ['no subscription, which a dialog says', () => answer(402, {}), 'Soup', undefined],
  ])('tells of %s only while it is so', async (_, reply, stands, status) => {
    mockedAuthFetch.mockImplementation(async () => reply());
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => ({ again: useDishAgain(), last: useDishesAgain(holds(5, stands)) }), { wrapper });
    result.current.again.mutate(tap(0, 'Soup'));
    await waitFor(() => expect(result.current.again.isPending || result.current.again.isIdle).toBe(false));
    expect(result.current.last.get('0-0')?.status).toBe(status);
  });
});

describe('usePlanCalendar', () => {
  it('fetches the calendar for the given window', async () => {
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ plans: [] }),
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => usePlanCalendar(1, '2026-08-01', '2026-08-31'),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/plan/calendar?from=2026-08-01&to=2026-08-31',
    );
  });

  it('is disabled (no fetch) without a userId', () => {
    mockedAuthFetch.mockClear();
    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => usePlanCalendar(null, '2026-08-01', '2026-08-31'),
      { wrapper },
    );
    expect(result.current.fetchStatus).toBe('idle');
    expect(mockedAuthFetch).not.toHaveBeenCalled();
  });
});

describe('useReschedulePlan', () => {
  it('PATCHes the plan with the new start_date', async () => {
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ plan_id: 9, start_date: '2026-08-20' }),
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useReschedulePlan(), { wrapper });
    result.current.mutate({ planId: 9, startDate: '2026-08-20' });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/9', {
      method: 'PATCH',
      body: JSON.stringify({ start_date: '2026-08-20' }),
    });
  });

  it('sends null to unschedule', async () => {
    mockedAuthFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ plan_id: 9, start_date: null }),
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useReschedulePlan(), { wrapper });
    result.current.mutate({ planId: 9, startDate: null });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/9', {
      method: 'PATCH',
      body: JSON.stringify({ start_date: null }),
    });
  });
});

describe('the shared shopping list follows the meals, the fridge and the staples', () => {
  // The list is worked out by the server on each read (Q86), so every write
  // that changes what the meals still need, or what the fridge and the staples
  // cover, must make it read again.
  const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
  const shelf = { userId: 1, items: [], token: null };
  const cases: [string, () => { mutate: (v: never) => void; isSuccess: boolean }, unknown, unknown][] = [
    ['a fridge save', useUpdateFridge, shelf, []],
    ['a staples save', useUpdateStaples, shelf, []],
    ['a scan merged into the fridge', useMergeFridge, { items: [], generationIds: [], copy: {} }, null],
    ['a Cook Now recipe cooked', useCookRecipe, {}, null],
    ['a plan moved to other dates', useReschedulePlan, { planId: 3, startDate: null }, {}],
    ['a plan deleted', useDeletePlan, 3, null],
    ['a plan confirmed', useConfirmPlan, { planId: 3 }, []],
    ['a meal cooked', useCookMeal, { planId: 3, mealEntryId: 4 }, {}],
    ['a meal uncooked', useUncookMeal, { planId: 3, mealEntryId: 4 }, {}],
    ['a plan unconfirmed', useUnconfirmPlan, 3, []],
    ['a plan reopened', useReopenPlan, 3, []],
    ['a plan finished', useFinishPlan, 3, {}],
    ['a confirmed meal edited', useUpdateMeal, { planId: 3, dayIndex: 0, mealIndex: 0, body: {} }, null],
  ];

  it.each(cases)('%s', async (name, hook, variables, body) => {
    // On a phone no list is on screen here, and the one kept for a shop without
    // a signal is from before the change.
    const list = { items: [{ name: 'rice', quantity_grams: 100 }], ticked: [] };
    window.localStorage.setItem('mealbot_user_id', '1');
    keepList({ items: [{ name: 'old', quantity_grams: 1 }], ticked: [] });
    mockedAuthFetch.mockImplementation((url: string) => Promise.resolve(ok(url.startsWith('/shopping?') ? list : body)));
    const { wrapper, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(() => hook(), { wrapper });
    act(() => result.current.mutate(variables as never));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sharedShopping'] });
    // The fridge says how much of each food the plans will use.
    if (/^a (confirmed )?(plan|meal) /.test(name)) expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['fridge'] });
    await waitFor(() => expect(readKeptList()).toEqual(list));
  });

  it('is read and kept as the app opens, before anybody looks at it, and only for a signed-in user', async () => {
    const list = { items: [{ name: 'rice', quantity_grams: 100 }], ticked: [] };
    mockedAuthFetch.mockReset().mockResolvedValue(ok(list));
    const { wrapper } = createWrapper();
    const { rerender } = renderHook(({ userId }) => useReadShoppingAtStart(userId), {
      wrapper, initialProps: { userId: null as number | null },
    });
    expect(mockedAuthFetch).not.toHaveBeenCalled();

    window.localStorage.setItem('mealbot_user_id', '1');
    // From yesterday evening: older than what the server has.
    keepList({ items: [{ name: 'old', quantity_grams: 1 }], ticked: [] });
    rerender({ userId: 1 });
    await waitFor(() => expect(readKeptList()).toEqual(list));
    expect(mockedAuthFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps no answer to a read that left before the change', async () => {
    const before = { items: [{ name: 'old', quantity_grams: 1 }], ticked: [], traces: ['peanuts'] };
    const after = { items: [{ name: 'rice', quantity_grams: 100 }], ticked: [], traces: [] };
    window.localStorage.setItem('mealbot_user_id', '1');
    let answer = () => {};
    let reads = 0;
    mockedAuthFetch.mockReset().mockImplementation((url: string) => {
      if (!url.startsWith('/shopping?')) return Promise.resolve(ok([]));
      reads += 1;
      return reads > 1 ? Promise.resolve(ok(after)) : new Promise((resolve) => { answer = () => resolve(ok(before)); });
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => { useReadShoppingAtStart(1); return useUpdateStaples(); }, { wrapper });
    await waitFor(() => expect(reads).toBe(1));
    act(() => result.current.mutate({ userId: 1, items: [], token: null } as never));
    await waitFor(() => expect(readKeptList()).toEqual(after));
    await act(async () => { answer(); await Promise.resolve(); });
    expect(readKeptList()).toEqual(after);
  });

  it('is read in a browser without AbortSignal.timeout, as Safari before 16 is', async () => {
    const list = { items: [{ name: 'rice', quantity_grams: 100 }], ticked: [] };
    window.localStorage.setItem('mealbot_user_id', '1');
    mockedAuthFetch.mockReset().mockResolvedValue(ok(list));
    vi.stubGlobal('AbortSignal', {});
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { wrapper } = createWrapper();
    renderHook(() => useReadShoppingAtStart(1), { wrapper });
    await waitFor(() => expect(readKeptList()).toEqual(list));
  });

  it('leaves no list from before the change when the new one cannot be read', async () => {
    window.localStorage.setItem('mealbot_user_id', '1');
    keepList({ items: [{ name: 'old', quantity_grams: 1 }], ticked: [] });
    mockedAuthFetch.mockImplementation((url: string) =>
      url.startsWith('/shopping?') ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(ok([])));
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useConfirmPlan(), { wrapper });
    act(() => result.current.mutate({ planId: 3 } as never));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(readKeptList()).toBeUndefined();
  });
});
