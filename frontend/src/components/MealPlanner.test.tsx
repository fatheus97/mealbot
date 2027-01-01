import { onTestFinished, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { stubLocationReload } from '../test/location';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MealPlanner } from './MealPlanner';
import { TodayEmpty } from './TodayEmpty';
import { useDeletePlan, useFinishPlan, useReschedulePlan } from '../hooks/useServerState';
import { AuthProvider } from '../contexts/AuthContext';
import { CookTimerProvider, useOptionalCookTimerActions } from '../contexts/CookTimerContext';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../store/usePreferencesStore';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { dayTitleLabel, todayISO, toISODate, addDaysISO } from '../utils/planDates';
import { setMobileViewport } from '../test/media';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import newForm from './NewForm.module.css';
import { navigate, useView } from '../navigation/view';
import { useUseUpStore } from '../store/useUseUpStore';
import type { ComponentProps, ReactNode } from 'react';
import { FloatingTimers } from './recipe/FloatingTimers';

/** The fields' widths include their border and padding (#10: a full-width
 *  field ran past the container's right edge on a phone). jsdom applies no
 *  module CSS, so the rule is read from the module itself. */
function moduleRule(selector: string): string {
  const css = readFileSync(resolve(process.cwd(), 'src/components/NewForm.module.css'), 'utf-8');
  const start = css.indexOf(`${selector} {`);
  return start < 0 ? '' : css.slice(start, css.indexOf('}', start));
}

vi.mock('./Rests', () => ({ RestButton: ({ mealEntryId }: { mealEntryId: number }) => <span>{`Left of ${mealEntryId}`}</span> }));
vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  recordWaste: vi.fn(),
  updateMeal: vi.fn(),
  missingFromMeal: vi.fn(),
  fetchHousehold: vi.fn(),
  fetchPlanNutrition: vi.fn(),
}));

// The iPhone shell's Apple Health write; in jsdom there is no shell to reach.
vi.mock('../health/appleHealth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../health/appleHealth')>()),
  canSaveMeals: vi.fn().mockReturnValue(false),
  firstMealSaved: vi.fn().mockReturnValue(true),
  saveCookedMeal: vi.fn().mockResolvedValue(false),
  removeCookedMeal: vi.fn().mockResolvedValue(undefined),
}));
import { canSaveMeals, firstMealSaved, removeCookedMeal, saveCookedMeal } from '../health/appleHealth';
import { useHealthStore } from '../store/useHealthStore';
const mockedSaveCookedMeal = saveCookedMeal as ReturnType<typeof vi.fn>;

import { authFetch, fetchHousehold, fetchPlanNutrition, fetchUserProfile, missingFromMeal, recordWaste, updateMeal } from '../api';
import { ConflictError } from '../utils/httpError';
import * as AuthCtx from '../contexts/AuthContext';
import ui from '../theme/ui.module.css';
import type { AuthState, PlanNutrition } from '../types';

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedFetchProfile = fetchUserProfile as ReturnType<typeof vi.fn>;
const mockedRecordWaste = recordWaste as ReturnType<typeof vi.fn>;
const mockedUpdateMeal = updateMeal as ReturnType<typeof vi.fn>;
const mockedFetchNutrition = fetchPlanNutrition as ReturnType<typeof vi.fn>;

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
}

// AuthProvider mounts with authFetch("/config"). Route by URL so that call
// doesn't consume the mock queue meant for /plan endpoints.
const okEmpty = () =>
  ({
    ok: true,
    status: 200,
    json: () => Promise.resolve({}),
  }) as unknown as Response;

type Line = { name: string; quantity_grams: number };

// A draft's own list (B9) as the server works it out on each read, per plan:
// `lists` maps a plan id to its lines, and a test may change them between
// reads. `asked` records the plan id of every read. Null for any other URL.
function draftListRoute(lists: Record<number, Line[]> = {}) {
  const asked: number[] = [];
  const route = (url: string): Promise<Response> | null => {
    const m = /^\/plan\/(\d+)\/shopping\?today=\d{4}-\d{2}-\d{2}$/.exec(url);
    if (!m) return null;
    asked.push(Number(m[1]));
    return Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve(lists[Number(m[1])] ?? []),
    } as unknown as Response);
  };
  return { route, asked, lists };
}

// The household's one list (Q86) as the server answers it: what the read
// returns, and a PUT ticking lines on it. Any other URL gets an empty list
// (/config an empty object), as a plan with no meal entries yet.
function sharedServer(items: Line[], drafts = draftListRoute()) {
  let ticked: string[] = [];
  return (url: string, init?: RequestInit): Promise<Response> => {
    const path = url.split('?')[0];
    const draft = drafts.route(url);
    if (draft) return draft;
    if (path !== '/shopping' && path !== '/shopping/ticks') {
      return Promise.resolve({
        ok: true, status: 200, json: () => Promise.resolve(url === '/config' ? {} : []),
      } as unknown as Response);
    }
    if (init?.method === 'PUT') {
      const { lines } = JSON.parse(String(init.body)) as { lines: { name: string; ticked: boolean }[] };
      for (const l of lines) ticked = l.ticked ? [...ticked.filter((n) => n !== l.name), l.name] : ticked.filter((n) => n !== l.name);
    }
    return Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve({ items, ticked }),
    } as unknown as Response);
  };
}

// A draft lists its meals (PlanDraft); each opens its recipe as a screen of
// its own, with Back to the review. The lock beside a meal is named "Lock: …"
// and names the meal too, as does the note that opens a meal being edited:
// the meal's own button is the one that is neither.
const LOCK = /^Lock: /;
const draftMeal = (name: string) =>
  screen.getByRole('button', { name: (n) => !/^(Lock: |Open )/.test(n) && new RegExp(name).test(n) });
const openDraftMeal = (name: string) => userEvent.click(draftMeal(name));

/** The one planner as App shows it: its screen follows the URL (App.tsx), so
 *  a navigate() from inside it moves it, as Confirm on New does. */
function AppPlanner(props: Omit<ComponentProps<typeof MealPlanner>, 'show'>) {
  const view = useView();
  return <MealPlanner {...props} show={view === 'today' || view === 'recipe' ? 'plan' : view === 'shopping' ? 'shopping' : 'all'} />;
}
const backToDraft = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Back to the draft' }));
  await screen.findByRole('button', { name: /confirm plan/i });
};

beforeEach(() => {
  stubLocationReload();
  usePreferencesStore.setState({ leftOut: [], peopleCountFor: null }); // an untick stays on the device
  mockedAuthFetch.mockImplementation((url: string) => {
    if (url === '/config') return Promise.resolve(okEmpty());
    return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
  });
});

// Some tests stub the Web Share / Clipboard APIs on navigator via
// Object.defineProperty; remove them after each test so a stub can't leak into
// a later test that assumes the API is absent.
afterEach(() => {
  Reflect.deleteProperty(navigator, 'share');
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('MealPlanner mode switch', () => {
  // On the page ground, outlined, the chosen mode in the ink fill (Q64). The
  // colours are module tokens now, so nothing inline can stay on one scheme.
  it('marks the chosen mode and paints it from the module', () => {
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead' });
    render(<MealPlanner />, { wrapper: createWrapper() });
    const plan = screen.getByRole('tab', { name: 'Plan Ahead' });
    const cook = screen.getByRole('tab', { name: 'Cook Now' });
    expect(plan).toHaveAttribute('aria-selected', 'true');
    expect(cook).toHaveAttribute('aria-selected', 'false');
    for (const tab of [plan, cook]) {
      expect(tab).toHaveClass(newForm.mode);
      expect(tab.getAttribute('style')).toBeNull();
    }
    expect(screen.getByRole('tablist', { name: 'What would you like to do' })).toBeInTheDocument();
  });
});

describe('MealPlanner taste-preference cap', () => {
  // Tastes is free text, not chips, so it cannot be hard-capped mid-sentence.
  // The server keeps only the first 20 and says nothing about the rest, so the
  // UI has to — otherwise the entries are lost with no error and no log.
  // usePreferencesStore is PERSISTED, so seed it rather than typing: typing 100+
  // characters into a store-backed controlled input leaks the value into every
  // later test in the file (it broke the border-box test below when this suite
  // first used user.type).
  function renderWithTastes(tastes: string) {
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead', tastePreferences: tastes });
    render(<MealPlanner />, { wrapper: createWrapper() });
  }

  afterEach(() => {
    // Restore the REAL default, not ''. The store is persisted, so leaving a
    // value it would never naturally hold is the same order-dependent landmine
    // this suite seeds around in the first place.
    usePreferencesStore.setState({
      tastePreferences: DEFAULT_PREFERENCES.tastePreferences,
    });
  });

  it('says nothing while the entry is within the limit', () => {
    renderWithTastes(Array.from({ length: 20 }, (_, i) => `t${i}`).join(', '));
    expect(screen.queryByText(/Only the first/)).not.toBeInTheDocument();
  });

  it('warns once the entry exceeds what the server will keep', () => {
    renderWithTastes(Array.from({ length: 21 }, (_, i) => `t${i}`).join(', '));
    expect(
      screen.getByText('Only the first 20 will be used. You entered 21.'),
    ).toBeInTheDocument();
  });

  it('reserves the hint row so showing it cannot shove the fields below down', () => {
    renderWithTastes('spicy');
    // The container is always in the DOM (empty), never `{over && <div/>}` —
    // mounting it on demand is the CLS trap in .claude/rules/frontend.md.
    const input = screen.getByLabelText('Taste preferences (comma separated)');
    const hint = input.nextElementSibling as HTMLElement;
    expect(hint).toBeTruthy();
    expect(hint.textContent).toBe('');
    expect(hint).toHaveClass(newForm.limit);
    expect(moduleRule('.limit')).toMatch(/min-height: \d+px/);
  });
});

describe('MealPlanner', () => {
  it('returns null when logged out', () => {
    const { container } = render(<MealPlanner />, { wrapper: createWrapper() });
    expect(container.innerHTML).toBe('');
  });

  it('calls the form a plan or a meal, whichever it makes', () => {
    loginUser();
    onTestFinished(() => void usePreferencesStore.setState({ mode: 'plan_ahead' })); // remembered across tests
    render(<MealPlanner />, { wrapper: createWrapper() });

    expect(screen.getByRole('heading', { name: 'New meal plan' })).toBeInTheDocument();
    expect(screen.getByText('Only lunch on Sunday, for example.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Cook Now' }));
    expect(screen.getByRole('heading', { name: 'New meal' })).toBeInTheDocument();
  });

  it('renders form inputs when logged in', () => {
    loginUser();
    render(<MealPlanner />, { wrapper: createWrapper() });

    expect(screen.getByRole('heading', { name: 'New meal plan' })).toBeInTheDocument();
    expect(screen.getByLabelText('Days to plan')).toBeInTheDocument();
    expect(screen.getByText('Diets and allergies')).toBeInTheDocument();
    expect(screen.getByText('Diets (combine any)')).toBeInTheDocument();
    expect(screen.getByText('Allergies to avoid')).toBeInTheDocument();
    expect(screen.getByLabelText('Meals per day')).toBeInTheDocument();
    expect(screen.getByLabelText('People')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /generate plan/i })).toBeInTheDocument();
  });

  it('keeps full-width fields inside their container on narrow screens (#10)', () => {
    loginUser();
    render(<MealPlanner />, { wrapper: createWrapper() });

    for (const label of ['Days to plan', 'Meals per day', 'People']) {
      expect(screen.getByLabelText(label)).toHaveClass(newForm.count);
    }
    expect(screen.getByLabelText('Taste preferences (comma separated)')).toHaveClass(newForm.field);
    expect(screen.getByLabelText('Start date')).toHaveClass(newForm.field);
    expect(moduleRule('.count')).toContain('box-sizing: border-box');
    expect(moduleRule('.field')).toContain('box-sizing: border-box');
  });

  it('disables generate button while pending', async () => {
    loginUser();

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return new Promise(() => {}); // never resolves → button stays pending
    });

    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });

    const button = screen.getByRole('button', { name: /generate plan/i });
    await user.click(button);

    expect(button).toBeDisabled();
    expect(button).toHaveTextContent(/generating/i);
  });

  it('shows error on generation failure', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: false,
        status: 500,
        text: () => Promise.resolve('Server error'),
      } as unknown as Response);
    });

    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });

    await user.click(screen.getByRole('button', { name: /generate plan/i }));

    await waitFor(() => {
      expect(screen.getByText(/plan generation failed/i)).toBeInTheDocument();
    });
  });

  // Food past its date never reaches the model (backend
  // stock_for_generation); the plan says how many fridge rows that was.
  async function generateWith(extra: Record<string, unknown>) {
    loginUser();
    const planResponse = {
      plan_id: 1,
      days: [{ meals: [{ name: 'Porridge', meal_type: 'breakfast', ingredients: [{ name: 'oats', quantity_grams: 100 }], steps: ['Cook'] }] }],
      shopping_list: [],
      ...extra,
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await waitFor(() => expect(screen.getByText('Porridge')).toBeInTheDocument());
  }

  it('says at each recipe, and in the list of a draft, what must be avoided even in traces', async () => {
    const line = /^Even traces must be avoided: Peanuts\./;
    const meal = { name: 'Porridge', meal_type: 'breakfast', ingredients: [{ name: 'oats', quantity_grams: 100 }], steps: ['Cook'] };
    const plan = { plan_id: 1, start_date: null, confirmed: false, traces: ['peanuts'], days: [{ meals: [meal] }], shopping_list: [] };
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([], draftListRoute({ 1: [{ name: 'oats', quantity_grams: 100 }] })));
    const { unmount } = render(<MealPlanner initialPlan={plan} show="shopping" />, { wrapper: createWrapper() });
    expect(await screen.findByText(line)).toBeInTheDocument();
    unmount();
    await generateWith({ traces: ['peanuts'] });
    expect(screen.queryByText(line)).toBeNull();
    await openDraftMeal('Porridge');
    expect(await screen.findByText(line)).toBeInTheDocument();
  });

  it('says how many past-dated fridge items the generation left out', async () => {
    await generateWith({ past_dated_left_out: 2 });
    expect(
      screen.getByText('2 items past their date were left out. You\'ll find them in the Fridge.'),
    ).toBeInTheDocument();
  });

  it("hands each leftover its own link's keep line", async () => {
    // The baby-food link says freezer; the card must get it from the plan.
    await generateWith({
      days: [
        { meals: [{ name: 'Porridge', meal_type: 'breakfast', ingredients: [{ name: 'oats', quantity_grams: 100 }], steps: ['Cook'] }] },
        {
          meals: [{
            name: 'Leftovers: Porridge', meal_type: 'breakfast', ingredients: [],
            steps: ['Reheat the Porridge you cooked earlier and serve.'],
            leftover_of: { day_index: 0, meal_index: 0, storage: 'freezer' },
          }],
        },
      ],
    });
    await openDraftMeal('Leftovers: Porridge');
    expect(screen.getByText(/in the freezer within 2 hours of cooking/)).toBeInTheDocument();
    expect(screen.queryByText(/eat within 2 days/)).not.toBeInTheDocument();
  });

  it("hands a dish that later meals reheat its keep line in cook mode", async () => {
    // Source at day 0, meal 1, so swapped indices would miss it.
    loginUser();
    const initialPlan = {
      plan_id: 61,
      start_date: null,
      confirmed: true,
      days: [
        {
          meals: [
            { name: 'Toast', meal_type: 'breakfast', ingredients: [], steps: [] },
            { name: 'Lentil puree', meal_type: 'main_course', ingredients: [], steps: ['Blend'] },
          ],
        },
        {
          meals: [{
            name: 'Leftovers: Lentil puree', meal_type: 'main_course', ingredients: [],
            steps: ['Reheat the Lentil puree you cooked earlier and serve.'],
            leftover_of: { day_index: 0, meal_index: 1, storage: 'freezer' as const },
          }],
        },
      ],
      shopping_list: [],
    };
    const entry = {
      id: 2, day_index: 1, meal_index: 2, name: 'Lentil puree',
      meal_type: 'main_course', cooked_at: null, is_favorite: false,
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.includes('/meals')) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([entry]) } as unknown as Response);
      }
      return Promise.resolve(okEmpty());
    });
    const user = userEvent.setup();
    // Cook mode's timers live in the app shell's provider.
    render(
      <CookTimerProvider>
        <MealPlanner show="plan" initialPlan={initialPlan} />
      </CookTimerProvider>,
      { wrapper: createWrapper() },
    );

    // Today opens on the day's first meal; the source is the second.
    await user.click(await screen.findByRole('button', { name: /main course/i, pressed: false }));
    await user.click(await screen.findByRole('button', { name: 'Start cooking' }));
    // One step, so cook mode opens on its last step, where the note shows.
    expect(await screen.findByText(/planned as leftovers\. Let the extra portions cool/)).toBeInTheDocument();
  });

  it('says nothing about past-dated food when none was left out', async () => {
    await generateWith({});
    expect(screen.queryByText(/past (its|their) date (was|were) left out/)).not.toBeInTheDocument();
  });

  it("keeps the use-up chips when the field's label is clicked", async () => {
    // The label used to wrap the chip field, so it addressed the first chip's
    // x button: a click on the words, or on a chip's name, removed that chip.
    loginUser();
    mockedAuthFetch.mockImplementation(() => Promise.resolve(okEmpty()));
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.type(screen.getByLabelText('Ingredients to use up (this plan only)'), 'pumpkin{Enter}');
    expect(screen.getByRole('button', { name: 'Remove pumpkin' })).toBeInTheDocument();

    await user.click(screen.getByText('Ingredients to use up (this plan only)'));
    await user.click(screen.getByText('pumpkin'));

    expect(screen.getByRole('button', { name: 'Remove pumpkin' })).toBeInTheDocument();
    // And the field keeps its name once the placeholder is gone.
    expect(screen.getByRole('textbox', { name: 'Ingredients to use up (this plan only)' })).toBeInTheDocument();
  });

  it('does not offer past-dated fridge food as a "use up" suggestion', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/fridge'
          ? ({
              ok: true,
              status: 200,
              json: () =>
                Promise.resolve([
                  { id: 1, name: 'old milk', quantity_grams: 500, need_to_use: true, expiration_date: '2000-01-01' },
                  { id: 2, name: 'oat milk', quantity_grams: 300, need_to_use: false, expiration_date: null },
                ]),
            } as unknown as Response)
          : okEmpty(),
      ),
    );
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge'));

    await user.type(screen.getByLabelText('Ingredients to use up (this plan only)'), 'milk');
    expect(await screen.findByRole('option', { name: 'oat milk' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'old milk' })).not.toBeInTheDocument();
  });

  it('renders plan and freeze/unfreeze toggles meal', async () => {
    loginUser();

    const planResponse = {
      plan_id: 1,
      days: [
        {
          meals: [
            {
              name: 'Scrambled Eggs',
              meal_type: 'breakfast',

              ingredients: [{ name: 'Eggs', quantity_grams: 200 }],
              steps: ['Crack eggs', 'Cook'],
            },
          ],
        },
      ],
      shopping_list: [{ name: 'Eggs', quantity_grams: 200 }],
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });

    await user.click(screen.getByRole('button', { name: /generate plan/i }));

    await waitFor(() => {
      expect(screen.getByText('Scrambled Eggs')).toBeInTheDocument();
    });

    // The lock beside the meal keeps its name and says its state in aria-pressed.
    const lock = screen.getByRole('button', { name: LOCK });
    await user.click(lock);
    expect(lock).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 meal locked. Unlocked meals will be regenerated.')).toBeInTheDocument();

    await user.click(lock);
    expect(lock).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(/meals? locked/)).not.toBeInTheDocument();

    // The recipe's own Lock shows the same state.
    await user.click(lock);
    await openDraftMeal('Scrambled Eggs');
    expect(screen.getByRole('button', { name: 'Locked' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('clears frozen styling on confirm so cooked-green can paint', async () => {
    loginUser();

    const planResponse = {
      plan_id: 7,
      days: [
        {
          meals: [
            {
              name: 'Scrambled Eggs',
              meal_type: 'breakfast',

              ingredients: [],
              steps: [],
            },
          ],
        },
      ],
      shopping_list: [],
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/confirm')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({}),
        } as unknown as Response);
      }
      if (url.includes('/meal-entries') || url.includes('/meals')) {
        // useMealEntries poll — irrelevant for this test, return empty list.
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    const user = userEvent.setup();
    // Confirm goes on to Today, so the planner follows the URL as in App.
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner />, { wrapper: createWrapper() });

    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await waitFor(() => expect(screen.getByText('Scrambled Eggs')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: LOCK }));
    expect(screen.getByRole('button', { name: LOCK })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: /confirm plan/i }));

    // Regression guard: `frozenMeals` once outlived confirm, which kept the
    // meal painted as locked so cooked could never show. A lock only steers a
    // regenerate, so confirm drops them: back in the draft, nothing is locked.
    await user.click(await screen.findByRole('button', { name: /un-confirm$/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: LOCK })).toHaveAttribute('aria-pressed', 'false');
    });
    expect(screen.getByRole('button', { name: /regenerate unlocked/i })).toBeDisabled();
  });

  it('regenerate sends correct frozen_meals', async () => {
    loginUser();

    const planResponse = {
      plan_id: 42,
      days: [
        {
          meals: [
            { name: 'Meal A', meal_type: 'breakfast', ingredients: [], steps: [] },
            { name: 'Meal B', meal_type: 'lunch', ingredients: [], steps: [] },
          ],
        },
      ],
      shopping_list: [],
    };

    const regeneratedPlan = { ...planResponse, days: [{ meals: [planResponse.days[0].meals[0], { ...planResponse.days[0].meals[1], name: 'Meal C' }] }] };

    // /plan/generate fires first, then /plan/42/regenerate after freeze.
    // Route by endpoint so /config doesn't perturb ordering.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/regenerate')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(regeneratedPlan),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });

    await user.click(screen.getByRole('button', { name: /generate plan/i }));

    await waitFor(() => {
      expect(screen.getByText('Meal A')).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: LOCK })[0]);

    await user.click(screen.getByRole('button', { name: /regenerate unlocked/i }));

    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/42/regenerate', {
        method: 'POST',
        body: JSON.stringify({ frozen_meals: [{ day_index: 0, meal_index: 0 }] }),
      });
    });

    // Another start picked for the draft: the new meals are for those days.
    await waitFor(() => expect(screen.getByRole('button', { name: /regenerate unlocked/i })).toBeEnabled());
    fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: '2027-03-06' } });
    await user.click(screen.getByRole('button', { name: /regenerate unlocked/i }));
    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/42/regenerate', {
        method: 'POST',
        body: JSON.stringify({ frozen_meals: [{ day_index: 0, meal_index: 0 }], start_date: '2027-03-06' }),
      });
    });
  });

  it('tells someone alone that their saved allergies are not used', async () => {
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({
      userId: 1,
      healthConsent: true,
      householdsEnabled: true,
    } as unknown as AuthState);
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [
        {
          id: 1,
          email: 'me@example.com',
          profile: { diet_types: [], allergens: ['eggs'], avoid_ingredients: [], updated_at: null },
          needs_consent: false,
        },
      ],
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    mockedAuthFetch.mockReset();
    mockedAuthFetch.mockImplementation(() => Promise.resolve(okEmpty()));
    try {
      render(<MealPlanner />, { wrapper: createWrapper() });
      expect(await screen.findByText(/chosen here count, not your saved ones/)).toBeInTheDocument();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('cooks the plan for the members ticked, and leaves eaters out while everyone is', async () => {
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({
      userId: 1,
      healthConsent: true,
      householdsEnabled: true,
    } as unknown as AuthState);
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [
        { id: 1, email: 'me@example.com', profile: null, needs_consent: false },
        { id: 2, email: 'partner@example.com', profile: null, needs_consent: false },
      ],
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    mockedAuthFetch.mockReset();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ plan_id: 7, start_date: null, days: [{ meals: [] }], shopping_list: [] }),
      } as unknown as Response);
    });
    const isGenerateCall = (call: unknown[]) => typeof call[0] === 'string' && call[0].startsWith('/plan?');
    const bodies = () =>
      mockedAuthFetch.mock.calls
        .filter(isGenerateCall)
        .map((call) => JSON.parse((call[1] as RequestInit).body as string) as { eaters?: unknown });

    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });
      await screen.findByLabelText('partner@example.com');
      await user.click(screen.getByRole('button', { name: /generate plan/i }));
      await waitFor(() => expect(bodies()).toHaveLength(1));
      expect(bodies()[0]).not.toHaveProperty('eaters');

      await user.click(screen.getByRole('button', { name: 'Back to the form' }));
      await user.click(await screen.findByLabelText('partner@example.com'));
      await user.click(screen.getByRole('button', { name: /generate plan/i }));
      await waitFor(() => expect(bodies()).toHaveLength(2));
      expect(bodies()[1].eaters).toEqual([1]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('cooks for a child without an account, and says beside Generate when it is left out', async () => {
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({ userId: 1, healthConsent: true, householdsEnabled: true } as unknown as AuthState);
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [{ id: 1, email: 'me@example.com', profile: null, needs_consent: false }],
      people: ['Max', 'Eva', 'Tom'].map((name, i) => ({
        id: i + 5, name, born: null, diet_hidden: false, diet_yours: true,
        diet: { diet_types: [], allergens: name === 'Max' ? ['eggs'] : [], avoid_ingredients: [], updated_at: null },
      })),
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    mockedAuthFetch.mockReset();
    mockedAuthFetch.mockImplementation((url: string) => Promise.resolve(url === '/config' ? okEmpty() : ({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ plan_id: 7, start_date: null, days: [{ meals: [] }], shopping_list: [] }),
    } as unknown as Response)));
    const sent = () => mockedAuthFetch.mock.calls
      .filter(([url]) => typeof url === 'string' && url.startsWith('/plan?'))
      .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);
    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });
      await user.click(await screen.findByLabelText('Max'));
      expect(screen.getByText('Not cooking for: Max (Eggs).')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /generate plan/i }));
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toMatchObject({ people: [6, 7], people_count: 3 });
      expect(sent()[0]).not.toHaveProperty('eaters');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('asks for your consent when your own saved data needs it, and not once you untick yourself', async () => {
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({
      userId: 1,
      healthConsent: false,
      householdsEnabled: true,
    } as unknown as AuthState);
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [
        { id: 1, email: 'me@example.com', profile: null, needs_consent: true },
        { id: 2, email: 'partner@example.com', profile: null, needs_consent: false },
      ],
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    mockedAuthFetch.mockReset();
    mockedAuthFetch.mockImplementation(() => Promise.resolve(okEmpty()));

    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });

      expect(await screen.findByRole('checkbox', { name: /i consent/i })).not.toBeChecked();
      expect(screen.getByRole('button', { name: /generate plan/i })).toBeDisabled();

      await user.click(screen.getByLabelText('me@example.com (you)'));

      expect(screen.queryByRole('checkbox', { name: /i consent/i })).toBeNull();
      expect(screen.getByRole('button', { name: /generate plan/i })).toBeEnabled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('sends the selected diet_types + allergens (and no legacy diet_type) in the generate body', async () => {
    // The FE->BE contract line: diet/allergen selections from the store must be
    // assembled into the POST /plan body so the backend allergen screen sees
    // them. buildRequest is the link the isolated store/component tests miss.
    loginUser();
    // Diets, allergens and avoid-chips are only sent after the consent
    // (HealthConsentCheckbox), so this runs as a consenting user.
    localStorage.setItem('mealbot_health_consent', 'true');
    // mockedAuthFetch.mock.calls accumulates across tests in this file (the
    // beforeEach only re-sets the implementation, never the call history), so
    // reset it here — otherwise the find('/plan?') below would match an EARLIER
    // test's generate call and assert on its (empty-diet) payload.
    mockedAuthFetch.mockReset();
    // Seed the persisted store singleton with a known selection.
    usePreferencesStore.setState({ dietTypes: ['vegan'], allergens: ['peanuts'], avoidTraces: true });

    const planResponse = {
      plan_id: 7,
      start_date: null,
      days: [{ meals: [] }],
      shopping_list: [],
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });
      await user.click(screen.getByRole('button', { name: /generate plan/i }));

      const isGenerateCall = (call: unknown[]) =>
        typeof call[0] === 'string' && call[0].startsWith('/plan?');
      await waitFor(() =>
        expect(mockedAuthFetch.mock.calls.some(isGenerateCall)).toBe(true),
      );

      const generateCall = mockedAuthFetch.mock.calls.find(isGenerateCall);
      const body = JSON.parse(generateCall?.[1]?.body ?? 'null') as {
        diet_types?: unknown;
        allergens?: unknown;
        traces?: unknown;
        diet_type?: unknown;
      };
      expect(body.diet_types).toEqual(['vegan']);
      expect(body.allergens).toEqual(['peanuts']);
      expect(body.traces).toEqual(['peanuts']);
      // The multi-select UI no longer sends the legacy scalar — backend reconciles.
      expect(body.diet_type).toBeUndefined();
    } finally {
      // Don't leak the selection into sibling tests that share the store singleton.
      usePreferencesStore.setState({ dietTypes: [], allergens: [], avoidTraces: false });
    }
  });

  it('round-trips "ingredients to avoid" chips through the persisted store into the body', async () => {
    // Ticket #2: MealPlanner's avoid field is the riskier half of the change — the
    // chip list (string[]) round-trips through a PERSISTED store STRING (join on
    // write, parseList on read). Verify both add and remove land in avoid_ingredients.
    loginUser();
    // Diets, allergens and avoid-chips are only sent after the consent
    // (HealthConsentCheckbox), so this runs as a consenting user.
    localStorage.setItem('mealbot_health_consent', 'true');
    mockedAuthFetch.mockReset();
    usePreferencesStore.setState({ avoidIngredients: '' });

    const planResponse = { plan_id: 7, start_date: null, days: [{ meals: [] }], shopping_list: [] };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });

      const avoid = screen.getByPlaceholderText(/to avoid and press enter/i);
      await user.type(avoid, 'peanuts{Enter}cilantro{Enter}');
      // Remove the first chip → exercises the remove → persisted-string update path.
      await user.click(screen.getByRole('button', { name: 'Remove peanuts' }));

      await user.click(screen.getByRole('button', { name: /generate plan/i }));

      const isGenerateCall = (call: unknown[]) =>
        typeof call[0] === 'string' && call[0].startsWith('/plan?');
      await waitFor(() =>
        expect(mockedAuthFetch.mock.calls.some(isGenerateCall)).toBe(true),
      );

      const generateCall = mockedAuthFetch.mock.calls.find(isGenerateCall);
      const body = JSON.parse(generateCall?.[1]?.body ?? 'null') as { avoid_ingredients?: unknown };
      expect(body.avoid_ingredients).toEqual(['cilantro']);
    } finally {
      usePreferencesStore.setState({ avoidIngredients: '' });
    }
  });

  it('steps the people count, and only that, into the generate request', async () => {
    // Each count is its own stepper; a + wired to the wrong setter would move
    // another count and still look like it worked.
    loginUser();
    mockedAuthFetch.mockReset();
    usePreferencesStore.setState({ days: 3, peopleCount: 2 });

    const planResponse = { plan_id: 7, start_date: null, days: [{ meals: [] }], shopping_list: [] };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });

      await user.click(screen.getByRole('button', { name: 'More people' }));
      expect(screen.getByLabelText('People')).toHaveValue(3);
      expect(screen.getByLabelText('Days to plan')).toHaveValue(3);

      await user.click(screen.getByRole('button', { name: /generate plan/i }));
      const isGenerateCall = (call: unknown[]) =>
        typeof call[0] === 'string' && call[0].startsWith('/plan?');
      await waitFor(() =>
        expect(mockedAuthFetch.mock.calls.some(isGenerateCall)).toBe(true),
      );

      const generateCall = mockedAuthFetch.mock.calls.find(isGenerateCall);
      expect(generateCall?.[0]).toMatch(/^\/plan\?days=3\b/);
      const body = JSON.parse(generateCall?.[1]?.body ?? 'null') as { people_count?: unknown };
      expect(body.people_count).toBe(3);
    } finally {
      usePreferencesStore.setState({ days: 3, peopleCount: 2 });
    }
  });

  it('waits on its own screen showing what was sent, and comes back to the form if it fails', async () => {
    loginUser();
    localStorage.setItem('mealbot_health_consent', 'true');
    mockedAuthFetch.mockReset();
    usePreferencesStore.setState({ days: 3, peopleCount: 2, allergens: ['peanuts'] });

    let fail: (res: Response) => void = () => {};
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url.startsWith('/plan?')) return new Promise<Response>((resolve) => { fail = resolve; });
      return Promise.resolve(okEmpty());
    });

    try {
      render(<MealPlanner />, { wrapper: createWrapper() });
      const generate = screen.getByRole('button', { name: /generate plan/i });
      const scrollTo = vi.spyOn(window, 'scrollTo');
      // Synchronous, so no timer can run before the next line.
      generate.focus();
      fireEvent.click(generate);
      // Not at once: a quick refusal must not flash the wait screen.
      expect(screen.queryByRole('heading', { name: 'Making your meal plan' })).toBeNull();

      const title = await screen.findByRole('heading', { name: 'Making your meal plan' }, { timeout: 3000 });
      // The focus moves in a passive effect after the wait screen's timer, so
      // the heading can be in the DOM a moment before it has the focus (CI hit
      // that gap in the same test in CookNowForm, #695): wait for the focus.
      await waitFor(() => expect(title).toHaveFocus());
      expect(generate).not.toBeVisible();
      // The wait takes the form's place from the top, not part way down where
      // a phone was scrolled to Generate.
      expect(scrollTo).toHaveBeenCalledWith(0, 0);
      const asked = screen.getByRole('region', { name: 'Your request' });
      const pairs = [...asked.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
      expect(pairs).toEqual(expect.arrayContaining([
        ['Length', '3 days'],
        ['People', '2'],
        ['Only what you have', 'No'],
        ['Diets and allergies', 'Peanuts'],
      ]));
      expect(screen.getByText('Nothing is taken from the fridge until you mark a meal as cooked.')).toBeVisible();

      fail({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'Model down' }) } as unknown as Response);
      expect(await screen.findByRole('alert')).toHaveTextContent('Model down');
      expect(screen.queryByRole('heading', { name: 'Making your meal plan' })).toBeNull();
      expect(generate).toBeVisible();
      // Same gap on the way back (useFocusAfterWait is an effect too).
      await waitFor(() => expect(generate).toHaveFocus());
    } finally {
      usePreferencesStore.setState({ days: 3, peopleCount: 2, allergens: [] });
    }
  });

  it('fills the bar when the plan lands, then shows the draft in place of the form, from its top', async () => {
    loginUser();
    mockedAuthFetch.mockReset();
    const planResponse = {
      plan_id: 1,
      days: [{ meals: [{ name: 'Porridge', meal_type: 'breakfast', ingredients: [{ name: 'oats', quantity_grams: 100 }], steps: ['Cook'] }] }],
      shopping_list: [],
    };
    let answer: (res: Response) => void = () => {};
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url.startsWith('/plan?')) return new Promise<Response>((resolve) => { answer = resolve; });
      return Promise.resolve(okEmpty());
    });

    render(<MealPlanner />, { wrapper: createWrapper() });
    const generate = screen.getByRole('button', { name: /generate plan/i });
    generate.focus();
    fireEvent.click(generate);
    const bar = await screen.findByRole('progressbar', { name: 'Making your meal plan' }, { timeout: 3000 });
    const fill = bar.firstElementChild as HTMLElement;
    expect(parseFloat(fill.style.width)).toBeLessThan(90);
    // The wait has started the page at its top by then; the spy is for the draft.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Making your meal plan' })).toHaveFocus());

    const scrollTo = vi.spyOn(window, 'scrollTo');
    answer({ ok: true, status: 200, json: () => Promise.resolve(planResponse) } as unknown as Response);
    // Full first, the plan held back under it (useWaitScreen).
    await waitFor(() => expect(fill.style.width).toBe('100%'));
    expect(screen.getByText('Porridge')).not.toBeVisible();
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
    expect(screen.getByText('Porridge')).toBeVisible();
    // The draft takes the form's place (Nové: form, wait, then the draft). Left
    // under the form, it sat below the fold of a phone scrolled to Generate,
    // and the plan looked as if it had never come.
    expect(generate).not.toBeVisible();
    const title = screen.getByRole('heading', { level: 2, name: /^From / });
    await waitFor(() => expect(title).toHaveFocus());
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('goes back from a generated draft to the form as it was left, for the next plan', async () => {
    loginUser();
    const plan = {
      plan_id: 42,
      start_date: null,
      days: [{ meals: [{ name: 'Fresh Meal', meal_type: 'lunch', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(plan) });
    });
    const shown = vi.fn();
    const user = userEvent.setup();
    render(<MealPlanner onShownPlan={shown} />, { wrapper: createWrapper() });
    // Kept only in the form's own state, so it shows the form was not remounted.
    await user.type(screen.getByLabelText(/ingredients to use up/i), 'oats{Enter}');
    const generate = screen.getByRole('button', { name: /generate plan/i });
    await user.click(generate);

    const title = await screen.findByRole('heading', { level: 2, name: /^From / });
    expect(screen.getByText('Fresh Meal')).toBeVisible();
    expect(generate).not.toBeVisible();
    // No wait screen for an instant answer: the focus was on Generate, hidden
    // with the form, and moves to the draft.
    await waitFor(() => expect(title).toHaveFocus());
    // The sidebar still hears of the draft (B1).
    expect(shown).toHaveBeenLastCalledWith(42);

    await user.click(screen.getByRole('button', { name: 'Back to the form' }));
    expect(generate).toBeVisible();
    expect(screen.getByText('Fresh Meal')).not.toBeVisible();
    expect(screen.getByRole('button', { name: /remove oats/i })).toBeVisible();
    expect(screen.getByText('Meals for several days and the shopping list for them.')).toHaveFocus();
    // The draft is still the one held (Today shows it), not dropped.
    expect(shown).toHaveBeenLastCalledWith(42);

    await user.click(generate);
    await waitFor(() => expect(screen.getByText('Fresh Meal')).toBeVisible());
    expect(generate).not.toBeVisible();
  });

  it('answers a quick refusal on the form, without the wait screen', async () => {
    // A rate limit (POST /plan allows 3 a minute) or a paywall answers in one
    // round trip; the form must not collapse to the wait and jump back.
    loginUser();
    mockedAuthFetch.mockReset();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url.startsWith('/plan?')) {
        return Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({ detail: 'Slow down' }) } as unknown as Response);
      }
      return Promise.resolve(okEmpty());
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      const user = userEvent.setup();
      render(<MealPlanner />, { wrapper: createWrapper() });
      await user.click(screen.getByRole('button', { name: /generate plan/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Slow down');
      await new Promise((r) => setTimeout(r, 600));
      expect(screen.queryByRole('heading', { name: 'Making your meal plan' })).toBeNull();
      expect(focus.mock.contexts.filter((el) => (el as HTMLElement).tagName === 'H3')).toEqual([]);
    } finally {
      focus.mockRestore();
    }
  });

  it('scrolls to the plan on mount when initialPlan is provided', () => {
    loginUser();

    // On the prototype, so any element's call lands on the spy.
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');

    const initialPlan = {
      plan_id: 99,
      start_date: null,
      confirmed: true,
      days: [
        {
          meals: [
            {
              name: 'Opened Meal',
              meal_type: 'lunch',

              ingredients: [],
              steps: [],
            },
          ],
        },
      ],
      shopping_list: [],
    };

    render(<MealPlanner show="plan" initialPlan={initialPlan} />, { wrapper: createWrapper() });

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
  });

  it.each([
    // In a shared household whose plan lost its diets and allergies.
    [true, 'This edit was not checked for allergies.'],
    // Otherwise the server's warnings decide, and none means no alert.
    [false, null],
  ])('shows the unchecked notice after an edit only when the server says so (%s)', async (removed, text) => {
    loginUser();
    const meal = {
      name: 'Opened Meal',
      meal_type: 'lunch',
      ingredients: [{ name: 'rice', quantity_grams: 100 }],
      steps: ['Cook'],
    };
    mockedUpdateMeal.mockResolvedValue({ ...meal, allergen_warnings: [], health_data_removed: removed });
    const initialPlan = { plan_id: 99, start_date: null, confirmed: true, days: [{ meals: [meal] }], shopping_list: [] };

    render(<MealPlanner show="plan" initialPlan={initialPlan} />, { wrapper: createWrapper() });
    await userEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    await userEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => expect(mockedUpdateMeal).toHaveBeenCalledTimes(1));
    if (text === null) {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
    }
  });

  it('drops the unchecked notice when the plan is regenerated or replaced', async () => {
    // It describes the plan being replaced, not the one that comes back.
    loginUser();
    const meal = {
      name: 'Opened Meal',
      meal_type: 'lunch',
      ingredients: [{ name: 'rice', quantity_grams: 100 }],
      steps: ['Cook'],
    };
    const plan = { plan_id: 42, start_date: null, days: [{ meals: [meal] }], shopping_list: [] };
    mockedUpdateMeal.mockResolvedValue({ ...meal, allergen_warnings: [], health_data_removed: true });
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(plan) });
    });
    const notice = 'This edit was not checked for allergies.';
    const editAndSave = async () => {
      await openDraftMeal('Opened Meal');
      await userEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
      await userEvent.click(screen.getByRole('button', { name: /^Save$/ }));
      expect(await screen.findByRole('alert')).toHaveTextContent(notice);
      await backToDraft();
    };

    render(<MealPlanner />, { wrapper: createWrapper() });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('Opened Meal');

    await editAndSave();
    // Regenerate shows once something is locked.
    await userEvent.click(screen.getByRole('button', { name: LOCK }));
    await userEvent.click(screen.getByRole('button', { name: /regenerate unlocked/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());

    await editAndSave();
    await userEvent.click(screen.getByRole('button', { name: 'Back to the form' }));
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it("does not use the opened plan's scroll when a plan is generated on the same mount", async () => {
    // That smooth scroll is for a plan opened from elsewhere. A plan generated
    // here takes the form's place, and the page goes to its top instead
    // (useWaitScreen). Asserting on a bare mount instead proved nothing: with
    // no plan the container isn't rendered, so there is nothing to scroll even
    // if the component tried.
    loginUser();
    const plan = {
      plan_id: 42,
      start_date: null,
      days: [{ meals: [{ name: 'Fresh Meal', meal_type: 'lunch', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(plan) });
    });
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');

    render(<MealPlanner />, { wrapper: createWrapper() });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('Fresh Meal');

    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('renders real-world dates in the day headers of a scheduled plan', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.includes('/meals'))
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      return Promise.resolve(okEmpty());
    });

    // An opened (confirmed) plan reads its date from the server value on
    // currentPlan; Day 1 falls on start_date, Day 2 the next day.
    const initialPlan = {
      plan_id: 91,
      start_date: '2026-08-01',
      confirmed: true,
      days: [
        { meals: [{ name: 'Day1 Meal', meal_type: 'lunch', ingredients: [], steps: [] }] },
        { meals: [{ name: 'Day2 Meal', meal_type: 'dinner', ingredients: [], steps: [] }] },
      ],
      shopping_list: [],
    };

    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );

    // Assert the exact labels the component's own formatter produces. The
    // locale comes from the store rather than being hardcoded, so this keeps
    // matching if the suite's default ever changes — the component reads the
    // same value.
    const locale = useLocaleStore.getState().locale;
    expect(await screen.findByRole('heading', { name: dayTitleLabel('2026-08-01', 0, locale)! })).toBeInTheDocument();
    // Today shows a day at a time.
    await userEvent.click(screen.getByRole('button', { name: 'Next day' }));
    expect(screen.getByRole('heading', { name: dayTitleLabel('2026-08-01', 1, locale)! })).toBeInTheDocument();
  });

  it('renders total cook time badge only when present', async () => {
    loginUser();

    const planResponse = {
      plan_id: 1,
      days: [
        {
          meals: [
            {
              name: 'Timed Meal',
              meal_type: 'lunch',

              ingredients: [],
              steps: [],
              total_time_minutes: 35,
            },
            {
              name: 'Legacy Meal',
              meal_type: 'dinner',

              ingredients: [],
              steps: [],
              // total_time_minutes intentionally omitted — simulates a plan from
              // before this feature shipped.
            },
          ],
        },
      ],
      shopping_list: [],
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });

    await user.click(screen.getByRole('button', { name: /generate plan/i }));

    await waitFor(() => {
      expect(screen.getByText('Timed Meal')).toBeInTheDocument();
    });

    // The review says the time of the meal that has one, and none for the other.
    expect(draftMeal('Timed Meal')).toHaveTextContent('35 min');
    expect(draftMeal('Legacy Meal')).not.toHaveTextContent(/min/);

    await openDraftMeal('Timed Meal');
    expect(screen.getByText(/· 35 min/)).toBeInTheDocument();
    await backToDraft();
    await openDraftMeal('Legacy Meal');
    expect(screen.queryByText(/· \d+ min/)).toBeNull();
  });

  // Regression: the Cook Now / Plan Ahead mode tabs must stay visible while
  // viewing an opened plan (My Plans → Open). PR #89 had hidden them, which
  // stranded the user with no way to switch modes without reloading.
  it('keeps the Cook Now / Plan Ahead tabs visible when an opened plan is shown', () => {
    loginUser();

    const initialPlan = {
      plan_id: 77,
      start_date: null,
      confirmed: true,
      days: [
        {
          meals: [
            { name: 'Opened Meal', meal_type: 'lunch', ingredients: [], steps: [] },
          ],
        },
      ],
      shopping_list: [],
    };

    render(<MealPlanner initialPlan={initialPlan} />, { wrapper: createWrapper() });

    expect(screen.getByRole('tab', { name: /cook now/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /plan ahead/i })).toBeInTheDocument();
    // Plan Ahead is forced-selected while viewing an opened plan.
    expect(screen.getByRole('tab', { name: /plan ahead/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('calls onExitPlan when switching tabs while an opened plan is shown', async () => {
    loginUser();

    const initialPlan = {
      plan_id: 77,
      start_date: null,
      confirmed: true,
      days: [
        {
          meals: [
            { name: 'Opened Meal', meal_type: 'lunch', ingredients: [], steps: [] },
          ],
        },
      ],
      shopping_list: [],
    };
    const onExitPlan = vi.fn();

    const user = userEvent.setup();
    render(
      <MealPlanner initialPlan={initialPlan} onExitPlan={onExitPlan} />,
      { wrapper: createWrapper() },
    );

    await user.click(screen.getByRole('tab', { name: /cook now/i }));

    expect(onExitPlan).toHaveBeenCalledTimes(1);
  });

  // Clicking the currently-active Plan Ahead tab while viewing an opened
  // plan is the non-obvious case: it's the highlighted tab, but it still
  // exits the opened plan. See the comment near `effectiveMode`.
  it('calls onExitPlan when clicking the active Plan Ahead tab with an opened plan', async () => {
    loginUser();

    const initialPlan = {
      plan_id: 77,
      start_date: null,
      confirmed: true,
      days: [
        {
          meals: [
            { name: 'Opened Meal', meal_type: 'lunch', ingredients: [], steps: [] },
          ],
        },
      ],
      shopping_list: [],
    };
    const onExitPlan = vi.fn();

    const user = userEvent.setup();
    render(
      <MealPlanner initialPlan={initialPlan} onExitPlan={onExitPlan} />,
      { wrapper: createWrapper() },
    );

    await user.click(screen.getByRole('tab', { name: /plan ahead/i }));

    expect(onExitPlan).toHaveBeenCalledTimes(1);
  });

  it('does not call onExitPlan when no plan is opened', async () => {
    loginUser();

    const onExitPlan = vi.fn();
    const user = userEvent.setup();
    render(<MealPlanner onExitPlan={onExitPlan} />, { wrapper: createWrapper() });

    await user.click(screen.getByRole('tab', { name: /cook now/i }));

    expect(onExitPlan).not.toHaveBeenCalled();
  });

  it('shows Un-confirm after confirming and calls /unconfirm when clicked', async () => {
    loginUser();

    const planResponse = {
      plan_id: 55,
      days: [
        {
          meals: [
            { name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] },
          ],
        },
      ],
      shopping_list: [],
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/unconfirm')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      if (url.endsWith('/confirm')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      if (url.includes('/meals')) {
        // Empty meal entries → no cooked meals → Un-confirm should be visible.
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(planResponse),
      } as unknown as Response);
    });

    const user = userEvent.setup();
    // The sidebar marks the plan the planner holds, a draft too: drafts are
    // listed (B1). Nothing is held before the first generation.
    const shown = vi.fn();
    // Confirm goes on to Today, so the planner follows the URL as in App.
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner onShownPlan={shown} />, { wrapper: createWrapper() });
    expect(shown).toHaveBeenLastCalledWith(null);

    // Earlier tests in this file end with mode=cook_now (persisted in
    // zustand) so the Plan Ahead form isn't rendered on mount. Click the
    // Plan Ahead tab to force the right mode regardless of test order.
    await user.click(screen.getByRole('tab', { name: /plan ahead/i }));

    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await waitFor(() => expect(screen.getByText('Egg Scramble')).toBeInTheDocument());
    expect(shown).toHaveBeenLastCalledWith(55);

    // Pre-confirm: no Un-confirm button.
    expect(screen.queryByRole('button', { name: /un-confirm/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /confirm plan/i }));

    // Post-confirm: Un-confirm appears.
    const unconfirmBtn = await screen.findByRole('button', { name: /un-confirm$/i });
    expect(shown).toHaveBeenLastCalledWith(55);
    await user.click(unconfirmBtn);

    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/55/unconfirm', { method: 'POST' });
    });

    // After successful un-confirm, the draft review is back.
    await waitFor(() => {
      expect(screen.getByText(/^Draft to approve/)).toBeInTheDocument();
    });
    expect(shown).toHaveBeenLastCalledWith(55);
  });

  it('tells the sidebar the plan it was opened on', () => {
    loginUser();
    const shown = vi.fn();
    const initialPlan = { plan_id: 99, start_date: null, confirmed: true, days: [], shopping_list: [] };
    render(<MealPlanner show="plan" initialPlan={initialPlan} onShownPlan={shown} />, { wrapper: createWrapper() });
    expect(shown).toHaveBeenLastCalledWith(99);
  });

  it("on a wide computer puts a draft's own list in the right panel, never in the middle, on every screen", async () => {
    loginUser();
    const drafts = draftListRoute({ 65: [{ name: 'Kohlrabi', quantity_grams: 200 }] });
    mockedAuthFetch.mockImplementation(sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }], drafts));
    const node = document.createElement('div');
    document.body.appendChild(node);
    const plan = {
      plan_id: 65,
      start_date: '2026-12-14',
      confirmed: false,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] }] }],
      // Stored at generation, and no longer shown anywhere.
      shopping_list: [{ name: 'Leeks', quantity_grams: 300 }],
    };
    const lines = vi.fn();
    const { container, rerender } = render(
      <MealPlanner initialPlan={plan} panel={node} onDraftShopping={lines} />, { wrapper: createWrapper() },
    );
    // New: the draft in the middle, its list in the panel only.
    expect(within(container).getByText('Egg Scramble')).toBeInTheDocument();
    expect(await within(node).findByText('Kohlrabi')).toBeInTheDocument();
    expect(within(node).getByText('For the draft from Dec 14, 2026')).toBeInTheDocument();
    expect(within(container).queryByText('Kohlrabi')).toBeNull();
    expect(within(node).queryByText(/Leeks|Chickpeas/)).toBeNull();
    // Its line count goes to the panel's tab.
    await waitFor(() => expect(lines).toHaveBeenLastCalledWith(1));

    // Today: the panel keeps the list.
    rerender(<MealPlanner initialPlan={plan} panel={node} show="plan" onDraftShopping={lines} />);
    expect(within(node).getByText('Kohlrabi')).toBeInTheDocument();
    // The review is in view, and needs no Shopping button with the list beside it.
    expect(within(container).getByRole('button', { name: /confirm plan/i })).toBeVisible();
    expect(within(container).queryByRole('button', { name: 'Shopping' })).toBeNull();
    // One read between the list and the count.
    expect(drafts.asked).toEqual([65]);
    node.remove();
  });

  it('on a wide computer says in the panel when a draft needs nothing, and counts 0', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([], draftListRoute({ 66: [] })));
    const node = document.createElement('div');
    document.body.appendChild(node);
    const plan = {
      plan_id: 66,
      start_date: null,
      confirmed: false,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };
    const lines = vi.fn();
    render(<MealPlanner initialPlan={plan} show="plan" panel={node} onDraftShopping={lines} />, { wrapper: createWrapper() });
    expect(await within(node).findByText('This draft needs nothing from the shop.')).toBeInTheDocument();
    await waitFor(() => expect(lines).toHaveBeenLastCalledWith(0));
    node.remove();
  });

  it('counts no draft lines without a panel: the phone has no tab to show them', async () => {
    loginUser();
    const drafts = draftListRoute({ 68: [{ name: 'Eggs', quantity_grams: 200 }] });
    mockedAuthFetch.mockImplementation(sharedServer([], drafts));
    const plan = {
      plan_id: 68,
      start_date: null,
      confirmed: false,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };
    const lines = vi.fn();
    render(<MealPlanner initialPlan={plan} show="plan" onDraftShopping={lines} />, { wrapper: createWrapper() });
    expect(screen.getByText('Egg Scramble')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lines).toHaveBeenLastCalledWith(null);
    expect(lines).not.toHaveBeenCalledWith(1);
    expect(drafts.asked).toEqual([]);
  });

  it('on a wide computer shows the household list in the panel, with or without a confirmed plan', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }]));
    const node = document.createElement('div');
    document.body.appendChild(node);
    // Its own stored list is the one frozen at generation: not shown.
    const plan = {
      plan_id: 67,
      start_date: null,
      confirmed: true,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] }] }],
      shopping_list: [{ name: 'Leeks', quantity_grams: 300 }],
    };
    const lines = vi.fn();
    const { rerender } = render(
      <MealPlanner initialPlan={plan} show="plan" panel={node} onDraftShopping={lines} />, { wrapper: createWrapper() },
    );
    expect(await within(node).findByRole('checkbox', { name: /chickpeas/i })).toBeInTheDocument();
    expect(within(node).getByText('For all planned meals')).toBeInTheDocument();
    expect(within(node).queryByText(/Leeks/)).toBeNull();
    // No draft: the tab keeps its plain name.
    expect(lines).toHaveBeenLastCalledWith(null);

    rerender(<MealPlanner show="all" panel={node} onDraftShopping={lines} />);
    expect(within(node).getByRole('checkbox', { name: /chickpeas/i })).toBeInTheDocument();
    node.remove();
  });

  it('opens a repeated copy as a draft to confirm, not as a confirmed plan', async () => {
    // Repeat hands the planner a copy the server has not confirmed. Seeded as
    // confirmed, it showed Un-confirm for a plan with no meals to cook, and
    // the copy could never be confirmed.
    loginUser();
    mockedAuthFetch.mockImplementation((url: string) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(url === '/config' ? {} : []) } as unknown as Response),
    );
    const shown = vi.fn();
    const copy = {
      plan_id: 64,
      start_date: '2026-12-14',
      confirmed: false,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };
    const user = userEvent.setup();
    render(<MealPlanner initialPlan={copy} onShownPlan={shown} show="plan" />, { wrapper: createWrapper() });

    expect(screen.getByText('Egg Scramble')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /un-confirm/i })).not.toBeInTheDocument();
    // A draft is listed too (B1), so the sidebar marks it.
    expect(shown).toHaveBeenLastCalledWith(64);

    await user.click(screen.getByRole('button', { name: /confirm plan/i }));
    // On the copy's own date, not today: none sent, so the server keeps it.
    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith(
        '/plan/64/confirm',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ start_date: null }) }),
      ),
    );
    expect(await screen.findByRole('button', { name: /un-confirm$/i })).toBeInTheDocument();
    expect(shown).toHaveBeenLastCalledWith(64);
  });

  it('holds Confirm and Un-confirm while a recipe edit is open, so the typed text survives', async () => {
    // Both swap the draft list and Today, which remounts every card; an open
    // editor would come back seeded from the saved recipe.
    loginUser();
    const planResponse = {
      plan_id: 56,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [{ name: 'eggs', quantity_grams: 120 }], steps: ['Whisk'] }] }],
      shopping_list: [],
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/confirm') || url.includes('/meals')) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) } as unknown as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(planResponse) } as unknown as Response);
    });
    const user = userEvent.setup();
    // Confirm goes on to Today, so the planner follows the URL as in App.
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('tab', { name: /plan ahead/i }));
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('Egg Scramble');
    await user.click(screen.getByRole('button', { name: LOCK }));

    // Back to the review with the editor open: the typed name is kept, and
    // Confirm and Regenerate wait for it (both replace the cards).
    await openDraftMeal('Egg Scramble');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const name = screen.getByDisplayValue('Egg Scramble');
    await user.clear(name);
    await user.type(name, 'Egg Royale');
    await backToDraft();
    expect(screen.getByRole('button', { name: /confirm plan/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /regenerate unlocked/i })).toBeDisabled();
    expect(screen.getByText('Save or cancel the recipe you are editing first.')).toBeInTheDocument();

    await openDraftMeal('Egg Scramble');
    expect(screen.getByDisplayValue('Egg Royale')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await backToDraft();
    expect(screen.getByRole('button', { name: /regenerate unlocked/i })).toBeEnabled();
    expect(screen.queryByText('Save or cancel the recipe you are editing first.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /confirm plan/i }));
    const unconfirm = await screen.findByRole('button', { name: /un-confirm$/i });
    expect(unconfirm).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(unconfirm).toBeDisabled();
    expect(screen.getByText('Save or cancel the recipe you are editing first.')).toBeInTheDocument();
  });

  it('lets go of an editor left open when a new plan is generated', async () => {
    // The edited card belongs to the old draft: kept, it would hold the new
    // draft's Confirm and Regenerate with nothing on screen to close it.
    loginUser();
    const planFor = (id: number, meal: string) => ({
      plan_id: id,
      days: [{ meals: [{ name: meal, meal_type: 'breakfast', ingredients: [], steps: ['Cook'] }] }],
      shopping_list: [],
    });
    const plans = [planFor(60, 'First Meal'), planFor(61, 'Second Meal')];
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.startsWith('/plan?days=')) {
        const plan = plans.shift();
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(plan) } as unknown as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) } as unknown as Response);
    });
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('tab', { name: /plan ahead/i }));
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('First Meal');
    await openDraftMeal('First Meal');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await backToDraft();
    expect(screen.getByRole('button', { name: /confirm plan/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Back to the form' }));
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('Second Meal');
    expect(screen.getByRole('button', { name: /confirm plan/i })).toBeEnabled();
    expect(screen.queryByText('Save or cancel the recipe you are editing first.')).not.toBeInTheDocument();
  });

  it.each([
    [402, null],
    [503, 'Error: down'],
  ])('shows its own error for %i only when the paywall does not', async (status, shown) => {
    loginUser();
    let asked = 0;
    mockedAuthFetch.mockImplementation((url: string) => {
      if (!url.startsWith('/plan?days=')) return Promise.resolve(okEmpty());
      asked += 1;
      return Promise.resolve({ ok: false, status, json: () => Promise.resolve({ detail: 'down' }) } as unknown as Response);
    });
    render(<MealPlanner />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /plan ahead/i }));
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await waitFor(() => expect(asked).toBe(1));
    await waitFor(() => expect(screen.getByRole('button', { name: /generate plan/i })).toBeEnabled());
    if (shown) expect(screen.getByRole('alert')).toHaveTextContent(shown);
    else expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends /app/recipe to Today when no confirmed plan is there to show', async () => {
    // A reload drops the open plan; on a phone /app/recipe has no bars, so
    // without this it would be a screen with no way out.
    loginUser();
    mockedAuthFetch.mockImplementation(() => Promise.resolve(okEmpty()));
    window.history.replaceState(null, '', '/app/recipe');
    render(<MealPlanner />, { wrapper: createWrapper() });
    await waitFor(() => expect(window.location.pathname).toBe('/app'));
    window.history.replaceState(null, '', '/');
  });

  it('hides Un-confirm when at least one meal is cooked', async () => {
    loginUser();

    const initialPlan = {
      plan_id: 60,
      start_date: null,
      confirmed: true,
      days: [{ meals: [{ name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };
    const cookedEntry = {
      id: 1, day_index: 1, meal_index: 1, name: 'Egg Scramble',
      meal_type: 'breakfast', cooked_at: new Date().toISOString(), is_favorite: false,
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.includes('/meals')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve([cookedEntry]),
        } as unknown as Response);
      }
      return Promise.resolve(okEmpty());
    });

    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );

    // Wait for meal entries to load — once mealEntries reports a cooked entry,
    // the Un-confirm button must not appear.
    await waitFor(() => {
      expect(screen.getByText('Egg Scramble')).toBeInTheDocument();
    });

    // Give react-query a tick to process the meal entries fetch.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /un-confirm$/i })).not.toBeInTheDocument();
    });
  });

  it('shows Reopen on a finished plan and calls /reopen when clicked', async () => {
    loginUser();

    const initialPlan = {
      plan_id: 70,
      start_date: null,
      confirmed: true,
      finished_at: new Date().toISOString(),
      days: [{ meals: [{ name: 'Stew', meal_type: 'dinner', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/reopen')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      if (url.includes('/meals')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      return Promise.resolve(okEmpty());
    });

    const user = userEvent.setup();
    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );

    // Finished plan: Reopen visible, Un-confirm/Finish hidden.
    expect(screen.getByText('Finished')).toBeInTheDocument();
    const reopenBtn = await screen.findByRole('button', { name: /^reopen$/i });
    expect(screen.queryByRole('button', { name: /un-confirm/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /finish plan/i })).not.toBeInTheDocument();

    await user.click(reopenBtn);

    await waitFor(() => {
      expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/70/reopen', { method: 'POST' });
    });

    // After reopen, the Finished tag goes.
    await waitFor(() => {
      expect(screen.queryByText('Finished')).not.toBeInTheDocument();
    });
  });

  it('surfaces server 409 detail message on reopen failure', async () => {
    loginUser();

    const initialPlan = {
      plan_id: 80,
      start_date: null,
      confirmed: true,
      finished_at: new Date().toISOString(),
      days: [{ meals: [{ name: 'Stew', meal_type: 'dinner', ingredients: [], steps: [] }] }],
      shopping_list: [],
    };

    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/reopen')) {
        return Promise.resolve({
          ok: false, status: 409,
          json: () => Promise.resolve({
            detail: 'Not enough chicken in fridge to reopen this plan: need 300g, have 0g.',
          }),
        } as unknown as Response);
      }
      if (url.includes('/meals')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      return Promise.resolve(okEmpty());
    });

    const user = userEvent.setup();
    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );

    const reopenBtn = await screen.findByRole('button', { name: /^reopen$/i });
    await user.click(reopenBtn);

    // Server `detail` must be propagated, not swallowed into a bare status.
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/not enough chicken/i);
    });

    // Plan stays finished — failure must not flip local state.
    expect(screen.getByText('Finished')).toBeInTheDocument();
  });

  // --- A draft's own shopping list (B9) ---

  const shoppingPlan = {
    plan_id: 123,
    start_date: null,
    days: [
      { meals: [{ name: 'Omelette', meal_type: 'breakfast', ingredients: [], steps: [] }] },
    ],
    // Stored at generation, and no longer shown anywhere.
    shopping_list: [{ name: 'Stale', quantity_grams: 1 }],
  };

  // Log in, generate a draft on New, and open its list with the draft's
  // Shopping button, as on a phone. Each generate answers a new plan id
  // (123, 124, ...); the server works out each one's list from `lists`.
  async function openDraftList() {
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead' });
    let nextId = 123;
    const drafts = draftListRoute({
      123: [{ name: 'Kohlrabi', quantity_grams: 200 }, { name: 'Bulgur', quantity_grams: 500 }],
      124: [{ name: 'Quinoa', quantity_grams: 80 }],
    });
    const shared = sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }], drafts);
    const ok = (body: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith('/plan?')) return ok({ ...shoppingPlan, plan_id: nextId++, confirmed: false });
      const regenerate = /^\/plan\/(\d+)\/regenerate$/.exec(url);
      if (regenerate) return ok({ ...shoppingPlan, plan_id: Number(regenerate[1]), confirmed: false });
      if (url.endsWith('/confirm')) return Promise.resolve(okEmpty());
      return shared(url, init);
    });
    window.history.replaceState(null, '', '/app/new');
    const user = userEvent.setup();
    render(<AppPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByRole('button', { name: /confirm plan/i });
    await user.click(screen.getByRole('button', { name: 'Shopping' }));
    await screen.findByText('Kohlrabi');
    return { user, drafts };
  }

  it("opens a draft's own list from its Shopping button: what confirming it would add", async () => {
    const { drafts } = await openDraftList();
    expect(window.location.pathname).toBe('/app/shopping');
    expect(drafts.asked).toEqual([123]);
    expect(screen.getByText('Bulgur')).toBeVisible();
    // Nothing of it is bought yet: no boxes, no basket.
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/in the basket/)).not.toBeInTheDocument();
    // Neither the list stored at generation nor the household's.
    expect(screen.queryByText('Stale')).not.toBeInTheDocument();
    expect(screen.queryByText('Chickpeas')).not.toBeInTheDocument();
    // The list has the screen to itself.
    expect(screen.getByText('Omelette')).not.toBeVisible();
  });

  it('Copy writes the shopping list to the clipboard and confirms', async () => {
    const { user } = await openDraftList();

    // userEvent.setup() installs its OWN navigator.clipboard stub, so our spy
    // must be defined AFTER render (inside openDraftList) to win.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    const copyBtn = screen.getByRole('button', { name: /copy shopping list/i });
    expect(copyBtn).toHaveTextContent(/^Copy$/);
    await user.click(copyBtn);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toBe('Kohlrabi: 200 g\nBulgur: 500 g');
    // Label flips to the copied affordance once the clipboard promise resolves.
    await waitFor(() => expect(copyBtn).toHaveTextContent(/Copied/));
  });

  it('does not render Share when the Web Share API is unavailable', async () => {
    Reflect.deleteProperty(navigator, 'share');
    await openDraftList();
    expect(screen.getByRole('button', { name: /copy shopping list/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /share shopping list/i })).not.toBeInTheDocument();
  });

  it('renders Share and invokes navigator.share when supported', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    const { user } = await openDraftList();
    await user.click(screen.getByRole('button', { name: /share shopping list/i }));
    expect(share).toHaveBeenCalledTimes(1);
    expect(share.mock.calls[0][0]).toEqual({ title: 'Shopping List', text: 'Kohlrabi: 200 g\nBulgur: 500 g' });
  });

  it("dates a draft's list by the form, as the draft is", async () => {
    // The server echoes the date the draft was generated with; until Confirm
    // saves a new one, the form's date is the draft's.
    await openDraftList();
    const date = screen.getByLabelText('Start date');
    fireEvent.change(date, { target: { value: '2026-12-24' } });
    expect(screen.getByText('For the draft from Dec 24, 2026')).toBeInTheDocument();
    fireEvent.change(date, { target: { value: '' } });
    expect(screen.getByText('For this draft')).toBeInTheDocument();
  });

  it("reads a regenerated draft's list again, never the old one under the new meals", async () => {
    const { user, drafts } = await openDraftList();
    act(() => navigate('new'));
    // The new meals need other food: the server's answer changes with them.
    drafts.lists[123] = [{ name: 'Tahini', quantity_grams: 30 }];
    await user.click(screen.getByRole('button', { name: LOCK }));
    await user.click(screen.getByRole('button', { name: /regenerate unlocked/i }));
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/123/regenerate', expect.anything()));

    await user.click(await screen.findByRole('button', { name: 'Shopping' }));
    // Within the list's 30 s freshness: only the reset makes it read again.
    expect(await screen.findByText('Tahini')).toBeInTheDocument();
    expect(screen.queryByText('Kohlrabi')).not.toBeInTheDocument();
  });

  it("shows a new draft its own list", async () => {
    const { user, drafts } = await openDraftList();
    act(() => navigate('new'));
    await user.click(screen.getByRole('button', { name: 'Back to the form' }));
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await user.click(await screen.findByRole('button', { name: 'Shopping' }));
    expect(await screen.findByText('Quinoa')).toBeInTheDocument();
    expect(screen.queryByText('Kohlrabi')).not.toBeInTheDocument();
    expect(drafts.asked).toEqual([123, 124]);
  });

  it("swaps the draft's list for the household's once it is confirmed", async () => {
    const { user } = await openDraftList();
    act(() => navigate('new'));
    await user.click(screen.getByRole('button', { name: /confirm plan/i }));
    await waitFor(() => expect(window.location.pathname).toBe('/app'));
    // A confirmed plan's day has no Shopping button: the tab bar has one.
    expect(screen.queryByRole('button', { name: 'Shopping' })).not.toBeInTheDocument();

    act(() => navigate('shopping'));
    expect(await screen.findByRole('checkbox', { name: /chickpeas/i })).toBeVisible();
    expect(screen.getByText('For all planned meals')).toBeVisible();
    expect(screen.queryByText('Kohlrabi')).not.toBeInTheDocument();
  });

  it("explains what a draft's list is, beside its heading", async () => {
    const { user } = await openDraftList();
    await user.click(screen.getByRole('button', { name: 'About the shopping list' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/What confirming this draft would add to the shared shopping list/);
    // The heading keeps its own text: the hint sits beside it, not inside it.
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeInTheDocument();
  });
});

describe('MealPlanner info hints (U-9)', () => {
  // Each hint renders only in the plan state where its claim holds, so every
  // test checks the wrong state too: a hint that leaks into it is a false
  // statement on screen.
  const meal = { name: 'Egg Scramble', meal_type: 'breakfast', ingredients: [], steps: [] };

  function mockPlanEndpoints(plan: unknown) {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/confirm') || url.includes('/meals')) {
        return Promise.resolve({
          ok: true, status: 200, json: () => Promise.resolve([]),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true, status: 200, json: () => Promise.resolve(plan),
      } as unknown as Response);
    });
  }

  it('explains Confirm and regeneration while unconfirmed, and neither once confirmed', async () => {
    loginUser();
    mockPlanEndpoints({ plan_id: 91, days: [{ meals: [meal] }], shopping_list: [] });
    const user = userEvent.setup();
    // Confirm goes on to Today, so the planner follows the URL as in App.
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('tab', { name: /plan ahead/i }));
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('Egg Scramble');

    await user.click(screen.getByRole('button', { name: 'About confirming' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/only set aside for its meals\. It is taken out when you mark a meal as cooked/i);
    await user.click(screen.getByRole('button', { name: 'About locking and regenerating' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/this plan's original choices/i);
    // An empty shopping list renders no card, so no hint for it either.
    expect(screen.queryByRole('button', { name: 'About the shopping list' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /confirm plan/i }));
    // Finish no longer carries a hint: its screen says what it does (B7).
    await screen.findByRole('button', { name: /finish plan/i });
    expect(screen.queryByRole('button', { name: 'About confirming' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'About locking and regenerating' }),
    ).not.toBeInTheDocument();
  });

  it('shows no Confirm hint on a finished plan', async () => {
    loginUser();
    mockPlanEndpoints({});
    render(
      <MealPlanner
        show="plan"
        initialPlan={{
          plan_id: 92, start_date: null, confirmed: true, finished_at: new Date().toISOString(),
          days: [{ meals: [meal] }], shopping_list: [],
        }}
      />,
      { wrapper: createWrapper() },
    );
    await screen.findByRole('button', { name: /^reopen$/i });
    expect(screen.queryByRole('button', { name: 'About confirming' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'About locking and regenerating' }),
    ).not.toBeInTheDocument();
  });

  it('hints that the avoid list is not checked, from outside the field label', async () => {
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead', avoidIngredients: '' });
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    // Bound by htmlFor, so the label still names exactly one control: the chip
    // input, not the hint button next to it.
    expect(screen.getByLabelText('Ingredients to avoid')).toBe(
      screen.getByPlaceholderText(/to avoid and press enter/i),
    );
    await user.click(screen.getByRole('button', { name: 'About the avoid list' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/nothing checks the recipe afterwards/i);
  });
});

// B7 replaced the post-finish ExpiredReviewDialog with ONE finish screen
// (FinishPlan). Its tests moved with the behaviour:
// - what to ask, and when (waste pref off, nothing past date, only past-date
//   items, Keep only for best-before) is FinishPlan.test.tsx against the
//   server's preview; which items are past date is the server's call now
//   (backend tests/test_finish_screen.py::TestPreview);
// - binning, keeping (+7 days) and logging both reasons happen server-side in
//   the finish's own transaction (test_finish_screen.py::TestFinishWithAnswers),
//   so the client's fridge PUT, its version token and the renumbered-reload
//   refusal no longer exist to test: answers name a bucket by name and date,
//   which a renumbering cannot move. What stays here is the wiring: the menu
//   opens the screen, only the screen finishes, the waste preference reaches
//   it, and a finish made elsewhere reaches the open plan.
describe('MealPlanner — the finish screen', () => {
  const PLAN_ID = 900;

  const initialPlan = {
    plan_id: PLAN_ID,
    start_date: null,
    confirmed: true,
    days: [{ meals: [{ name: 'Stew', meal_type: 'dinner', ingredients: [], steps: [] }] }],
    shopping_list: [],
  };
  const summary = {
    id: PLAN_ID, start_date: null, created_at: new Date().toISOString(), days: 1,
    meals_per_day: 1, people_count: 2, status: 'active' as const, total_meals: 1, meals_to_cook: 1,
    cooked_meals: 0, finished_at: null,
  };

  const EXPIRED = {
    name: 'Yogurt', quantity_grams: 500,
    need_to_use: true, expiration_date: addDaysISO(todayISO(), -4),
    date_kind: 'best_before' as const,
  };

  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    mockedRecordWaste.mockReset();
    mockedFetchProfile.mockReset();
    // `mock.calls` accumulates across tests; the "nothing was sent" checks
    // below must see only this test's calls.
    mockedAuthFetch.mockClear();
  });

  const json = (body: unknown) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);

  function routeFetch(list: () => object[] = () => [summary]) {
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/plan') return json(list());
      if (url.startsWith(`/plan/${PLAN_ID}/finish/preview`)) return json({ returned_meals: 1, past_date: [EXPIRED], fridge_version: '1:5' });
      if (url === `/plan/${PLAN_ID}/finish`) {
        return json({ status: 'finished', finished_at: new Date().toISOString(), returned_meals: 1 });
      }
      if (url.includes('/meals') || url === '/fridge') return json([]);
      return Promise.resolve(okEmpty());
    });
  }

  function setProfile(wasteTracking: boolean) {
    mockedFetchProfile.mockResolvedValue({
      id: 1, email: 'test@test.com', country: null, language: 'English',
      measurement_system: 'metric', variability: 'traditional', include_spices: true,
      track_snacks: true, show_pieces: false, need_to_use_enabled: true,
      onboarding_completed: true, is_admin: false, default_day_layout: null,
      waste_tracking_enabled: wasteTracking,
    });
  }

  const finishCalls = () =>
    mockedAuthFetch.mock.calls.filter((args) => args[0] === `/plan/${PLAN_ID}/finish`);

  it('offers on New, in both modes, to finish a plan that is over with meals not cooked', async () => {
    loginUser();
    setProfile(false);
    onTestFinished(() => void usePreferencesStore.setState({ mode: 'plan_ahead' })); // remembered across tests
    const over = { ...summary, start_date: addDaysISO(todayISO(), -3), total_meals: 2, meals_to_cook: 2, cooked_meals: 1 };
    let list: object[] = [over, { ...over, id: 901, start_date: addDaysISO(todayISO(), -9), cooked_meals: 2 }];
    routeFetch(() => list);
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });

    expect(await screen.findByText(/has ended\. 1 of 2 cooked/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Cook Now' }));
    expect(screen.getByText(/Food leaves your fridge list only when/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Finish' }));
    const dialog = await screen.findByRole('dialog', { name: 'Finish Plan' });
    list = [{ ...over, status: 'finished', finished_at: new Date().toISOString() }, list[1]];
    await user.click(within(dialog).getByRole('button', { name: 'Finish Plan' }));
    // The older one was cooked whole: it holds nothing, so nothing is said.
    await waitFor(() => expect(screen.queryByText(/has ended/)).not.toBeInTheDocument());
    expect(finishCalls()).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Cook Now' })).toHaveFocus());
  });

  it("Today's Finish opens the screen, and only the screen finishes", async () => {
    loginUser();
    setProfile(false);
    routeFetch();
    const user = userEvent.setup();
    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );

    await user.click(await screen.findByRole('button', { name: /finish plan/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Finish Plan' });
    expect(within(dialog).getByRole('heading', { name: 'What happens' })).toBeInTheDocument();
    // Opening it is not finishing: the old menu item finished on the spot.
    expect(finishCalls()).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Finish Plan' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(finishCalls()).toHaveLength(1);
    expect(JSON.parse(finishCalls()[0][1].body)).toEqual({ today: todayISO(), past_date: [] });
    expect(screen.getByText('Finished')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^reopen$/i })).toBeInTheDocument();
    // The client writes neither the fridge nor the waste log of its own:
    // answers ride on the finish.
    expect(mockedAuthFetch.mock.calls.some((args) => args[0] === '/fridge' && args[1]?.method === 'PUT')).toBe(false);
    expect(mockedRecordWaste).not.toHaveBeenCalled();
  });

  it("keeps Finish Plan out of the ⋯ menu, as its own prominent button", async () => {
    loginUser();
    setProfile(false);
    routeFetch();
    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );

    const finishButton = await screen.findByRole('button', { name: /finish plan/i });
    // Too significant an action to bury: it must not live inside the ⋯ menu.
    const menu = screen.getByLabelText('Plan actions').closest('details')!;
    expect(within(menu).queryByRole('button', { name: /finish plan/i })).not.toBeInTheDocument();
    expect(finishButton.closest('details')).toBeNull();
  });

  it('asks about food past its date only with the waste preference on', async () => {
    loginUser();
    setProfile(true);
    routeFetch();
    const user = userEvent.setup();
    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );
    await user.click(await screen.findByRole('button', { name: /finish plan/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Finish Plan' });
    expect(await within(dialog).findByText('Yogurt')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /^Keep/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Finish Plan' }));

    await waitFor(() => expect(finishCalls()).toHaveLength(1));
    expect(JSON.parse(finishCalls()[0][1].body)).toEqual({
      today: todayISO(),
      fridge_version: '1:5',
      past_date: [{
        name: 'Yogurt', expiration_date: EXPIRED.expiration_date, quantity_grams: EXPIRED.quantity_grams,
        date_kind: EXPIRED.date_kind, choice: 'still_fine',
      }],
    });
  });

  it('does not ask with the waste preference off', async () => {
    loginUser();
    setProfile(false);
    routeFetch();
    const user = userEvent.setup();
    render(
      <MealPlanner show="plan" initialPlan={initialPlan} />,
      { wrapper: createWrapper() },
    );
    await user.click(await screen.findByRole('button', { name: /finish plan/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Finish Plan' });
    await within(dialog).findByText(/for 1 uncooked meal stays in the fridge/);
    expect(within(dialog).queryByText('Yogurt')).not.toBeInTheDocument();
  });

  it('a finish made elsewhere (the plan list) finishes the open plan too', async () => {
    // Every screen stays mounted, so the plan list can finish the plan Today
    // shows. Without this Today kept offering Cook and Edit on a finished
    // plan, each a 409.
    loginUser();
    setProfile(false);
    routeFetch();
    function Elsewhere() {
      const finish = useFinishPlan();
      return (
        <button type="button" onClick={() => finish.mutate({ planId: PLAN_ID })}>
          finish elsewhere
        </button>
      );
    }
    const user = userEvent.setup();
    render(
      <>
        <MealPlanner show="plan" initialPlan={initialPlan} />
        <Elsewhere />
      </>,
      { wrapper: createWrapper() },
    );
    await screen.findByRole('button', { name: /finish plan/i });
    expect(screen.queryByText('Finished')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'finish elsewhere' }));

    expect(await screen.findByText('Finished')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^reopen$/i })).toBeInTheDocument();
  });
});

describe('MealPlanner: the plan on screen is the one on the server', () => {
  // The planner holds the plan it opened, stays mounted, and its partner and
  // the other screens change the same plan. It used to go on showing the copy.
  const ID = 900;
  const today = todayISO();
  const stew = { name: 'Stew', meal_type: 'dinner', ingredients: [], steps: ['Stir.'] };
  const plan = (over: Record<string, unknown> = {}) => ({
    plan_id: ID, start_date: today, confirmed: true, content_version: undefined as string | undefined,
    days: [{ meals: [stew] }], shopping_list: [], ...over,
  });
  const summary = (over: Record<string, unknown> = {}) => ({
    id: ID, start_date: today, created_at: new Date().toISOString(), days: 1, meals_per_day: 1, people_count: 2,
    status: 'active' as const, total_meals: 1, meals_to_cook: 1, cooked_meals: 0, finished_at: null, ...over,
  });
  type Summary = ReturnType<typeof summary>;

  /** GET /plan and /plan/{id} answer what `server` holds: a missing plan 404s.
   *  Both say when it was finished, as the list here has it. */
  function serve(plans: ReturnType<typeof plan>[], list: Summary[] = plans.length ? [summary()] : []) {
    // `generate` answers POST /plan; a test sets it to hold or to fail it.
    const server = { plans, list, reads: 0, short: false, generate: () => Promise.resolve(answer(200, plans[0])) };
    const answer = (status: number, body: unknown) =>
      ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as unknown as Response;
    mockedAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/plan') return answer(200, server.list);
      if (url.startsWith('/plan?days=')) return server.generate();
      const one = /^\/plan\/(\d+)$/.exec(url);
      if (one && init?.method === 'DELETE') {
        server.plans = [];
        server.list = [];
        return answer(204, null);
      }
      if (one && init?.method === 'PATCH') return answer(200, {});
      if (one) {
        server.reads += 1;
        const found = server.plans.find((p) => p.plan_id === Number(one[1]));
        const { finished_at = null } = server.list.find((p) => p.id === found?.plan_id) ?? {};
        return found ? answer(200, { ...found, finished_at }) : answer(404, { detail: 'Plan not found' });
      }
      if (url.endsWith('/regenerate')) return answer(200, server.plans[0]);
      if (url.endsWith('/meals')) {
        // An un-confirm deletes the entries.
        if (server.plans.length === 0) return answer(404, { detail: 'Plan not found' });
        return answer(200, server.plans[0].confirmed
          ? [{ id: 1, day_index: 1, meal_index: 1, name: 'Stew', meal_type: 'dinner', cooked_at: null }] : []);
      }
      if (url.includes('/finish/preview')) return answer(200, { returned_meals: 1, past_date: [], fridge_version: '1:1' });
      if (url.endsWith('/finish')) {
        const finished_at = new Date().toISOString();
        server.list = [summary({ status: 'finished', finished_at })];
        return answer(200, { status: 'finished', finished_at, returned_meals: 1 });
      }
      if (url.endsWith('/reopen')) {
        if (server.short) return answer(409, { detail: 'Not enough rice.' });
        server.list = [summary()];
        return answer(200, {});
      }
      if (url.startsWith('/shopping')) return answer(200, { items: [], ticked: [] });
      return answer(200, url === '/config' ? {} : []);
    });
    return server;
  }

  /** Coming back to the page: TanStack refetches what is older than 30 s. */
  const comeBackLater = () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
  };

  function Calendar() {
    const move = useReschedulePlan();
    const remove = useDeletePlan();
    const finish = useFinishPlan();
    const timers = useOptionalCookTimerActions();
    return (
      <>
        <button type="button" onClick={() => timers?.start(600, 'Soup', 'cookmode:9001:0:0')}>timer elsewhere</button>
        <button type="button" onClick={() => finish.mutate({ planId: ID })}>finish elsewhere</button>
        <button type="button" onClick={() => move.mutate({ planId: ID, startDate: '2027-01-08' })}>move</button>
        <button type="button" onClick={() => remove.mutate(ID)}>delete</button>
      </>
    );
  }
  const show = (props: Partial<ComponentProps<typeof MealPlanner>> = {}) => {
    let now = props;
    const screenWith = (over: Partial<ComponentProps<typeof MealPlanner>>) => {
      now = { ...now, ...over };
      return (
        <CookTimerProvider>
          <MealPlanner show="plan" empty={<p>NO_PLAN</p>} {...now} />
          <Calendar />
          <FloatingTimers />
        </CookTimerProvider>
      );
    };
    const { rerender } = render(screenWith({}), { wrapper: createWrapper() });
    // To another screen: the planner stays mounted.
    return {
      turnTo: (view: 'all' | 'plan') => rerender(screenWith({ show: view })),
      // What App hands over: a plan opened again, or (null) a tap on Today.
      ask: (planId: number | null, again = false) => rerender(screenWith({ asked: { planId, again } })),
    };
  };

  beforeEach(() => {
    loginUser();
    localStorage.setItem('mealbot_onboarding', 'true');
    window.history.replaceState(null, '', '/app');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem('mealbot_onboarding');
  });

  it('moves with the plan when the calendar gives it another date', async () => {
    serve([plan()]);
    show({ initialPlan: plan() });
    expect(screen.getByRole('heading', { name: dayTitleLabel(today, 0, 'en')! })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'move' }));
    expect(await screen.findByRole('heading', { name: dayTitleLabel('2027-01-08', 0, 'en')! })).toBeVisible();
  });

  it('keeps a move made while an older read of the plan is still out', async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    let land: (() => void) | null = null;
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) =>
      url === `/plan/${ID}` && !init?.method
        ? new Promise((resolve) => { land = () => resolve(answers(url)); })
        : answers(url, init));
    comeBackLater();
    await waitFor(() => expect(land).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'move' }));
    await screen.findByRole('heading', { name: dayTitleLabel('2027-01-08', 0, 'en')! });
    expect(server.plans[0].start_date).toBe(today);
    await act(async () => {
      land!();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByRole('heading', { name: dayTitleLabel('2027-01-08', 0, 'en')! })).toBeVisible();
  });

  it("shows a partner's edit when the user comes back to the page", async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    // Opening it read nothing twice: the copy it was given is fresh.
    await screen.findByText('Stew');
    expect(server.reads).toBe(0);
    server.plans = [plan({ days: [{ meals: [{ ...stew, name: 'Stew with leeks' }] }] })];
    comeBackLater();
    expect(await screen.findByText('Stew with leeks')).toBeVisible();
  });

  it.each([
    ['the first of two days', { start: 0, days: 2 }, [null, null], false],
    ['before it starts', { start: 3, days: 1 }, [null], false],
    ['the first day, all cooked', { start: 0, days: 2 }, ['x', 'x'], true],
    ['the last of two days', { start: -1, days: 2 }, [null, null], true],
    ['the only day', { start: 0, days: 1 }, [null], true],
    ['over', { start: -5, days: 2 }, [null, null], true],
  ])('Finish Plan is the green one only when it is due: %s', async (_, { start, days }, cooked, green) => {
    const shown = plan({ start_date: addDaysISO(today, start), days: Array.from({ length: days }, () => ({ meals: [stew] })) });
    serve([shown], [summary({ start_date: shown.start_date, days })]);
    const inner = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    const entries = cooked.map((at, i) => ({
      id: i + 1, day_index: i + 1, meal_index: 1, name: 'Stew', meal_type: 'dinner', cooked_at: at && new Date().toISOString(), is_favorite: false,
    }));
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => url === `/plan/${ID}/meals`
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(entries) } as unknown as Response) : inner(url, init));
    show({ initialPlan: shown });
    await screen.findByRole('button', { name: 'Cooked' });  // there once the meals are read
    expect(screen.getByRole('button', { name: /finish plan/i })).toHaveClass(green ? ui.primary : ui.secondary);
  });

  it("finishes with a partner's finish", async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    await screen.findByRole('button', { name: /finish plan/i });
    server.list = [summary({ status: 'finished', finished_at: new Date().toISOString() })];
    comeBackLater();
    expect(await screen.findByText('Finished')).toBeInTheDocument();
  });

  it('hears of a finish made elsewhere from the plan list, with the page in view all along', async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    const finish = await screen.findByRole('button', { name: /finish plan/i });
    server.list = [summary({ status: 'finished', finished_at: new Date().toISOString() })];
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    // Opening the finish screen reads the list again; it closes by itself.
    await userEvent.click(finish);
    expect(await screen.findByText('Finished')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /finish plan/i })).not.toBeInTheDocument();
  });

  // Today's Cooked button did nothing at all when the server refused it: a
  // plan the partner had deleted, a phone offline in the kitchen.
  describe('a tap on Cooked that fails', () => {
    function refuse(status: number, end: string) {
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith(end)
        ? Promise.resolve({ ok: false, status, json: () => Promise.resolve({ detail: 'no' }) } as unknown as Response)
        : answers(url, init));
    }
    const cooked = () => screen.findByRole('button', { name: 'Cooked' });

    it('lets go of a plan that is gone, without a reload', async () => {
      const server = serve([plan()]);
      refuse(404, '/cook');
      show({ initialPlan: plan() });
      const button = await cooked();
      server.plans = [];
      server.list = [];
      await userEvent.click(button);
      expect(await screen.findByText('NO_PLAN')).toBeVisible();
    });

    it('says so under that meal only, and not after it was cooked from another phone', async () => {
      const two = plan({ days: [{ meals: [{ ...stew, meal_type: 'main_course' }, { ...stew, name: 'Borscht', meal_type: 'soup' }] }] });
      serve([two]);
      const entries = [1, 2].map((id) => (
        { id, day_index: 1, meal_index: id, name: id === 1 ? stew.name : 'Borscht', meal_type: 'dinner', cooked_at: null as string | null }));
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith('/meals')
        ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([...entries]) } as unknown as Response)
        : answers(url, init));
      refuse(500, 'cook');
      show({ initialPlan: two });
      await userEvent.click(await cooked());
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("Couldn't mark as cooked");
      expect(alert.closest('article')).toHaveTextContent('Stew');
      await userEvent.click(screen.getByRole('button', { name: /^soup/i }));
      expect(await screen.findByRole('heading', { name: 'Borscht' })).toBeVisible();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      entries[0] = { ...entries[0], cooked_at: new Date().toISOString() };
      comeBackLater();
      await userEvent.click(screen.getByRole('button', { name: /^main course/i }));
      await waitFor(async () => expect(await cooked()).toHaveAttribute('aria-pressed', 'true'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await userEvent.click(await cooked());
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't mark as not cooked");
    });

    it('says when the heart was not saved, until it is dismissed or saved', async () => {
      serve([plan()]);
      const entry = { id: 1, day_index: 1, meal_index: 1, name: plan().days[0].meals[0].name, meal_type: 'dinner', cooked_at: null, is_favorite: false };
      let saved = false;
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
      mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) =>
        url.endsWith('/meals') ? json([{ ...entry, is_favorite: saved }])
          : url.endsWith('/favorite') ? (saved ? json(entry) : Promise.reject(new TypeError('No connection')))
            : answers(url, init));
      show({ initialPlan: plan() });

      await userEvent.click(await screen.findByRole('switch', { name: /cookbook/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save to your cookbook");
      await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('switch', { name: /cookbook/i }));
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      saved = true;
      await userEvent.click(screen.getByRole('switch', { name: /cookbook/i }));
      await waitFor(() => expect(screen.getByRole('switch', { name: /cookbook/i })).toBeChecked());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      saved = false;
      await userEvent.click(screen.getByRole('switch', { name: /cookbook/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't remove from your cookbook");
    });
  });

  it('un-confirmed, keeps its own date, not the one picked on New for the next plan', async () => {
    serve([plan()]);
    const { turnTo } = show({ show: 'all', initialPlan: plan() });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2027-02-01' } });
    turnTo('plan');
    await userEvent.click(await screen.findByRole('button', { name: /un-confirm$/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith(
      `/plan/${ID}/confirm`, expect.objectContaining({ body: JSON.stringify({ start_date: null }) })));
  });

  describe('confirming a draft whose date was changed on another screen', () => {
    const inAWeek = addDaysISO(today, 7);
    const moved = addDaysISO(today, 10);
    const draft = plan({ start_date: inAWeek, confirmed: false });
    const dateSent = () => mockedAuthFetch.mock.calls
      .filter(([url]) => url === `/plan/${ID}/confirm`)
      .map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { start_date: string | null }).start_date);
    /** The server as it is for /confirm: no date sent keeps the plan's own. */
    function confirmable(server: ReturnType<typeof serve>) {
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === `/plan/${ID}/confirm`) {
          const [held] = server.plans;
          const sent = (JSON.parse(init!.body as string) as { start_date: string | null }).start_date;
          const start_date = sent ?? held.start_date;
          server.plans = [{ ...held, confirmed: true, start_date }];
          server.list = [summary({ status: 'planned', start_date })];
        }
        // No answer comes in the same millisecond as the last, as over a network.
        await new Promise((resolve) => setTimeout(resolve, 2));
        return answers(url, init);
      });
    }

    it('keeps that date when this screen never touched it, and shows it', async () => {
      const server = serve([draft]);
      confirmable(server);
      show({ initialPlan: draft });
      server.plans = [{ ...draft, start_date: moved }];
      await userEvent.click(await screen.findByRole('button', { name: /^confirm/i }));
      expect(await screen.findByRole('heading', { name: dayTitleLabel(moved, 0, 'en')! })).toBeVisible();
      expect(dateSent()).toEqual([null]);
    });

    it('takes the date picked on this one, the last choice made', async () => {
      const server = serve([draft]);
      confirmable(server);
      const { turnTo } = show({ show: 'all', initialPlan: draft });
      fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2027-02-01' } });
      server.plans = [{ ...draft, start_date: moved }];
      turnTo('plan');
      await userEvent.click(await screen.findByRole('button', { name: /^confirm/i }));
      expect(await screen.findByRole('heading', { name: dayTitleLabel('2027-02-01', 0, 'en')! })).toBeVisible();
      expect(dateSent()).toEqual(['2027-02-01']);
    });

    it.each([
      // The date asked for a new plan is that plan's own from then on.
      ['picked for it on New', '2027-02-01', { start_date: '2027-02-01' }, null],
      // Nothing to move: the date on screen is the one to take.
      ['of today, shown for a plan without one', null, { start_date: null }, today],
      ['cleared on New', '', { start_date: null }, null],
    ])('sends no date it was given before it was a draft: %s', async (_, picked, over, sent) => {
      const made = plan({ ...over, confirmed: false });
      const server = serve([made], []);
      confirmable(server);
      show({ show: 'all' });
      if (picked !== null) fireEvent.change(screen.getByLabelText('Start date'), { target: { value: picked } });
      await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
      await userEvent.click(await screen.findByRole('button', { name: /^confirm/i }));
      await waitFor(() => expect(dateSent()).toEqual([sent]));
    });
  });

  // A screen left open is behind: a partner, or this person's other device,
  // changed the plan. The server refuses (409), and says so in `detail`.
  const CHANGED = 'This plan changed in the meantime, so nothing was saved.';
  const curry = { ...stew, name: 'Curry' };
  const bodiesOf = (end: string) => mockedAuthFetch.mock.calls
    .filter(([url]) => String(url).endsWith(end))
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));

  /** The server refuses `end` while the version sent is not the one it holds. */
  function refuseOldVersions(server: ReturnType<typeof serve>, end: string) {
    const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => {
      return url.endsWith(end) && JSON.parse(init!.body as string).content_version !== server.plans[0].content_version
        ? Promise.resolve({ ok: false, status: 409, json: () => Promise.resolve({ detail: CHANGED }) } as unknown as Response)
        : answers(url, init);
    });
  }

  it.each([
    ['/confirm', /^confirm/i],
    ['/regenerate', /regenerate/i],
  ])('a plan changed elsewhere: %s is refused, and the plan on screen is the new one', async (end, button) => {
    const draft = plan({ confirmed: false, content_version: 'v1' });
    const server = serve([draft], [summary({ status: 'draft' })]);
    refuseOldVersions(server, end);
    show({ initialPlan: draft });
    await userEvent.click(await screen.findByRole('button', { name: LOCK }));
    server.plans = [plan({ confirmed: false, content_version: 'v2', days: [{ meals: [curry] }] })];

    await userEvent.click(screen.getByRole('button', { name: button }));

    expect(await screen.findByText(CHANGED)).toBeVisible();
    expect((await screen.findAllByText('Curry'))[0]).toBeVisible();
    expect(screen.queryByText('Stew')).not.toBeInTheDocument();
    // Still a draft, and nothing was sent again behind the person's back.
    expect(screen.getByRole('button', { name: /^confirm/i })).toBeEnabled();
    expect(bodiesOf(end).map((b) => b.content_version)).toEqual(['v1']);

    // Pressed again, it says the version that is on screen now.
    await userEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(bodiesOf(end).map((b) => b.content_version)).toEqual(['v1', 'v2']));
    await waitFor(() => expect(screen.queryByText(CHANGED)).not.toBeInTheDocument());
  });

  it.each([
    ['/confirm', 7, /^confirm/i, 'Soup'],
    ['/regenerate', 7, /regenerate/i, 'Soup'],
    ['/confirm', 0, /^confirm/i, 'Curry'],
  ])('a plan changed and confirmed elsewhere: %s, %i days ahead, says so on that plan until a tap on Today', async (end, ahead, button, then) => {
    // The refusal is what tells the person that the plan now on screen as
    // confirmed is not the one they pressed the button on.
    const dated = { start_date: addDaysISO(today, ahead) };
    const draft = plan({ confirmed: false, content_version: 'v1', ...dated });
    const running = plan({ plan_id: 901, days: [{ meals: [{ ...stew, name: 'Soup' }] }] });
    const server = serve([draft, running], [summary({ status: 'draft', ...dated }), summary({ id: 901 })]);
    refuseOldVersions(server, end);
    const { ask } = show({ initialPlan: draft });
    ask(null);
    await userEvent.click(await screen.findByRole('button', { name: LOCK }));
    server.plans = [plan({ content_version: 'v2', days: [{ meals: [curry] }], ...dated }), running];
    server.list = [summary(dated), summary({ id: 901 })];

    await userEvent.click(screen.getByRole('button', { name: button }));

    expect((await screen.findAllByText('Curry'))[0]).toBeVisible();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(screen.getByText('Curry')).toBeVisible();
    expect(screen.getByText(CHANGED)).toBeVisible();
    expect(screen.queryByText('Soup')).not.toBeInTheDocument();

    ask(null);
    expect(await screen.findByText(then)).toBeVisible();
    expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
  });

  describe("something's missing in a meal", () => {
    const kari = { name: 'Kari', meal_type: 'dinner', ingredients: [{ name: 'limetka', quantity_grams: 65 }], steps: ['Stir.'] };
    const rewritten = { ...kari, ingredients: [{ name: 'citron', quantity_grams: 60 }] };
    const entry = { id: 5, day_index: 1, meal_index: 1, name: 'Kari', meal_type: 'dinner', cooked_at: null, is_favorite: true };

    async function change() {
      const shown = plan({ days: [{ meals: [kari] }] });
      serve([shown], [summary()]);
      const inner = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation((async (url: string, init?: RequestInit) =>
        url === `/plan/${ID}/meals`
          ? ({ ok: true, status: 200, json: () => Promise.resolve([entry]) } as unknown as Response)
          : inner(url, init)));
      vi.mocked(missingFromMeal).mockResolvedValue({
        answers: [{ missing: 'limetka', have_grams: null, solution: 'replace', use: 'citron', use_grams: 60, at_home: false, on_fridge_list: false, note: '' }],
        recipe: { ...rewritten, name: 'Kari s citronem' }, also_added: [], makes_less: false, suggestion_id: 9,
      });
      show({ initialPlan: shown });
      await userEvent.click(await screen.findByRole('button', { name: "Something's missing" }));
      await userEvent.click(screen.getByRole('checkbox', { name: /^limetka/ }));
      await userEvent.click(screen.getByRole('button', { name: 'What can I do?' }));
      expect(await screen.findByText(/in your cookbook, so it changes there too/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Change the recipe' }));
    }

    beforeEach(() => mockedUpdateMeal.mockReset());

    it('saves the rewritten recipe over the one that was asked about', async () => {
      mockedUpdateMeal.mockResolvedValue({ ...rewritten, name: 'Kari s citronem' });
      await change();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(vi.mocked(missingFromMeal)).toHaveBeenCalledWith(ID, 0, 0, { missing: ['limetka'], have: {}, pieces: {}, meal_entry_id: 5 });
      expect(mockedUpdateMeal.mock.calls[0].slice(1, 4)).toEqual([0, 0, {
        name: 'Kari s citronem', ingredients: rewritten.ingredients, steps: ['Stir.'], total_time_minutes: undefined,
        seen: kari, suggestion_id: 9, meal_entry_id: 5,
      }]);
    });

    it('stays open and says so when the meal changed on another phone', async () => {
      mockedUpdateMeal.mockRejectedValueOnce(new ConflictError('This meal changed in the meantime.'));
      await change();
      expect(await screen.findByText(/This meal or its plan has changed in the meantime/)).toBeVisible();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  describe('a meal edited on two screens', () => {
    const MEAL_CHANGED = 'This meal changed in the meantime.';
    const draft = plan({ confirmed: false, content_version: 'v1', days: [{ meals: [stew, { ...stew, name: 'Soup' }] }] });
    const typeName = async (name: string) => {
      await userEvent.clear(screen.getByLabelText('Meal name'));
      await userEvent.type(screen.getByLabelText('Meal name'), name);
    };
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const openEditor = async (name: string) => {
      await screen.findAllByText(name);
      await openDraftMeal(name);
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    };
    const seen = () => mockedUpdateMeal.mock.calls.map(([, , , body]) => body.seen?.name);

    beforeEach(() => mockedUpdateMeal.mockReset());

    it.each([
      ['still a draft', {}],
      // Confirmed there too: the whole card is another one, and would take the
      // editor and the text with it.
      ['confirmed there as well', { confirmed: true }],
    ])('keeps what was typed and says so, %s', async (_, over) => {
      const server = serve([draft], [summary({ status: 'draft' })]);
      show({ initialPlan: draft });
      await openEditor('Stew');
      const theirs = { ...draft, ...over, content_version: 'v2', days: [{ meals: [curry, draft.days[0].meals[1]] }] };
      server.plans = [theirs];
      await typeName('Mine');
      // Read under the open editor: the person has still only seen the old one.
      comeBackLater();
      await waitFor(() => expect(server.reads).toBeGreaterThan(0));
      mockedUpdateMeal.mockRejectedValueOnce(new ConflictError(MEAL_CHANGED));
      await save();

      expect(await screen.findByText(MEAL_CHANGED)).toBeVisible();
      expect(screen.getByLabelText('Meal name')).toHaveValue('Mine');
      expect(seen()).toEqual(['Stew']);

      // Told of it, Save goes over the newer meal, and says that it does.
      mockedUpdateMeal.mockImplementationOnce(async () => {
        server.plans = [{ ...theirs, content_version: 'v3', days: [{ meals: [{ ...stew, name: 'Mine' }, theirs.days[0].meals[1]] }] }];
        return { ...stew, name: 'Mine', previous_content_version: 'v2', content_version: 'v3' };
      });
      await save();
      await waitFor(() => expect(seen()).toEqual(['Stew', 'Curry']));
      await waitFor(() => expect(screen.queryByLabelText('Meal name')).not.toBeInTheDocument());
    });

    it('saved, leaves no older refusal above the plan', async () => {
      const server = serve([draft], [summary({ status: 'draft' })]);
      refuseOldVersions(server, '/confirm');
      show({ initialPlan: draft });
      server.plans = [{ ...draft, content_version: 'v2' }];
      await userEvent.click(await screen.findByRole('button', { name: /^confirm/i }));
      await screen.findByText(CHANGED);
      await openEditor('Stew');
      mockedUpdateMeal.mockResolvedValueOnce({ ...stew, name: 'Mine', previous_content_version: 'v2', content_version: 'v3' });
      await typeName('Mine');
      await save();
      await waitFor(() => expect(screen.queryByLabelText('Meal name')).not.toBeInTheDocument());
      expect(screen.queryByText(CHANGED)).not.toBeInTheDocument();
    });

    it('cancelled, the editor opens again without the old refusal', async () => {
      const server = serve([draft], [summary({ status: 'draft' })]);
      show({ initialPlan: draft });
      await openEditor('Stew');
      server.plans = [{ ...draft, content_version: 'v2', days: [{ meals: [curry, draft.days[0].meals[1]] }] }];
      mockedUpdateMeal.mockRejectedValueOnce(new ConflictError(MEAL_CHANGED));
      await typeName('Mine');
      await save();
      await screen.findByText(MEAL_CHANGED);
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await screen.findAllByText('Curry');
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
      expect(screen.getByLabelText('Meal name')).toHaveValue('Curry');
      expect(screen.queryByText(MEAL_CHANGED)).not.toBeInTheDocument();
    });

    it('saved on a screen that was behind, brings the other change too', async () => {
      const server = serve([draft], [summary({ status: 'draft' })]);
      refuseOldVersions(server, '/confirm');
      show({ initialPlan: draft });
      // Theirs is the first meal; ours, the second, is saved without a word.
      const [, soup] = draft.days[0].meals;
      let read!: () => void;
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === `/plan/${ID}` && !init?.method) await new Promise<void>((resolve) => { read = resolve; });
        return answers(url, init);
      });
      await openEditor('Soup');
      mockedUpdateMeal.mockImplementationOnce(async () => {
        server.plans = [{ ...draft, content_version: 'v3', days: [{ meals: [curry, { ...soup, name: 'Mine' }] }] }];
        return { ...soup, name: 'Mine', previous_content_version: 'v2', content_version: 'v3' };
      });
      await typeName('Mine');
      await save();
      await waitFor(() => expect(read).toBeDefined());
      // Until the plan is read, this screen does not call its copy the new one.
      await userEvent.click(screen.getByRole('button', { name: /^confirm/i, hidden: true }));
      await waitFor(() => expect(bodiesOf('/confirm').map((b) => b.content_version)).toEqual(['v1']));
      await act(async () => read());
      expect((await screen.findAllByText('Curry')).length).toBeGreaterThan(0);
    });

    it('saved on a screen that was not behind, can be confirmed at once', async () => {
      serve([draft], [summary({ status: 'draft' })]);
      show({ initialPlan: draft });
      await openEditor('Stew');
      mockedUpdateMeal.mockResolvedValueOnce({ ...stew, name: 'Mine', previous_content_version: 'v1', content_version: 'v2' });
      // The read that follows never lands.
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) =>
        url === `/plan/${ID}` ? new Promise<Response>(() => undefined) : answers(url, init));
      await typeName('Mine');
      await save();
      await waitFor(() => expect(screen.queryByLabelText('Meal name')).not.toBeInTheDocument());
      await userEvent.click(screen.getByRole('button', { name: /^confirm/i, hidden: true }));
      await waitFor(() => expect(bodiesOf('/confirm').map((b) => b.content_version)).toEqual(['v2']));
    });
  });

  it.each([
    ['draft', true],
    ['active', false],
  ] as const)('a plan that is %s: the form says a new one replaces it: %s', async (status, said) => {
    // No start date, so the draft does not stand in for the open plan.
    serve([], [summary({ status, start_date: null })]);
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner />, { wrapper: createWrapper() });
    await userEvent.click(await screen.findByRole('tab', { name: /plan ahead/i }));
    await screen.findByRole('button', { name: /generate plan/i });
    await waitFor(() => expect(screen.queryAllByText('A new plan replaces your unconfirmed draft.')).toHaveLength(said ? 1 : 0));
  });

  it('says why a plan was not confirmed', async () => {
    const draft = plan({ confirmed: false });
    serve([draft], [summary({ status: 'draft' })]);
    const server = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<unknown>;
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith('/confirm')
      ? Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ detail: 'Plan not found' }) })
      : server(url, init));
    show({ initialPlan: draft });
    const confirm = await screen.findByRole('button', { name: /^confirm/i });
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    await userEvent.click(confirm);
    const why = await screen.findByRole('alert');
    expect(why).toHaveTextContent('Plan not found');
    // It is above the plan, the button below all its days.
    expect(scroll.mock.contexts).toContain(why);
  });

  it('shows what the last action was refused with, not an earlier one', async () => {
    const draft = plan({ confirmed: false });
    serve([draft], [summary({ status: 'draft' })]);
    const server = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<unknown>;
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => {
      const action = /\/(regenerate|confirm)$/.exec(url)?.[1];
      return action
        ? Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({ detail: `No ${action} now.` }) })
        : server(url, init);
    });
    show({ initialPlan: draft });
    // Regenerate is there once a meal is locked.
    await userEvent.click(await screen.findByRole('button', { name: /^lock/i }));
    await userEvent.click(screen.getByRole('button', { name: /regenerate unlocked/i }));
    expect(await screen.findByText('No regenerate now.')).toBeVisible();
    // Off until the refused request has ended, a moment after its message shows.
    const confirm = screen.getByRole('button', { name: /^confirm/i });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    expect(await screen.findByText('No confirm now.')).toBeVisible();
    expect(screen.queryByText('No regenerate now.')).not.toBeInTheDocument();
  });

  it.each(['the same Confirm', 'another device'])('drops that message once the plan is confirmed by %s', async (how) => {
    const draft = plan({ confirmed: false });
    const server = serve([draft], [summary({ status: 'draft' })]);
    const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<unknown>;
    let refuse = true;
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith('/confirm') && refuse
      ? Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({ detail: 'Too many requests.' }) })
      : answers(url, init));
    show({ initialPlan: draft });
    const confirm = await screen.findByRole('button', { name: /^confirm/i });
    await userEvent.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests.');
    await waitFor(() => expect(confirm).toBeEnabled()); // as in the test above
    refuse = false;
    server.plans = [plan()];
    server.list = [summary()];
    if (how === 'another device') comeBackLater();
    else await userEvent.click(confirm);
    expect(await screen.findByRole('button', { name: /finish plan/i })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not open the finish screen over a plan generated after it was left open', async () => {
    const server = serve([plan()]);
    const { turnTo } = show({ initialPlan: plan() });
    await userEvent.click(await screen.findByRole('button', { name: /finish plan/i }));
    expect(await screen.findByRole('dialog', { name: 'Finish Plan' })).toBeVisible();
    // The system's Back: another screen, the finish screen still mounted.
    turnTo('all');
    const made = plan({ plan_id: 901, confirmed: false });
    server.plans = [made];
    server.list = [summary({ id: 901, status: 'draft' })];
    server.generate = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(made) } as unknown as Response);
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^confirm/i }));
    turnTo('plan');
    expect(await screen.findByText('Stew')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the finish screen when a partner un-confirms the plan under it', async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    await userEvent.click(await screen.findByRole('button', { name: /finish plan/i }));
    expect(await screen.findByRole('dialog', { name: 'Finish Plan' })).toBeVisible();
    server.plans = [plan({ confirmed: false })];
    server.list = [];
    comeBackLater();
    expect(await screen.findByRole('button', { name: /^confirm/i })).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('lets go of a plan deleted here, with the error that was on it', async () => {
    serve([plan()], [summary({ status: 'finished', finished_at: new Date().toISOString() })]).short = true;
    show({ initialPlan: plan({ finished_at: new Date().toISOString() }) });
    await userEvent.click(await screen.findByRole('button', { name: /^reopen$/i }));
    expect(await screen.findByText('Not enough rice.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'delete' }));
    expect(await screen.findByText('NO_PLAN')).toBeVisible();
    expect(screen.queryByText('Stew')).not.toBeInTheDocument();
    expect(screen.queryByText('Not enough rice.')).not.toBeInTheDocument();
  });

  it('lets go of a plan a partner deleted, but not from under an open cook mode', async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    await userEvent.click(await screen.findByRole('button', { name: /start cooking/i }));
    const cooking = await screen.findByRole('dialog');
    server.plans = [];
    server.list = [];
    comeBackLater();
    await waitFor(() => expect(server.reads).toBe(1));
    expect(cooking).toBeInTheDocument();
    await userEvent.click(within(cooking).getByRole('button', { name: 'Close cooking mode' }));
    expect(await screen.findByText('NO_PLAN')).toBeVisible();
  });

  // Both plans the partner can un-confirm: the user's own (now a draft) and
  // the partner's (now their draft, a 404 here).
  it.each([
    ['their own plan', [plan({ confirmed: false })], () => screen.findByRole('button', { name: /^confirm/i })],
    ["the partner's plan", [], () => screen.findByText('NO_PLAN')],
  ])('leaves what is typed into a meal alone when a partner un-confirms %s', async (_, left, after) => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    await userEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
    const name = screen.getByLabelText(/meal name/i);
    await userEvent.type(name, ' with leeks');
    server.plans = left;
    server.list = [];
    comeBackLater();
    await waitFor(() => expect(server.reads).toBe(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(name).toBeVisible();
    expect(name).toHaveValue('Stew with leeks');
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(await after()).toBeVisible();
  });

  it('keeps cook mode open when a partner un-confirms the plan, and lets the plan go after it', async () => {
    const server = serve([plan()]);
    show({ initialPlan: plan() });
    await userEvent.click(await screen.findByRole('button', { name: /start cooking/i }));
    const cooking = await screen.findByRole('dialog');
    server.plans = [plan({ confirmed: false })];
    server.list = [];
    comeBackLater();
    await waitFor(() => expect(server.reads).toBe(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(cooking).toBeInTheDocument();
    await userEvent.click(within(cooking).getByRole('button', { name: 'Close cooking mode' }));
    expect(await screen.findByRole('button', { name: /^confirm/i })).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the day under an open editor when a partner moves the plan, then goes to today', async () => {
    const days = [{ meals: [stew] }, { meals: [{ ...stew, name: 'Curry' }] }];
    const server = serve([plan({ days })]);
    show({ initialPlan: plan({ days }) });
    await userEvent.click((await screen.findAllByRole('button', { name: /^edit$/i }))[0]);
    const name = screen.getByLabelText(/meal name/i);
    server.plans = [plan({ days, start_date: addDaysISO(today, -1) })];
    comeBackLater();
    await waitFor(() => expect(server.reads).toBe(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(name).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(await screen.findByText(/Day 2 of 2/)).toBeVisible();
  });

  it.each(['move', 'delete'])("keeps the date picked for the next plan through a %s of the confirmed one", async (change) => {
    const server = serve([plan()]);
    show({ show: 'all', initialPlan: plan() });
    const date = screen.getByLabelText('Start date');
    fireEvent.change(date, { target: { value: '2027-02-01' } });
    await userEvent.click(screen.getByRole('button', { name: change }));
    if (change === 'delete') await waitFor(() => expect(server.plans).toEqual([]));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(date).toHaveValue('2027-02-01');
  });

  it('opens the plan that covers today when it holds none', async () => {
    serve([plan()], [
      summary({ id: 903, status: 'draft' }),
      summary({ id: 902, status: 'finished', finished_at: new Date().toISOString() }),
      summary({ id: 901, status: 'planned', start_date: addDaysISO(today, 1) }),
      summary(),
    ]);
    show();
    // Not "no plan is open" while it looks.
    expect(screen.queryByText('NO_PLAN')).not.toBeInTheDocument();
    expect(await screen.findByText('Stew')).toBeVisible();
    expect(screen.getByRole('button', { name: /finish plan/i })).toBeInTheDocument();
  });

  it.each(['/plan', '/plan/900'])('says when %s cannot be read, asks once, and again only on a tap', async (path) => {
    serve([plan()]);
    const answered = mockedAuthFetch.getMockImplementation() as typeof authFetch;
    let down = true;
    const asked = vi.fn();
    mockedAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === path) asked();
      if (url === path && down) throw new TypeError('Failed to fetch');
      return answered(url, init);
    });
    // The real one: it reads the list too.
    show({ empty: <TodayEmpty onOpenPlan={() => {}} /> });
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your plans.");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toBeVisible();

    down = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Stew')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opens nothing when no plan covers today', async () => {
    const server = serve([plan()], [summary({ start_date: addDaysISO(today, 1) }), summary({ id: 901, start_date: addDaysISO(today, -1) })]);
    show();
    expect(await screen.findByText('NO_PLAN')).toBeVisible();
    expect(server.reads).toBe(0);
  });

  it('shows a draft still ahead when nothing runs today, so a reload does not lose it', async () => {
    const draft = plan({ start_date: addDaysISO(today, 1), confirmed: false });
    serve([draft], [summary({ status: 'draft', start_date: addDaysISO(today, 1) }), summary({ id: 901, start_date: addDaysISO(today, 3) })]);
    show();
    expect(await screen.findByRole('button', { name: /confirm plan/i })).toBeVisible();
    expect(screen.queryByText('NO_PLAN')).not.toBeInTheDocument();
  });

  it('leaves a draft alone whose days are over', async () => {
    const server = serve([plan({ confirmed: false })], [summary({ status: 'draft', start_date: addDaysISO(today, -1) })]);
    show();
    expect(await screen.findByText('NO_PLAN')).toBeVisible();
    expect(server.reads).toBe(0);
  });

  it("shows a new user Welcome at once, then the household's plan if one covers today", async () => {
    localStorage.setItem('mealbot_onboarding', 'false');
    serve([plan()]);
    show();
    expect(screen.getByText('NO_PLAN')).toBeVisible();
    expect(await screen.findByText('Stew')).toBeVisible();
    expect(screen.queryByText('NO_PLAN')).not.toBeInTheDocument();
  });

  it('opens no running plan while a new one is being made, but does if that fails', async () => {
    const server = serve([plan()]);
    let fail: () => void = () => {};
    server.generate = () => new Promise((_, reject) => { fail = () => reject(new Error('down')); });
    const { turnTo } = show({ show: 'all' });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    turnTo('plan');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(server.reads).toBe(0);
    expect(screen.queryByText('Stew')).not.toBeInTheDocument();
    fail();
    expect(await screen.findByText('Stew')).toBeVisible();
  });

  it('opens a plan finished and reopened as the running one it is', async () => {
    const server = serve([plan()]);
    server.generate = () => Promise.reject(new Error('down'));
    const { turnTo } = show({ initialPlan: plan() });
    await screen.findByRole('button', { name: /finish plan/i });
    await userEvent.click(screen.getByRole('button', { name: 'finish elsewhere' }));
    await userEvent.click(await screen.findByRole('button', { name: /^reopen$/i }));
    await screen.findByRole('button', { name: /finish plan/i });
    // Let go of for a new plan, which fails: Today opens the running one.
    turnTo('all');
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    turnTo('plan');
    expect(await screen.findByText('Stew')).toBeVisible();
    expect(screen.queryByText('Finished')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /finish plan/i })).toBeInTheDocument();
  });

  it('opens it also when a move lands while it is being read', async () => {
    serve([plan()]);
    const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    let reads = 0;
    mockedAuthFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url !== `/plan/${ID}` || init?.method) return answers(url, init);
      reads += 1;
      return reads === 1 ? new Promise<Response>(() => {}) : answers(url);
    });
    show();
    await waitFor(() => expect(reads).toBe(1));
    await userEvent.click(screen.getByRole('button', { name: 'move' }));
    expect(await screen.findByText('Stew')).toBeVisible();
  });

  // The rule: Today shows the confirmed, unfinished plan that covers today,
  // unless the user put another one there.
  describe("when it shows another plan than the day's own", () => {
    const yesterday = addDaysISO(today, -1);
    const curry = { ...stew, name: 'Curry' };
    const old = plan({ start_date: yesterday });
    const oldRow = summary({ start_date: yesterday });
    const next = plan({ plan_id: 901, days: [{ meals: [curry] }] });
    const nextRow = summary({ id: 901 });

    /** The page is left open and looked at again `days` later. */
    const comeBackIn = (days: number) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + days * 86_400_000);
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
    };
    /** Away (another app, a locked phone) and back, `days` later. */
    const leaveAndComeBackIn = (days: number) => {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      visibility.mockReturnValue('visible');
      comeBackIn(days);
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    };
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('Today goes on to the plan that covers today', async () => {
      serve([plan(), plan({ plan_id: 901, start_date: addDaysISO(today, 1), days: [{ meals: [curry] }] })],
        [summary({ id: 901, start_date: addDaysISO(today, 1) }), summary()]);
      show();
      expect(await screen.findByText('Stew')).toBeVisible();
      comeBackIn(1);
      expect(await screen.findByText('Curry')).toBeVisible();
      expect(screen.queryByText('Stew')).not.toBeInTheDocument();
    });

    const inAWeek = addDaysISO(today, 7);
    const done = new Date().toISOString();
    it.each([
      ['one that is over', old, oldRow],
      ['one for next week', plan({ start_date: inAWeek }), summary({ start_date: inAWeek })],
      ['a finished one', plan({ finished_at: done }), summary({ status: 'finished', finished_at: done })],
      ['one without a date', plan({ start_date: null }), summary({ start_date: null as unknown as string })],
    ])('%s stays as long as the user looks at it, and a tap on Today leaves it', async (_, held, row) => {
      const server = serve([held, next], [row, nextRow]);
      const { ask } = show({ initialPlan: held, asked: { planId: ID } });
      await settle();
      // A second look at the same plan (App does not remount the planner).
      ask(ID);
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      expect(server.reads).toBe(0);
      ask(null);
      expect(await screen.findByText('Curry')).toBeVisible();
      expect(screen.queryByText('Stew')).not.toBeInTheDocument();
    });

    it.each([
      ['a draft for next week is under review', plan({ start_date: inAWeek, confirmed: false }), [summary({ status: 'draft', start_date: inAWeek }), nextRow]],
      ['a draft whose days are over is under review', plan({ start_date: yesterday, confirmed: false }), [summary({ status: 'draft', start_date: yesterday }), nextRow]],
      ['the plan covers today, an older one than another that does', plan(), [nextRow, summary()]],
      ['no plan covers today', old, [oldRow, summary({ id: 901, start_date: addDaysISO(today, 1) })]],
      ['the only other one that covers today is finished', old, [oldRow, summary({ id: 901, status: 'finished', finished_at: done })]],
      ['the only other one that covers today is a draft', old, [oldRow, summary({ id: 901, status: 'draft' })]],
    ])('a tap on Today changes nothing when %s', async (_, held, list) => {
      const server = serve([held, next], list);
      const { ask } = show({ initialPlan: held, asked: { planId: ID } });
      ask(null);
      await settle();
      expect(screen.getAllByText('Stew')[0]).toBeVisible();
      expect(screen.queryByText('Curry')).not.toBeInTheDocument();
      expect(server.reads).toBe(0);
    });

    it('a plan opened by hand stays over midnight in view, and gives way when the app is opened on a later day', async () => {
      const tomorrow = { ...next, start_date: addDaysISO(today, 1) };
      serve([plan(), tomorrow], [summary({ id: 901, start_date: addDaysISO(today, 1) }), summary()]);
      show({ initialPlan: plan(), asked: { planId: ID } });
      leaveAndComeBackIn(0);
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      comeBackIn(1);
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      vi.useRealTimers();
      leaveAndComeBackIn(1);
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it('a choice ends with its plan: the one Today takes next gives way at midnight', async () => {
      const server = serve([old, next], [nextRow, oldRow]);
      show({ initialPlan: old, asked: { planId: ID } });
      await settle();
      // A partner deletes the opened plan.
      const tomorrow = { start_date: addDaysISO(today, 1) };
      server.plans = [next, plan({ plan_id: 902, days: [{ meals: [{ ...stew, name: 'Soup' }] }], ...tomorrow })];
      server.list = [summary({ id: 902, ...tomorrow }), nextRow];
      comeBackLater();
      expect(await screen.findByText('Curry')).toBeVisible();
      vi.mocked(Date.now).mockRestore();
      comeBackIn(1);
      expect(await screen.findByText('Soup')).toBeVisible();
    });

    it.each([
      ['a meal is edited', /^edit$/i, /^cancel$/i],
      ['a meal is cooked', /start cooking/i, 'Close cooking mode'],
      ['the finish screen is open', /finish plan/i, 'Back without finishing'],
    ])('a tap on Today while %s only shows it; the next one leaves the plan', async (_, open, close) => {
      const held = plan({ start_date: inAWeek });
      serve([held, next], [summary({ start_date: inAWeek }), nextRow]);
      const { ask } = show({ initialPlan: held, asked: { planId: ID } });
      await userEvent.click(await screen.findByRole('button', { name: open }));
      ask(null);
      await settle();
      await userEvent.click(screen.getByRole('button', { name: close }));
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      ask(null);
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it('waits while a timer leads back to its recipe, and goes on when the timer is gone', async () => {
      const simmer = plan({ days: [{ meals: [{ ...stew, steps: ['Simmer for 10 minutes.'] }] }] });
      serve([simmer, { ...next, start_date: addDaysISO(today, 1) }], [summary(), summary({ id: 901, start_date: addDaysISO(today, 1) })]);
      show();
      await userEvent.click(await screen.findByRole('button', { name: /start cooking/i }));
      const cooking = await screen.findByRole('dialog');
      await userEvent.click(within(cooking).getAllByTitle('Start a timer')[0]);
      comeBackIn(1);
      await userEvent.click(within(cooking).getByRole('button', { name: 'Close cooking mode' }));
      await settle();
      expect(screen.getByText('Stew', { selector: 'h1, h2, h3, h4' })).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Back to cooking Stew' }));
      const again = await screen.findByRole('dialog');
      await userEvent.click(within(again).getByRole('button', { name: 'Close cooking mode' }));
      await userEvent.click(screen.getByRole('button', { name: 'Cancel the timer for Stew' }));
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it("a timer of another plan's recipe holds nothing", async () => {
      serve([old, next], [nextRow, oldRow]);
      const { ask } = show({ initialPlan: old });
      // Plan 9001, not 900.
      await userEvent.click(screen.getByRole('button', { name: 'timer elsewhere' }));
      expect(screen.getByRole('button', { name: 'Cancel the timer for Soup' })).toBeInTheDocument();
      ask(null);
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it('a tap on Today with it open turns back to the day, except during a meal', async () => {
      const yesterday = addDaysISO(today, -1);
      const two = plan({ start_date: yesterday, days: [{ meals: [{ ...stew, name: 'Goulash' }] }, { meals: [stew] }] });
      serve([two], [summary({ start_date: yesterday, days: 2 })]);
      const { ask } = show({ initialPlan: two, asked: { planId: ID } });
      expect(await screen.findByText('Stew')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Previous day' }));
      ask(null); // from another screen: the day the user was reading stays
      await settle();
      expect(screen.getByText('Goulash')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: /^edit$/i }));
      ask(null, true);
      await settle();
      await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
      expect(screen.getByText('Goulash')).toBeVisible();
      ask(null, true);
      expect(await screen.findByText('Stew')).toBeVisible();
    });

    it('a plan that does not cover today keeps its day on such a tap', async () => {
      const two = plan({ start_date: inAWeek, days: [{ meals: [{ ...stew, name: 'Goulash' }] }, { meals: [stew] }] });
      serve([two], [summary({ start_date: inAWeek, days: 2 })]);
      const { ask } = show({ initialPlan: two, asked: { planId: ID } });
      await userEvent.click(await screen.findByRole('button', { name: 'Next day' }));
      ask(null, true);
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
    });

    it('a plan confirmed for next week stays until a tap on Today', async () => {
      const draft = plan({ start_date: inAWeek, confirmed: false });
      const server = serve([draft, next], [summary({ status: 'draft', start_date: inAWeek }), nextRow]);
      // Made here, not opened: App has handed the planner nothing.
      server.generate = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(draft) } as unknown as Response);
      const { turnTo, ask } = show({ show: 'all' });
      await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
      const confirm = await screen.findByRole('button', { name: /^confirm/i });
      server.list = [summary({ start_date: inAWeek }), nextRow];
      await userEvent.click(confirm);
      turnTo('plan');
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      expect(screen.queryByText('Curry')).not.toBeInTheDocument();
      ask(null);
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it('a plan just finished here stays, with its Reopen, until a tap on Today', async () => {
      const server = serve([plan(), next], [summary(), nextRow]);
      const { ask } = show();
      // Newest first: the one it takes. Held, then finished.
      await screen.findByText('Stew');
      await userEvent.click(screen.getByRole('button', { name: /finish plan/i }));
      const dialog = await screen.findByRole('dialog', { name: 'Finish Plan' });
      const answers = mockedAuthFetch.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
      mockedAuthFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        const res = await answers(url, init);
        if (url.endsWith('/finish')) server.list = [...server.list, nextRow];
        return res;
      });
      await userEvent.click(within(dialog).getByRole('button', { name: /^finish/i }));
      expect(await screen.findByText('Finished')).toBeVisible();
      await settle();
      expect(screen.getByRole('button', { name: /^reopen$/i })).toBeInTheDocument();
      expect(screen.queryByText('Curry')).not.toBeInTheDocument();
      ask(null);
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it.each([
      ['a meal is edited', /^edit$/i, /^cancel$/i],
      ['a meal is cooked', /start cooking/i, 'Close cooking mode'],
      ['the finish screen is open', /finish plan/i, 'Back without finishing'],
    ])('over midnight it waits while %s', async (_, open, close) => {
      serve([plan(), { ...next, start_date: addDaysISO(today, 1) }], [summary(), summary({ id: 901, start_date: addDaysISO(today, 1) })]);
      show();
      await userEvent.click(await screen.findByRole('button', { name: open }));
      comeBackIn(1);
      await settle();
      expect(screen.getAllByText('Stew')[0]).toBeInTheDocument();
      expect(screen.queryByText('Curry')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: close }));
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it('leaves the note about an edit behind with the plan it was about', async () => {
      serve([plan(), { ...next, start_date: addDaysISO(today, 1) }], [summary(), summary({ id: 901, start_date: addDaysISO(today, 1) })]);
      mockedUpdateMeal.mockResolvedValue({ ...stew, allergen_warnings: [], health_data_removed: true });
      show();
      await userEvent.click(await screen.findByRole('button', { name: /^edit$/i }));
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      expect(await screen.findByText('This edit was not checked for allergies.')).toBeVisible();
      comeBackIn(1);
      expect(await screen.findByText('Curry')).toBeVisible();
      expect(screen.queryByText('This edit was not checked for allergies.')).not.toBeInTheDocument();
    });

    it('waits while a recipe is open on a phone', async () => {
      serve([plan(), { ...next, start_date: addDaysISO(today, 1) }], [summary(), summary({ id: 901, start_date: addDaysISO(today, 1) })]);
      show();
      await screen.findByText('Stew');
      act(() => { navigate('recipe'); });
      comeBackIn(1);
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      act(() => { navigate('today', { replace: true }); });
      expect(await screen.findByText('Curry')).toBeVisible();
    });

    it.each([
      ['un-confirmed', plan({ plan_id: 901, confirmed: false, days: next.days })],
      ['moved away', plan({ plan_id: 901, start_date: addDaysISO(today, 7), days: next.days })],
    ])('does not take a plan that was %s since the list was read', async (_, now) => {
      const server = serve([old, now], [nextRow, oldRow]);
      show({ initialPlan: old }).ask(null);
      await waitFor(() => expect(server.reads).toBe(1));
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
      expect(screen.queryByText('Curry')).not.toBeInTheDocument();
    });

    it('stays when the next one cannot be read', async () => {
      const server = serve([old], [nextRow, oldRow]);
      show({ initialPlan: old }).ask(null);
      await waitFor(() => expect(server.reads).toBe(1));
      await settle();
      expect(screen.getByText('Stew')).toBeVisible();
    });
  });

  it('leaves New its form: a plan is looked for only on Today', async () => {
    const server = serve([plan()]);
    show({ show: 'all' });
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/plan'));
    expect(screen.getByRole('button', { name: /generate plan/i })).toBeVisible();
    expect(server.reads).toBe(0);
  });
});

describe('MealPlanner nutrition (opt-in)', () => {
  const meal = {
    name: 'Opened Meal',
    meal_type: 'lunch',
    ingredients: [{ name: 'rice', quantity_grams: 100 }],
    steps: ['Cook'],
  };
  const plan = { plan_id: 99, start_date: null, confirmed: true, days: [{ meals: [meal] }], shopping_list: [] };
  const SOURCE = { name: 'Ciqual 2025', publisher: 'Anses', published: '2025-11-19', doi: '10.57745/RDMHWY' };
  const NOT_ADVICE = 'Not dietary or medical advice. Do not use these figures to dose insulin or any other medicine.';
  // Typed, so tsc flags a field the API gains and this mock lacks.
  const figure = (kcal: number): PlanNutrition => ({
    available: true,
    unavailable_reason: null,
    source: SOURCE,
    days: [{
      day_index: 0, per_person: null, partial: false,
      meals: [{
        day_index: 0, meal_index: 0, withheld_reason: null, servings: 2, complete: true, coverage: 1,
        per_serving: { kcal, kj: kcal * 4.184, protein: 10, fat: 5, carbohydrate: 60 },
        ingredients: [], leftover_of: null, sources: ['ciqual'],
      }],
    }],
  });

  function withProfile(showNutrition: boolean) {
    loginUser();
    mockedFetchProfile.mockResolvedValue({
      id: 1, email: 'test@test.com', country: null, language: 'English',
      measurement_system: 'metric', variability: 'traditional', include_spices: true,
      track_snacks: true, show_pieces: false, show_nutrition: showNutrition,
      need_to_use_enabled: true, waste_tracking_enabled: false,
      onboarding_completed: true, is_admin: false, default_day_layout: null,
    });
  }

  beforeEach(() => {
    mockedFetchNutrition.mockReset();
  });

  it('never asks for figures while the setting is off', async () => {
    withProfile(false);
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    await screen.findByText('Opened Meal');
    await waitFor(() => expect(mockedFetchProfile).toHaveBeenCalled());
    // Let the resolved profile render before asserting the absence.
    await act(async () => { await Promise.resolve(); });
    expect(mockedFetchNutrition).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /kcal/ })).not.toBeInTheDocument();
  });

  it('shows the chip for the opened plan once the setting is on', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(figure(540));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    expect(await screen.findByRole('button', { name: '≈ 540 kcal per serving' })).toBeInTheDocument();
    expect(mockedFetchNutrition).toHaveBeenCalledWith(99);
  });

  // Owner, 2026-12-18: switched on in a desktop browser, the figures never
  // reached the iPhone app, a page that stays open for days. The app's own
  // query defaults (main.tsx), since those are what kept the old copy.
  it('shows the figures once the page comes back into view after another device switched the setting on', async () => {
    withProfile(false);
    mockedFetchProfile.mockClear();
    mockedFetchNutrition.mockResolvedValue(figure(540));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 5 * 60_000 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MealPlanner initialPlan={plan} show="plan" />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('Opened Meal');
    await waitFor(() => expect(mockedFetchProfile).toHaveBeenCalledTimes(1));

    withProfile(true);
    // Away for a minute, then back.
    const later = Date.now() + 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    expect(await screen.findByRole('button', { name: '≈ 540 kcal per serving' })).toBeInTheDocument();
    expect(mockedFetchProfile).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['infant', /includes baby food/],
    ['health_data_removed', /were removed/],
  ])('says why a %s plan has no figures, and shows no chip', async (reason, hint) => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue({ available: false, unavailable_reason: reason, days: [], source: SOURCE });
    const user = userEvent.setup();
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    expect(await screen.findByText('Nutrition figures are not shown for this plan.')).toBeInTheDocument();
    await user.hover(screen.getByRole('button', { name: 'Why this plan has none' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(hint);
    expect(screen.queryByRole('button', { name: /kcal/ })).not.toBeInTheDocument();
  });

  it.each([
    ['with the figures on screen', true, false],
    ['in the app also with the figures switched off', false, true],
  ])('hands a meal just marked cooked to Apple Health, with its own figure, %s', async (_, shown, inApp) => {
    withProfile(shown);
    vi.mocked(canSaveMeals).mockReturnValue(inApp);
    mockedFetchNutrition.mockClear();
    mockedFetchNutrition.mockResolvedValue(figure(540));
    mockedSaveCookedMeal.mockClear();
    const entry = {
      id: 5, day_index: 1, meal_index: 1, name: 'Opened Meal',
      meal_type: 'lunch', cooked_at: null, is_favorite: false,
    };
    const json = (body: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/plan/99/meals/5/cook') return json({ ...entry, cooked_at: new Date().toISOString() });
      if (url.includes('/meals')) return json([entry]);
      return Promise.resolve(okEmpty());
    });
    const user = userEvent.setup();
    // Marked only the day after: it goes to its own day.
    const eaten = new Date();
    eaten.setDate(eaten.getDate() - 1);
    eaten.setHours(12, 0, 0, 0);
    render(<MealPlanner show="plan" initialPlan={{ ...plan, start_date: toISODate(eaten) }} />, { wrapper: createWrapper() });

    await waitFor(() => expect(mockedFetchNutrition).toHaveBeenCalled());
    if (shown) await screen.findByRole('button', { name: '≈ 540 kcal per serving' });
    expect(mockedSaveCookedMeal).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Cooked', pressed: false }));
    await waitFor(() => expect(mockedSaveCookedMeal).toHaveBeenCalledTimes(1));
    expect(mockedSaveCookedMeal).toHaveBeenCalledWith(5, 'Opened Meal', figure(540).days[0].meals[0], eaten);
    expect(screen.queryAllByRole('button', { name: /kcal/ }).length > 0).toBe(shown);
    vi.mocked(canSaveMeals).mockReturnValue(false);
  });

  it('in the app asks for no figures while both switches are off', async () => {
    withProfile(false);
    vi.mocked(canSaveMeals).mockReturnValue(true);
    useHealthStore.setState({ on: false });
    mockedFetchNutrition.mockClear();
    try {
      render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });
      await screen.findAllByText('Opened Meal');
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(mockedFetchNutrition).not.toHaveBeenCalled();
    } finally {
      useHealthStore.setState({ on: true });
      vi.mocked(canSaveMeals).mockReturnValue(false);
    }
  });

  describe('what the app says about Apple Health', () => {
    const cookOne = async () => {
      withProfile(true);
      vi.mocked(canSaveMeals).mockReturnValue(true);
      mockedFetchNutrition.mockResolvedValue(figure(540));
      mockedSaveCookedMeal.mockClear();
      const entry = {
        id: 5, day_index: 1, meal_index: 1, name: 'Opened Meal',
        meal_type: 'lunch', cooked_at: null as string | null, is_favorite: false,
      };
      const json = (body: unknown) =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
      mockedAuthFetch.mockImplementation((url: string) => {
        if (url === '/config') return Promise.resolve(okEmpty());
        if (url === '/plan/99/meals/5/cook') {
          entry.cooked_at = new Date().toISOString();
          return json(entry);
        }
        if (url === '/plan/99/meals/5/uncook') {
          entry.cooked_at = null;
          return json(entry);
        }
        if (url.includes('/meals')) return json([{ ...entry }]);
        return Promise.resolve(okEmpty());
      });
      const user = userEvent.setup();
      render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });
      await screen.findByRole('button', { name: '≈ 540 kcal per serving' });
      const uncooked = await screen.findByRole('button', { name: 'Cooked', pressed: false });
      expect(screen.queryByText(/^Left of/)).not.toBeInTheDocument();
      await user.click(uncooked);
      await screen.findByRole('button', { name: 'Cooked', pressed: true });
      // Only then can some of it be left.
      expect(screen.getByText(/^Left of \d+$/)).toBeInTheDocument();
      return user;
    };
    afterEach(() => {
      vi.mocked(canSaveMeals).mockReturnValue(false);
      vi.mocked(firstMealSaved).mockReturnValue(true);
      mockedSaveCookedMeal.mockResolvedValue(false);
    });

    it('names it after the first meal it added, until closed', async () => {
      mockedSaveCookedMeal.mockResolvedValue(true);
      const user = await cookOne();
      expect(await screen.findByRole('status', { name: '' })).toHaveTextContent('now in Apple Health');
      await user.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.queryByText(/now in Apple Health/)).not.toBeInTheDocument();
    });

    it('takes the notice back with the meal', async () => {
      mockedSaveCookedMeal.mockResolvedValue(true);
      const user = await cookOne();
      expect(await screen.findByText(/now in Apple Health/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cooked', pressed: true }));
      expect(screen.queryByText(/now in Apple Health/)).not.toBeInTheDocument();
    });

    it.each([
      ['a later meal', true, false],
      ['a meal that was not added', false, true],
    ])('says nothing after %s', async (_, saved, first) => {
      mockedSaveCookedMeal.mockResolvedValue(saved);
      vi.mocked(firstMealSaved).mockReturnValue(first);
      await cookOne();
      expect(mockedSaveCookedMeal).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/now in Apple Health/)).not.toBeInTheDocument();
    });
  });

  it.each([
    ['takes a meal back from Apple Health once it is not cooked any more', 200, 1],
    ['leaves Apple Health alone when the meal could not be unmarked', 500, 0],
  ])('%s', async (_, status, removed) => {
    withProfile(true);
    (removeCookedMeal as ReturnType<typeof vi.fn>).mockClear();
    const entry = {
      id: 5, day_index: 1, meal_index: 1, name: 'Opened Meal',
      meal_type: 'lunch', cooked_at: '2026-12-18T10:00:00Z' as string | null, is_favorite: false,
    };
    const json = (body: unknown, code = 200) =>
      Promise.resolve({ ok: code === 200, status: code, json: () => Promise.resolve(body) } as unknown as Response);
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/plan/99/meals/5/uncook') return json({ ...entry, cooked_at: null }, status);
      if (url.includes('/meals')) return json([entry]);
      return Promise.resolve(okEmpty());
    });
    const user = userEvent.setup();
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    await user.click(await screen.findByRole('button', { name: 'Cooked', pressed: true }));
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/99/meals/5/uncook', expect.anything()));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cooked' })).toBeEnabled());
    expect(removeCookedMeal).toHaveBeenCalledTimes(removed);
    if (removed) expect(removeCookedMeal).toHaveBeenCalledWith(5);
  });

  // A refused cook must not leave a meal in Health that the app says is
  // not cooked: the write belongs in the cook's onSuccess, not after mutate.
  function failingCook() {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(figure(540));
    mockedSaveCookedMeal.mockClear();
    const entry = {
      id: 5, day_index: 1, meal_index: 1, name: 'Opened Meal',
      meal_type: 'lunch', cooked_at: null, is_favorite: false,
    };
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/plan/99/meals/5/cook') return Promise.resolve({ ok: false, status: 500 } as Response);
      if (url.includes('/meals')) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([entry]) } as unknown as Response);
      }
      return Promise.resolve(okEmpty());
    });
  }

  it('hands nothing to Apple Health when the Cook button fails', async () => {
    failingCook();
    const user = userEvent.setup();
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });
    await user.click(await screen.findByRole('button', { name: 'Cooked', pressed: false }));
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/plan/99/meals/5/cook', expect.anything()));
    // Enabled again once the request has failed, and still not cooked.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cooked', pressed: false })).toBeEnabled());
    expect(mockedSaveCookedMeal).not.toHaveBeenCalled();
  });

  it('hands nothing to Apple Health when cook mode cannot mark the meal cooked', async () => {
    failingCook();
    const user = userEvent.setup();
    render(
      <CookTimerProvider>
        <MealPlanner show="plan" initialPlan={plan} />
      </CookTimerProvider>,
      { wrapper: createWrapper() },
    );

    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });
    await user.click(await screen.findByRole('button', { name: 'Start cooking' }));
    await user.click(await screen.findByRole('button', { name: 'Mark as cooked' }));
    expect(await screen.findByText(/Couldn't mark as cooked/)).toBeInTheDocument();
    expect(mockedSaveCookedMeal).not.toHaveBeenCalled();
  });

  it('hands it over from the end of cook mode too', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(figure(540));
    mockedSaveCookedMeal.mockClear();
    const entry = {
      id: 5, day_index: 1, meal_index: 1, name: 'Opened Meal',
      meal_type: 'lunch', cooked_at: null, is_favorite: false,
    };
    const json = (body: unknown) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url === '/plan/99/meals/5/cook') return json({ ...entry, cooked_at: new Date().toISOString() });
      if (url.includes('/meals')) return json([entry]);
      return Promise.resolve(okEmpty());
    });
    const user = userEvent.setup();
    render(
      <CookTimerProvider>
        <MealPlanner show="plan" initialPlan={plan} />
      </CookTimerProvider>,
      { wrapper: createWrapper() },
    );

    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });
    await user.click(await screen.findByRole('button', { name: 'Start cooking' }));
    // One step, so cook mode opens on its last step, where it finishes.
    await user.click(await screen.findByRole('button', { name: 'Mark as cooked' }));
    await waitFor(() => expect(mockedSaveCookedMeal).toHaveBeenCalledTimes(1));
    expect(mockedSaveCookedMeal).toHaveBeenCalledWith(5, 'Opened Meal', figure(540).days[0].meals[0], expect.any(Date));
  });

  // Day totals (design decision 10): one serving of each meal, added up.
  const dayFigure = (perPerson: { kcal: number; protein: number; fat: number; carbohydrate: number } | null,
    partial: boolean) => {
    const base = figure(540);
    return {
      ...base,
      days: [{
        ...base.days[0],
        partial,
        per_person: perPerson && { ...perPerson, kj: perPerson.kcal * 4.184 },
      }],
    };
  };
  const DAY = { kcal: 1846, protein: 95.4, fat: 70.6, carbohydrate: 190.2 };

  it('shows the per-person day total in the day header', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(dayFigure(DAY, false));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    const line = await screen.findByText(
      '≈ 1,850 kcal · 95 g protein · 71 g fat · 190 g carbohydrate per person');
    expect(within(line.closest('header')!).getByRole('heading')).toHaveTextContent(/^Day 1$/);
  });

  it('rounds a partial day down and says "at least"', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(dayFigure(DAY, true));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    expect(await screen.findByText(
      'At least 1,840 kcal · 95 g protein · 70 g fat · 190 g carbohydrate per person')).toBeInTheDocument();
  });

  it('shows no day total for a day the server withheld', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(dayFigure(null, false));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    // The meal's own chip lands, so the figures have arrived.
    expect(await screen.findByRole('button', { name: '≈ 540 kcal per serving' })).toBeInTheDocument();
    expect(screen.queryByText(/per person/)).not.toBeInTheDocument();
  });

  it('shows only kcal for the day on a phone', async () => {
    setMobileViewport(true);
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(dayFigure(DAY, false));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    expect(await screen.findByText('≈ 1,850 kcal per person')).toBeInTheDocument();
    expect(screen.queryByText(/g protein/)).not.toBeInTheDocument();
  });

  it("holds the day line's place, unseen, while the figures load", async () => {
    withProfile(true);
    mockedFetchNutrition.mockReturnValue(new Promise(() => {}));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    await waitFor(() => expect(mockedFetchNutrition).toHaveBeenCalledWith(99));
    const holder = await screen.findByText(/per person/);
    expect(holder).toHaveAttribute('aria-hidden', 'true');
    // visibility: hidden is in MealNutrition.module.css, which jsdom does not apply.
    expect(holder.className).toMatch(/hidden/);
  });

  it('shows nothing for a Cook Now plan', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue({ available: false, unavailable_reason: 'cook_now', days: [], source: SOURCE });
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    await waitFor(() => expect(mockedFetchNutrition).toHaveBeenCalledWith(99));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/not shown for this plan/)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_ADVICE)).not.toBeInTheDocument();
  });

  // The plan's own source line: a chip and a day total carry no attribution,
  // and a meal panel carries it only while open.
  it('names the source and says it is not advice at the end of the plan once a meal has a figure', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValue(dayFigure(DAY, false));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    // Every panel is closed, so the plan-end box is the only place these show.
    expect(await screen.findByText(NOT_ADVICE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ciqual 2025 (Anses)' }))
      .toHaveAttribute('href', 'https://doi.org/10.57745/RDMHWY');
    expect(screen.getByText(/^Source: .*, updated /)).toBeInTheDocument();
    // Every meal used Ciqual only, so nothing credits Open Food Facts.
    expect(screen.queryByText(/Open Food Facts/)).not.toBeInTheDocument();
  });

  // ODbL 4.3: a chip or day total built on a label median shows the notice too.
  it('credits Open Food Facts at the end of the plan once any meal used a label median', async () => {
    withProfile(true);
    const base = figure(540);
    mockedFetchNutrition.mockResolvedValue({
      ...base,
      days: [{ ...base.days[0], meals: [{ ...base.days[0].meals[0], sources: ['ciqual', 'off', 'usda'] }] }],
    });
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    expect(await screen.findByText(NOT_ADVICE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Food Facts' }))
      .toHaveAttribute('href', 'https://world.openfoodfacts.org');
    expect(screen.getByRole('link', { name: 'FoodData Central (USDA)' })).toHaveAttribute('href', 'https://fdc.nal.usda.gov');
    expect(screen.getByRole('link', { name: 'Open Database License (ODbL)' }))
      .toHaveAttribute('href', 'https://opendatacommons.org/licenses/odbl/1-0/');
    expect(screen.getByRole('link', { name: 'in our public repository' }))
      .toHaveAttribute('href', 'https://github.com/fatheus97/mealbot/tree/main/backend/data/nutrition/off');
    expect(screen.getByRole('link', { name: 'Ciqual 2025 (Anses)' })).toBeInTheDocument();
  });

  it('shows no source box when no meal of the plan has a figure', async () => {
    withProfile(true);
    const base = figure(540);
    mockedFetchNutrition.mockResolvedValue({
      ...base,
      days: [{
        ...base.days[0],
        meals: [{ ...base.days[0].meals[0], per_serving: null, withheld_reason: 'coverage' }],
      }],
    });
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    // The withheld meal's chip lands, so the figures have arrived.
    expect(await screen.findByRole('button', { name: /Not enough data/ })).toBeInTheDocument();
    expect(screen.queryByText(NOT_ADVICE)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ciqual 2025 (Anses)' })).not.toBeInTheDocument();
  });

  it('shows no source box while the setting is off', async () => {
    withProfile(false);
    mockedFetchNutrition.mockResolvedValue(dayFigure(DAY, false));
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });

    await screen.findByText('Opened Meal');
    await waitFor(() => expect(mockedFetchProfile).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(NOT_ADVICE)).not.toBeInTheDocument();
  });

  it('refetches after a meal edit, so the card shows the edited figure', async () => {
    withProfile(true);
    mockedFetchNutrition.mockResolvedValueOnce(figure(540)).mockResolvedValueOnce(figure(720));
    mockedUpdateMeal.mockResolvedValue({ ...meal, allergen_warnings: [], health_data_removed: false });
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });

    await userEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    await userEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    expect(await screen.findByRole('button', { name: '≈ 720 kcal per serving' })).toBeInTheDocument();
    expect(mockedFetchNutrition).toHaveBeenCalledTimes(2);
  });

  it('drops the pre-edit figure at once, not when the new one lands', async () => {
    withProfile(true);
    let release: (value: unknown) => void = () => {};
    mockedFetchNutrition
      .mockResolvedValueOnce(figure(540))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    mockedUpdateMeal.mockResolvedValue({ ...meal, allergen_warnings: [], health_data_removed: false });
    const { container } = render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });

    await userEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    await userEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    // The saved meal is not the one 540 was counted for.
    await waitFor(() => expect(mockedFetchNutrition).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /540 kcal/ })).not.toBeInTheDocument();
    expect(container.querySelector('button[aria-hidden="true"]')).not.toBeNull();
    await act(async () => { release(figure(720)); });
    expect(await screen.findByRole('button', { name: '≈ 720 kcal per serving' })).toBeInTheDocument();
    expect(container.querySelector('button[aria-hidden="true"]')).toBeNull();
  });

  it('asks again when the plan is reopened, and never shows the figure it had', async () => {
    withProfile(true);
    let release: (value: unknown) => void = () => {};
    mockedFetchNutrition
      .mockResolvedValueOnce(figure(540))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    // One QueryClient across both mounts, as in the app.
    const wrapper = createWrapper();
    const first = render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper });
    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });
    first.unmount();
    // gcTime 0 collects on a zero-delay timer; reopening takes user clicks.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // Any change to the plan while it was closed would make a cached 540
    // wrong, so a closed view keeps no figure.
    render(<MealPlanner show="plan" initialPlan={plan} />, { wrapper });
    await waitFor(() => expect(mockedFetchNutrition).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /540 kcal/ })).not.toBeInTheDocument();
    await act(async () => { release(figure(610)); });
    expect(await screen.findByRole('button', { name: '≈ 610 kcal per serving' })).toBeInTheDocument();
  });

  it('drops the old figures on a regenerate instead of showing them on new meals', async () => {
    withProfile(true);
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ...plan, confirmed: false }) });
    });
    let release: (value: unknown) => void = () => {};
    mockedFetchNutrition
      .mockResolvedValueOnce(figure(540))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    render(<MealPlanner />, { wrapper: createWrapper() });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await openDraftMeal('Opened Meal');
    await screen.findByRole('button', { name: '≈ 540 kcal per serving' });

    await userEvent.click(screen.getByRole('button', { name: 'Lock' }));
    await backToDraft();
    await userEvent.click(screen.getByRole('button', { name: /regenerate unlocked/i }));

    // While the new figures load, the old ones are gone, not left on new meals.
    await waitFor(() => expect(mockedFetchNutrition).toHaveBeenCalledTimes(2));
    await openDraftMeal('Opened Meal');
    expect(screen.getByRole('heading', { name: 'Opened Meal' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /540 kcal/ })).not.toBeInTheDocument();
    await act(async () => { release(figure(610)); });
    expect(await screen.findByRole('button', { name: '≈ 610 kcal per serving' })).toBeInTheDocument();
  });
});

describe('MealPlanner meal lock copy', () => {
  // The code calls them frozen_meals; the copy says Lock, because the food
  // storage hints tell people to put food in the freezer. Generated, not
  // opened: an opened plan is a confirmed one, and that has no lock toggle.
  const twoMeals = {
    plan_id: 7,
    days: [{
      meals: [
        { name: 'Meal A', meal_type: 'breakfast', ingredients: [], steps: [] },
        { name: 'Meal B', meal_type: 'lunch', ingredients: [], steps: [] },
      ],
    }],
    shopping_list: [],
  };

  beforeEach(() => {
    loginUser();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true, status: 200, json: () => Promise.resolve(twoMeals),
      } as unknown as Response);
    });
  });

  afterEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('counts locked meals in the plural and never says freeze', async () => {
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: 'Generate Plan' }));
    await screen.findByText('Meal A');
    // innerHTML, not textContent: the title and the hint's aria-label count too.
    // Checked in both states, because each state has its own title.
    expect(document.body.innerHTML).not.toMatch(/freez|frozen/i);

    for (const btn of screen.getAllByRole('button', { name: LOCK })) await user.click(btn);

    expect(screen.getAllByRole('button', { name: LOCK, pressed: true })).toHaveLength(2);
    expect(screen.getByText('2 meals locked. Unlocked meals will be regenerated.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /regenerate unlocked/i })).toBeInTheDocument();
    // The hint renders its text only while open.
    await user.click(screen.getByRole('button', { name: 'About locking and regenerating' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/^Lock the meals you want to keep/);
    expect(document.body.innerHTML).not.toMatch(/freez|frozen/i);
  });

  const withLeftover = {
    plan_id: 8,
    days: [
      { meals: [{ name: 'Curry', meal_type: 'hot_dinner', ingredients: [], steps: [] }] },
      {
        meals: [{
          name: 'Leftovers: Curry', meal_type: 'light_lunch', ingredients: [], steps: [],
          leftover_of: { day_index: 0, meal_index: 0 },
        }],
      },
    ],
    shopping_list: [],
  };
  const serveWithLeftover = () =>
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      return Promise.resolve({
        ok: true, status: 200, json: () => Promise.resolve(withLeftover),
      } as unknown as Response);
    });
  // The leftover's meal in the review: the button that opens its recipe.
  const leftoverMeal = () => screen.findByRole('button', { name: /Leftovers: Curry/ });

  it('shows and counts a leftover as locked with its source, as the server keeps it', async () => {
    serveWithLeftover();
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: 'Generate Plan' }));
    const leftover = await leftoverMeal();
    expect(screen.queryByText('Locked with the original meal')).not.toBeInTheDocument();

    // Only the source has a lock; the leftover follows it.
    expect(screen.getAllByRole('button', { name: LOCK })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: LOCK }));

    expect(screen.getByText('2 meals locked. Unlocked meals will be regenerated.')).toBeInTheDocument();
    // Said in text, on the leftover alone: the source's lock says it already.
    expect(within(leftover).getByText('Locked with the original meal')).toBeInTheDocument();
    expect(screen.getAllByText('Locked with the original meal')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'About locking and regenerating' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      /Leftovers have no Lock button of their own and are kept when the meal they come from is locked\.$/,
    );

    await user.click(screen.getByRole('button', { name: LOCK }));
    expect(screen.queryByText(/meals? locked/)).not.toBeInTheDocument();
    expect(screen.queryByText('Locked with the original meal')).not.toBeInTheDocument();
  });

  it('marks a locked leftover in Czech too', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    serveWithLeftover();
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: 'Vytvořit jídelníček' }));
    const leftover = await leftoverMeal();
    expect(screen.queryByText('Zamčeno s původním jídlem')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Zamknout: / }));

    expect(within(leftover).getByText('Zamčeno s původním jídlem')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'O zamykání a přegenerování' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      /Zbytky nemají vlastní tlačítko „Zamknout“ a zůstanou zachované, když zamknete jídlo, ze kterého pocházejí\.$/,
    );

    await user.click(screen.getByRole('button', { name: /^Zamknout: / }));
    expect(screen.queryByText('Zamčeno s původním jídlem')).not.toBeInTheDocument();
  });

  it('says it in Czech, with the Czech plural', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: 'Vytvořit jídelníček' }));
    await screen.findByText('Meal A');

    for (const btn of screen.getAllByRole('button', { name: /^Zamknout: / })) await user.click(btn);

    expect(screen.getAllByRole('button', { name: /^Zamknout: /, pressed: true })).toHaveLength(2);
    expect(screen.getByText('2 jídla jsou zamčená. Nezamčená jídla se přegenerují.')).toBeInTheDocument();
    // No other test sweeps the draft review in Czech (PlanDraft.test.tsx has
    // none), so check the whole page with the lock status showing. The
    // fixture's "Meal A" is model-written data shared with the English tests,
    // and its "Meal" matches the literal part of draft.mealN ("Meal {n}"),
    // which this one-day plan never renders: its columns are named by type.
    expect(untranslatedEnglishIn(document.body, undefined, ['draft.mealN'])).toEqual([]);
  });
});

describe('MealPlanner screens (the show prop)', () => {
  const plan = {
    plan_id: 81,
    start_date: null,
    confirmed: true,
    days: [{ meals: [{ name: 'Screen Soup', meal_type: 'lunch', ingredients: [], steps: [] }] }],
    shopping_list: [{ name: 'Leeks', quantity_grams: 300 }],
  };

  it('Today shows the open plan without the forms or the mode tabs', () => {
    loginUser();
    render(<MealPlanner initialPlan={plan} show="plan" />, { wrapper: createWrapper() });
    expect(screen.getByText('Screen Soup')).toBeVisible();
    expect(screen.getByRole('tab', { name: /cook now/i, hidden: true })).not.toBeVisible();
    expect(screen.getByRole('button', { name: /generate plan/i, hidden: true })).not.toBeVisible();
  });

  it('Shopping shows the household list, not the open plan or its stored list', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }]));
    render(<MealPlanner initialPlan={plan} show="shopping" />, { wrapper: createWrapper() });
    expect(await screen.findByRole('checkbox', { name: /chickpeas/i })).toBeVisible();
    expect(screen.getByText('For all planned meals')).toBeVisible();
    expect(screen.queryByText(/Leeks/)).not.toBeInTheDocument();
    expect(screen.getByText('Screen Soup')).not.toBeVisible();
    expect(screen.getByRole('tab', { name: /plan ahead/i, hidden: true })).not.toBeVisible();
  });

  it('Shopping shows an open draft what confirming it would add, not its stored list', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation(
      sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }], draftListRoute({ 81: [{ name: 'Butter', quantity_grams: 30 }] })),
    );
    render(<MealPlanner initialPlan={{ ...plan, confirmed: false }} show="shopping" />, { wrapper: createWrapper() });
    expect(await screen.findByText('Butter')).toBeVisible();
    expect(screen.queryByText(/Leeks|Chickpeas/)).not.toBeInTheDocument();
    expect(screen.queryByText('For all planned meals')).not.toBeInTheDocument();
    expect(screen.getByText('Screen Soup')).not.toBeVisible();
  });

  it('keeps the ticks while the user is away on Today', async () => {
    // The list unmounts on Today; the ticks are saved on the server.
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }]));
    const user = userEvent.setup();
    const { rerender } = render(<MealPlanner initialPlan={plan} show="shopping" />, { wrapper: createWrapper() });
    await user.click(await screen.findByRole('checkbox', { name: /^chickpeas/i }));
    rerender(<MealPlanner initialPlan={plan} show="plan" />);
    expect(screen.queryByRole('checkbox', { name: /^chickpeas/i })).not.toBeInTheDocument();
    rerender(<MealPlanner initialPlan={plan} show="shopping" />);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /^chickpeas/i })).toBeChecked());
  });

  it('with no plan, Today shows what it was given and Shopping the household list', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([{ name: 'Chickpeas', quantity_grams: 100 }]));
    const { rerender } = render(<MealPlanner show="plan" empty={<p>NOTHING_OPEN</p>} />, { wrapper: createWrapper() });
    expect(screen.getByText('NOTHING_OPEN')).toBeVisible();
    rerender(<MealPlanner show="shopping" empty={<p>NO_LIST</p>} />);
    expect(await screen.findByRole('checkbox', { name: /chickpeas/i })).toBeVisible();
    expect(screen.queryByText('NO_LIST')).not.toBeInTheDocument();
    // New ("all") never shows it: the forms are the content there.
    rerender(<MealPlanner show="all" empty={<p>NO_LIST</p>} />);
    expect(screen.queryByText('NO_LIST')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /chickpeas/i })).not.toBeInTheDocument();
  });

  it('Shopping with a draft that needs nothing says so in its own list', async () => {
    loginUser();
    mockedAuthFetch.mockImplementation(sharedServer([], draftListRoute({ 81: [] })));
    render(
      <MealPlanner initialPlan={{ ...plan, confirmed: false }} show="shopping" empty={<p>NO_LIST</p>} />,
      { wrapper: createWrapper() },
    );
    expect(await screen.findByText('This draft needs nothing from the shop.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeVisible();
    expect(screen.queryByText('NO_LIST')).not.toBeInTheDocument();
  });

  it('Today shows the plan even while the planner is in Cook Now mode', () => {
    loginUser();
    usePreferencesStore.setState({ mode: 'cook_now' });
    render(<MealPlanner initialPlan={plan} show="plan" />, { wrapper: createWrapper() });
    expect(screen.getByText('Screen Soup')).toBeVisible();
  });

  it('keeps the forms MOUNTED on the other screens (a tab switch loses nothing)', () => {
    // The same DOM node after a round trip means nothing remounted, so local
    // state below it (a Cook Now result, a request in flight) survives too.
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead' });
    const { rerender } = render(<MealPlanner show="all" />, { wrapper: createWrapper() });
    const days = screen.getByRole('spinbutton', { name: /days/i });
    rerender(<MealPlanner show="plan" />);
    expect(days).toBeInTheDocument();
    rerender(<MealPlanner show="all" />);
    expect(screen.getByRole('spinbutton', { name: /days/i })).toBe(days);
  });

  it('shows a failed regenerate on Today, where its button is', async () => {
    // The generate error box sits in the form, which Today hides. Regenerate
    // is for a plan generated here and not confirmed yet (an opened plan is
    // confirmed), so generate it on New, then move to Today.
    loginUser();
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return Promise.resolve(okEmpty());
      if (url.endsWith('/regenerate')) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ detail: 'Regeneration broke' }),
          text: () => Promise.resolve('{"detail":"Regeneration broke"}'),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true, status: 200, json: () => Promise.resolve({ ...plan, confirmed: false }),
      } as unknown as Response);
    });
    usePreferencesStore.setState({ mode: 'plan_ahead' });
    const { rerender } = render(<MealPlanner show="all" />, { wrapper: createWrapper() });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await screen.findByText('Screen Soup');
    rerender(<MealPlanner show="plan" />);
    await userEvent.click(screen.getByRole('button', { name: LOCK }));
    await userEvent.click(screen.getByRole('button', { name: /regenerate unlocked/i }));
    expect(await screen.findByText(/Regeneration broke/)).toBeVisible();
  });

  /** Generate answers a draft of `plan`; Confirm answers as `confirm` does. */
  const draftRoutes = (planId: number, confirm: () => Promise<Response> = () => Promise.resolve(okEmpty())) => {
    const ok = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);
    return (url: string) => {
      if (url.startsWith('/plan?')) return ok({ ...plan, plan_id: planId, confirmed: false });
      if (url.endsWith('/confirm')) return confirm();
      return ok(url === '/config' ? {} : []);
    };
  };

  it('Confirm on New goes on to Today with the plan, from its heading at the top, and New has the form again', async () => {
    // "Potvrdit jídelníček, then Dnes" (docs/visual-remake-inventory.md): the
    // confirmed plan stayed on New as its result.
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead' });
    mockedAuthFetch.mockImplementation(draftRoutes(82));
    window.history.replaceState(null, '', '/app/new');
    const shown = vi.fn();
    const user = userEvent.setup();
    render(<AppPlanner onShownPlan={shown} />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    const confirm = await screen.findByRole('button', { name: /confirm plan/i });
    const scrollTo = vi.spyOn(window, 'scrollTo');
    await user.click(confirm);

    await waitFor(() => expect(window.location.pathname).toBe('/app'));
    // The Confirm button went with the draft: Today's day takes the focus.
    const day = screen.getByRole('heading', { level: 2, name: dayTitleLabel(todayISO(), 0, 'en') ?? '' });
    expect(day).toHaveFocus();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(await screen.findByRole('button', { name: /un-confirm$/i })).toBeInTheDocument();
    // Still the plan the planner holds (B1).
    expect(shown).toHaveBeenLastCalledWith(82);

    // New is the form again, for the next plan.
    act(() => navigate('new'));
    expect(screen.getByRole('button', { name: /generate plan/i })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Back to the form' })).toBeNull();
    expect(screen.getByText('Screen Soup')).not.toBeVisible();
    expect(shown).toHaveBeenLastCalledWith(82);
  });

  it('leaves a user who went elsewhere while Confirm ran where they are', async () => {
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead' });
    let answer: (res: Response) => void = () => {};
    mockedAuthFetch.mockImplementation(draftRoutes(83, () => new Promise<Response>((resolve) => { answer = resolve; })));
    window.history.replaceState(null, '', '/app/new');
    const user = userEvent.setup();
    render(<AppPlanner />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await user.click(await screen.findByRole('button', { name: /confirm plan/i }));
    act(() => navigate('plans'));
    const elsewhere = document.createElement('button');
    document.body.appendChild(elsewhere);
    elsewhere.focus();

    answer(okEmpty());
    // Confirmed: New, behind Plans, has the form back.
    await waitFor(() => expect(screen.getByRole('button', { name: /generate plan/i })).toBeVisible());
    expect(window.location.pathname).toBe('/app/plans');
    expect(elsewhere).toHaveFocus();
    elsewhere.remove();

    // Today has the plan, confirmed.
    act(() => navigate('today'));
    expect(await screen.findByRole('button', { name: /un-confirm$/i })).toBeInTheDocument();
  });
});

describe('MealPlanner start date: a new plan proposes today', () => {
  // Owner feedback: the form proposed the date of the last plan, not today.
  // An opened plan seeded it, a confirmed plan left its date in it, and the
  // field was read once, on the day the screen mounted.
  const meal = { name: 'Date Soup', meal_type: 'lunch', ingredients: [], steps: [] };
  const startField = () => screen.getByLabelText('Start date') as HTMLInputElement;
  const ok = (body: unknown) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);

  beforeEach(() => {
    loginUser();
    usePreferencesStore.setState({ mode: 'plan_ahead' });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("proposes today, not the date of a confirmed plan opened here", async () => {
    mockedAuthFetch.mockImplementation((url: string) => ok(url === '/config' ? {} : []));
    const opened = { plan_id: 70, start_date: '2026-08-01', confirmed: true, days: [{ meals: [meal] }], shopping_list: [] };
    const { rerender } = render(<MealPlanner initialPlan={opened} />, { wrapper: createWrapper() });
    expect(startField().value).toBe(todayISO());

    // Un-confirmed on Today, it is a draft again, and New's form dates it by
    // its own date: Confirm must not move it to today. One instance serves
    // both screens, as in App.
    rerender(<MealPlanner initialPlan={opened} show="plan" />);
    await userEvent.click(await screen.findByRole('button', { name: /un-confirm$/i }));
    await screen.findByRole('button', { name: /confirm plan/i });
    rerender(<MealPlanner initialPlan={opened} />);
    expect(startField().value).toBe('2026-08-01');
  });

  it('proposes today again once a plan made for another date is confirmed', async () => {
    const other = addDaysISO(todayISO(), 9);
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return ok({});
      if (url.endsWith('/confirm') || url.includes('/meals')) return ok([]);
      return ok({ plan_id: 71, start_date: other, days: [{ meals: [meal] }], shopping_list: [] });
    });
    // Confirm goes on to Today, so the planner follows the URL as in App.
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner />, { wrapper: createWrapper() });
    fireEvent.change(startField(), { target: { value: other } });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await userEvent.click(await screen.findByRole('button', { name: /confirm plan/i }));
    await screen.findByRole('button', { name: /un-confirm$/i });

    // The plan keeps the date it was made for, which the server has (none is
    // sent); the next one starts today.
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/plan/71/confirm',
      expect.objectContaining({ body: JSON.stringify({ start_date: null }) }),
    );
    act(() => navigate('new'));
    expect(startField()).toBeVisible();
    expect(startField().value).toBe(todayISO());
  });

  it('keeps a cleared date through Generate: the new draft confirms unscheduled', async () => {
    // Generate is the only way the held plan changes on this screen (opening
    // another plan remounts it, App.tsx), and it sends the form's date, so
    // the pick is already the new draft's. Dropping the pick when the plan id
    // changes would show today here, and Confirm would schedule the draft.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/config') return ok({});
      if (url.endsWith('/confirm') || url.includes('/meals')) return ok([]);
      return ok({ plan_id: 72, start_date: null, days: [{ meals: [meal] }], shopping_list: [] });
    });
    // Confirm goes on to Today, so the planner follows the URL as in App.
    window.history.replaceState(null, '', '/app/new');
    render(<AppPlanner />, { wrapper: createWrapper() });
    fireEvent.change(startField(), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /generate plan/i }));
    await userEvent.click(await screen.findByRole('button', { name: /confirm plan/i }));
    await screen.findByRole('button', { name: /un-confirm$/i });

    expect(mockedAuthFetch).toHaveBeenCalledWith(
      '/plan/72/confirm',
      expect.objectContaining({ body: JSON.stringify({ start_date: null }) }),
    );
  });

  it('follows the clock: a page left open overnight proposes the new day when it comes back', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 23, 50));
    render(<MealPlanner />, { wrapper: createWrapper() });
    expect(startField().value).toBe('2026-12-18');

    // A phone resumes the page without rendering it again.
    vi.setSystemTime(new Date(2026, 11, 19, 7, 30));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(startField().value).toBe('2026-12-19');
  });
});

describe('MealPlanner: use-soon prefill (B6)', () => {
  const planResponse = {
    plan_id: 9,
    days: [{ meals: [{ name: 'Meal A', meal_type: 'dinner', ingredients: [], steps: [] }] }],
    shopping_list: [],
  };
  let fridge: object[] = [];
  beforeEach(() => {
    usePreferencesStore.setState({ ...DEFAULT_PREFERENCES, mode: 'plan_ahead' });
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    fridge = [
      { id: 1, name: 'peppers', quantity_grams: 300, need_to_use: true, expiration_date: addDaysISO(todayISO(), 2) },
      { id: 2, name: 'chicken', quantity_grams: 500, need_to_use: true, expiration_date: addDaysISO(todayISO(), 1) },
      { id: 3, name: 'carrots', quantity_grams: 600, need_to_use: false, expiration_date: addDaysISO(todayISO(), 9) },
    ];
    mockedAuthFetch.mockImplementation((url: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(url === '/fridge' ? fridge : url.startsWith('/plan?') ? planResponse : {}),
      } as unknown as Response),
    );
  });

  const sentPlan = () => {
    const call = mockedAuthFetch.mock.calls.find(([url]) => String(url).startsWith('/plan?'));
    return JSON.parse(String((call?.[1] as RequestInit).body)) as { ingredients_to_use: string[] };
  };

  it('prefills the use-up chips from the fridge, earliest date first, and sends them', async () => {
    loginUser();
    const user = userEvent.setup();
    render(<MealPlanner />, { wrapper: createWrapper() });
    expect(await screen.findByRole('button', { name: 'Remove chicken' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove peppers' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove carrots' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /generate plan/i }));
    await waitFor(() => expect(screen.getByText('Meal A')).toBeInTheDocument());
    expect(sentPlan().ingredients_to_use).toEqual(['chicken', 'peppers']);
  });

  it('keeps the chips as the user left them when the planner remounts on an opened plan', async () => {
    // App remounts the planner (its key) for every plan opened from the
    // sidebar; the form on New must come back as it was, not prefilled anew.
    loginUser();
    const user = userEvent.setup();
    const wrapper = createWrapper();
    const { unmount } = render(<MealPlanner />, { wrapper });
    await user.click(await screen.findByRole('button', { name: 'Remove chicken' }));
    await user.type(screen.getByLabelText('Ingredients to use up (this plan only)'), 'pasta{Enter}');

    unmount();
    render(<MealPlanner />, { wrapper });
    expect(await screen.findByRole('button', { name: 'Remove pasta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove peppers' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove chicken' })).not.toBeInTheDocument();
  });

  it("hands the panel's + to the form on screen on New: Plan, then Cook now after the mode tab", async () => {
    loginUser();
    window.history.replaceState(null, '', '/app/new');
    const user = userEvent.setup();
    render(<AppPlanner />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: 'Remove chicken' });
    expect(useUseUpStore.getState().target).toBe('plan_ahead');

    // Today: the planner stays mounted, its form hidden.
    act(() => navigate('today'));
    expect(useUseUpStore.getState().target).toBeNull();
    act(() => navigate('new'));
    expect(useUseUpStore.getState().target).toBe('plan_ahead');

    await user.click(screen.getByRole('tab', { name: 'Cook Now' }));
    await waitFor(() => expect(useUseUpStore.getState().target).toBe('cook_now'));
  });

  it('prefills nothing while the user has use-soon tracking off', async () => {
    // The server masks need_to_use to false then, which is all this reads.
    loginUser();
    fridge = fridge.map((item) => ({ ...item, need_to_use: false }));
    render(<MealPlanner />, { wrapper: createWrapper() });
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge'));
    await screen.findByLabelText('Ingredients to use up (this plan only)');
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
  });
});
