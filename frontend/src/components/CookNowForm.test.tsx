import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CookNowForm } from './CookNowForm';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { AuthProvider } from '../contexts/AuthContext';
import { CookTimerProvider } from '../contexts/CookTimerContext';
import { FloatingTimers } from './recipe/FloatingTimers';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import newForm from './NewForm.module.css';
import card from './MealCard.module.css';
import { setMobileViewport, setWideViewport } from '../test/media';
import { addDaysISO, todayISO } from '../utils/planDates';
import { useUseUpStore } from '../store/useUseUpStore';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../store/usePreferencesStore';
import ui from '../theme/ui.module.css';
import floating from './FloatingAlert.module.css';

vi.mock('./Rests', () => ({ RestButton: ({ mealEntryId }: { mealEntryId: number }) => <button>{`Left of ${mealEntryId}`}</button> }));
vi.mock('../api', () => ({
  authFetch: vi.fn(),
  generateRecipe: vi.fn(),
  checkEditedRecipe: vi.fn(),
  missingFromRecipe: vi.fn(),
  cookRecipe: vi.fn(),
  favoriteRecipe: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  mergeFridgeItems: vi.fn(),
  scanReceipt: vi.fn(),
  fetchHousehold: vi.fn(),
}));

import { authFetch, checkEditedRecipe, generateRecipe, cookRecipe, favoriteRecipe, fetchHousehold, missingFromRecipe } from '../api';
import * as AuthCtx from '../contexts/AuthContext';
import { PaywallError } from '../utils/httpError';
import type { AuthState } from '../types';

const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;
const mockedGenerate = generateRecipe as ReturnType<typeof vi.fn>;
const mockedCook = cookRecipe as ReturnType<typeof vi.fn>;
const mockedFavorite = favoriteRecipe as ReturnType<typeof vi.fn>;

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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

const okEmpty = () =>
  ({ ok: true, status: 200, json: () => Promise.resolve({}) }) as unknown as Response;

/** The form with the cooking timers' bubble, as the app has it. */
function renderWithTimers() {
  return render(
    <CookTimerProvider>
      <CookNowForm />
      <FloatingTimers />
    </CookTimerProvider>,
    { wrapper: createWrapper() },
  );
}

beforeEach(() => {
  localStorage.clear();
  usePreferencesStore.setState({ ...DEFAULT_PREFERENCES });
  mockedAuthFetch.mockReset();
  mockedGenerate.mockReset();
  mockedCook.mockReset();
  mockedFavorite.mockReset();
  // AuthProvider + useFridge hit authFetch; stub harmlessly.
  mockedAuthFetch.mockImplementation(() => Promise.resolve(okEmpty()));
});

describe('CookNowForm', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('leaves no untranslated English when switched to Czech', () => {
    // Exact dictionary comparison, not a "looks English" regex. Only sees what
    // is RENDERED — the generated-recipe branch is covered by the next case.
    loginUser();
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    render(<CookNowForm />, { wrapper: createWrapper() });
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it('stays translated once a recipe is generated, and after cooking it', async () => {
    // The branch the case above cannot reach. It hid TWO raw English literals
    // ("Edit", "✓ Cooked") through a full review of this slice, and the
    // comment that used to sit above claimed they were "covered above" — they
    // were not; this was the file's only Czech-locale test.
    loginUser();
    const czechRecipe = {
      name: 'Rajská polévka',
      meal_type: 'soup',
      meal_type_label: 'Polévka',
      ingredients: [{ name: 'rajčata', quantity_grams: 300, is_spice: false }],
      steps: ['Vařit', 'Podávat'],
      total_time_minutes: 20,
    };
    // A left-out count, so the Czech plural line is part of what is checked.
    mockedGenerate.mockResolvedValueOnce({ recipe: czechRecipe, generation_id: 7, past_dated_left_out: 3 });
    mockedCook.mockResolvedValueOnce({ id: 42, name: 'Rajská polévka', is_favorite: false });
    useLocaleStore.setState({ locale: 'cs', explicit: true });

    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });
    await user.click(screen.getByRole('button', { name: 'Vytvořit recept' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Rajská polévka' })).toBeInTheDocument(),
    );
    expect(
      screen.getByText('Vynechali jsme 3 položky po uvedeném datu. Zkontrolujte je v sekci Lednice.'),
    ).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);

    // …and the post-cook state, which swaps the button row for a "Cooked" mark.
    await user.click(screen.getByRole('button', { name: 'Označit jako uvařené' }));
    await waitFor(() => expect(screen.getByText(/Uvařeno/)).toBeInTheDocument());
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it('says when a past-dated fridge item was left out of the recipe, and drops it on the next generate', async () => {
    loginUser();
    const recipe = {
      name: 'Porridge',
      meal_type: 'breakfast',
      ingredients: [{ name: 'oats', quantity_grams: 100, is_spice: false }],
      steps: ['Cook'],
    };
    mockedGenerate
      .mockResolvedValueOnce({ recipe, generation_id: 1, past_dated_left_out: 1 })
      .mockResolvedValueOnce({ recipe, generation_id: 2 });
    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });
    const line = '1 item past its date was left out. Check it in the Fridge panel.';

    await user.click(screen.getByRole('button', { name: 'Generate recipe' }));
    await waitFor(() => expect(screen.getByText(line)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    await user.click(screen.getByRole('button', { name: 'Generate recipe' }));
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Porridge' })).toBeInTheDocument());
    expect(screen.queryByText(line)).not.toBeInTheDocument();
  });

  it("keeps the featured chips when the field's label is clicked", async () => {
    // The label used to wrap the chip field, so it addressed the first chip's
    // x button: a click on the words, or on a chip's name, removed that chip.
    loginUser();
    mockedAuthFetch.mockImplementation(() => Promise.resolve(okEmpty()));
    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });
    await user.type(screen.getByPlaceholderText('Type an ingredient and press Enter'), 'pumpkin{Enter}');
    expect(screen.getByRole('button', { name: 'Remove pumpkin' })).toBeInTheDocument();

    await user.click(screen.getByText('Ingredients to feature'));
    await user.click(screen.getByText('pumpkin'));

    expect(screen.getByRole('button', { name: 'Remove pumpkin' })).toBeInTheDocument();
    // And the field keeps its name once the placeholder is gone.
    expect(screen.getByRole('textbox', { name: 'Ingredients to feature' })).toBeInTheDocument();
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
    render(<CookNowForm />, { wrapper: createWrapper() });
    await waitFor(() => expect(mockedAuthFetch).toHaveBeenCalledWith('/fridge'));

    await user.type(screen.getByPlaceholderText('Type an ingredient and press Enter'), 'milk');
    expect(await screen.findByRole('option', { name: 'oat milk' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'old milk' })).not.toBeInTheDocument();
  });

  it('keeps full-width fields inside their container on narrow screens (#10)', () => {
    // These fields are `width: "100%"` plus their own padding, under the
    // default content-box model that adds padding on top of 100% — pushing
    // them past the container's right edge on mobile. border-box makes
    // width:100% inclusive of padding/border instead.
    loginUser();
    render(<CookNowForm />, { wrapper: createWrapper() });

    expect(screen.getByLabelText('Meal type')).toHaveClass(newForm.field);
    expect(screen.getByLabelText('People')).toHaveClass(newForm.count);
    expect(screen.getByLabelText('Taste preferences (comma separated)')).toHaveClass(newForm.field);
    expect(screen.getByLabelText('Note (optional)')).toHaveClass(newForm.field);
    // jsdom applies no module CSS, so read the rules from the module itself.
    const css = readFileSync(resolve(process.cwd(), 'src/components/NewForm.module.css'), 'utf-8');
    for (const selector of ['.field', '.count']) {
      const start = css.indexOf(`${selector} {`);
      expect(css.slice(start, css.indexOf('}', start))).toContain('box-sizing: border-box');
    }
  });

  it('generates a recipe and displays it', async () => {
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Quick Soup',
        meal_type: 'soup',
        meal_type_label: 'Soup',
        ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
        steps: ['Simmer', 'Serve'],
        total_time_minutes: 20,
      },
      generation_id: 7,
    });

    render(<CookNowForm />, { wrapper: createWrapper() });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText(/meal type/i), 'soup');
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /quick soup/i })).toBeInTheDocument(),
    );
    // slot_layout enforces the user-chosen meal_type on the backend.
    expect(mockedGenerate).toHaveBeenCalledTimes(1);
    const call = mockedGenerate.mock.calls[0][0];
    expect(call.meal_type).toBe('soup');
  });

  it('calls cookRecipe with the same request + recipe when Mark cooked is clicked', async () => {
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Quick Soup',
        meal_type: 'soup',
        meal_type_label: 'Soup',
        ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
        steps: ['Simmer'],
      },
      generation_id: 7,
    });
    mockedCook.mockResolvedValueOnce({
      id: 42,
      day_index: 1,
      meal_index: 1,
      name: 'Quick Soup',
      meal_type: 'soup',
      cooked_at: '2026-04-23T10:00:00Z',
      is_favorite: false,
    });

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => screen.getByRole('button', { name: /mark as cooked/i }));

    await user.click(screen.getByRole('button', { name: /mark as cooked/i }));

    await waitFor(() => expect(mockedCook).toHaveBeenCalledTimes(1));
    const payload = mockedCook.mock.calls[0][0];
    expect(payload.meal_type).toBe('main_course');  // default
    expect(payload.recipe.name).toBe('Quick Soup');
    // The generation id from /generate rides back so the server can link edits.
    expect(payload.generation_id).toBe(7);

    await waitFor(() => expect(screen.getByText(/✓ cooked/i)).toBeInTheDocument());
  });

  it('threads generation_id into the favorite payload when the star is clicked', async () => {
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Quick Soup',
        meal_type: 'soup',
        meal_type_label: 'Soup',
        ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
        steps: ['Simmer'],
      },
      generation_id: 7,
    });
    mockedFavorite.mockResolvedValueOnce({
      id: 99,
      day_index: 1,
      meal_index: 1,
      name: 'Quick Soup',
      meal_type: 'soup',
      cooked_at: null,
      is_favorite: true,
    });

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => screen.getByRole('switch', { name: /add to cookbook/i }));

    await user.click(screen.getByRole('switch', { name: /add to cookbook/i }));

    await waitFor(() => expect(mockedFavorite).toHaveBeenCalledTimes(1));
    const payload = mockedFavorite.mock.calls[0][0];
    expect(payload.recipe.name).toBe('Quick Soup');
    // Same edit-telemetry linkage as the cook path.
    expect(payload.generation_id).toBe(7);
  });

  it('stars the recipe that is on screen, not the form as it now reads', async () => {
    // The star used to build its payload from LIVE form state (`mealType`,
    // `peopleCount`) while `recipe` was whatever /generate returned. Touch the
    // meal-type select after generating and the server's
    // `recipe.meal_type must match meal_type` guard 400s — the star just went
    // dead. /recipe/cook never had this: it sends `pendingRequest`, the frozen
    // request that produced the recipe. The star now does the same.
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Quick Soup',
        meal_type: 'soup',
        meal_type_label: 'Soup',
        ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
        steps: ['Simmer for 10 minutes'],
      },
      generation_id: 7,
    });
    mockedFavorite.mockResolvedValueOnce({
      id: 99, day_index: 1, meal_index: 1, name: 'Quick Soup',
      meal_type: 'soup', cooked_at: null, is_favorite: true,
    });

    renderWithTimers();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Meal type'), 'soup');
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await user.click(await screen.findByRole('button', { name: '10 minutes' }));

    // The user starts on the NEXT recipe's form, and a running timer's bubble
    // brings the soup back over it: the one way to the old recipe now that the
    // recipe takes the form's place.
    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    await user.selectOptions(screen.getByLabelText('Meal type'), 'dessert');
    const people = screen.getByLabelText('People');
    await user.clear(people);
    await user.type(people, '5');
    await user.click(screen.getByRole('button', { name: 'Back to cooking Quick Soup' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close cooking mode' }));

    await user.click(screen.getByRole('switch', { name: /add to cookbook/i }));

    await waitFor(() => expect(mockedFavorite).toHaveBeenCalledTimes(1));
    const payload = mockedFavorite.mock.calls[0][0];
    // Both fields describe the recipe being starred, so both come from the
    // frozen request. meal_type is the one the server rejects on; people_count
    // is the silent half — it decides the servings stored on the cookbook row.
    expect(payload.meal_type).toBe('soup');
    expect(payload.meal_type).toBe(payload.recipe.meal_type);
    expect(payload.people_count).toBe(2);
    expect(screen.getByText('· 2 people')).toBeInTheDocument();
  });

  it('reports a failed star instead of doing nothing', async () => {
    // useFavoriteRecipe's error was rendered nowhere, so any rejection — the
    // 400 above, an expired session, an offline box — presented as a control
    // that simply does not work. generate and cook both surface theirs.
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Quick Soup',
        meal_type: 'soup',
        meal_type_label: 'Soup',
        ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
        steps: ['Simmer'],
      },
      generation_id: 7,
    });
    mockedFavorite.mockRejectedValueOnce(new Error('Recipe favorite failed: 400 - nope'));

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => screen.getByRole('switch', { name: /add to cookbook/i }));

    await user.click(screen.getByRole('switch', { name: /add to cookbook/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't save to your cookbook/i);
    // Still unstarred — the alert explains why rather than the star lying.
    expect(screen.getByRole('switch', { name: /add to cookbook/i })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('clears a stale star error when the next recipe is generated', async () => {
    // The alert lives in the recipe card, which survives a re-generate. Without
    // an explicit reset, a failure on recipe A would still be on screen under
    // recipe B, blaming it for something that never happened to it.
    loginUser();
    const recipe = (name: string) => ({
      name, meal_type: 'soup', meal_type_label: 'Soup',
      ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
      steps: ['Simmer'],
    });
    mockedGenerate
      .mockResolvedValueOnce({ recipe: recipe('Quick Soup'), generation_id: 7 })
      .mockResolvedValueOnce({ recipe: recipe('Slow Soup'), generation_id: 8 });
    mockedFavorite.mockRejectedValueOnce(new Error('Recipe favorite failed: 400 - nope'));

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => screen.getByRole('switch', { name: /add to cookbook/i }));
    await user.click(screen.getByRole('switch', { name: /add to cookbook/i }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Slow Soup' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('collects "ingredients to avoid" as chips and sends them in the request', async () => {
    // Ticket #2 (mealbot-tickets): the avoid field now uses the same chip input as
    // "ingredients to feature". Each committed chip must land in avoid_ingredients.
    loginUser();
    // Diets, allergens and avoid-chips are only sent after the consent
    // (HealthConsentCheckbox), so this runs as a consenting user.
    localStorage.setItem('mealbot_health_consent', 'true');
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Bowl',
        meal_type: 'main_course',
        meal_type_label: 'Main course',
        ingredients: [],
        steps: ['Toss'],
      },
      generation_id: null,
    });

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.type(
      screen.getByPlaceholderText(/to avoid and press enter/i),
      'peanuts{Enter}cilantro{Enter}',
    );
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));

    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(1));
    const call = mockedGenerate.mock.calls[0][0];
    expect(call.avoid_ingredients).toEqual(['peanuts', 'cilantro']);
  });

  it('sends stock_only once the fridge-only switch is on', async () => {
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Bowl',
        meal_type: 'main_course',
        meal_type_label: 'Main course',
        ingredients: [],
        steps: ['Toss'],
      },
      generation_id: null,
    });

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const onlyFridge = screen.getByRole('switch', { name: "Only use what's in the fridge" });
    expect(onlyFridge).not.toBeChecked();
    await user.click(onlyFridge);
    expect(onlyFridge).toBeChecked();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));

    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(1));
    expect(mockedGenerate.mock.calls[0][0].stock_only).toBe(true);
  });

  it('waits on its own screen showing what was sent, then shows the recipe', async () => {
    loginUser();
    let finish: (value: unknown) => void = () => {};
    mockedGenerate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));

    render(<CookNowForm />, { wrapper: createWrapper() });
    const generate = screen.getByRole('button', { name: /generate recipe/i });
    const scrollTo = vi.spyOn(window, 'scrollTo');
    // Synchronous, so no timer can run before the next line.
    generate.focus();
    fireEvent.click(generate);
    // Not at once: a quick refusal must not flash the wait screen.
    expect(screen.queryByRole('heading', { name: 'Making your recipe' })).toBeNull();

    const title = await screen.findByRole('heading', { name: 'Making your recipe' }, { timeout: 3000 });
    // The focus moves in a passive effect after the wait screen's timer, so
    // the heading can be in the DOM a moment before it has the focus. CI hit
    // that gap once (#695): wait for the focus itself.
    await waitFor(() => expect(title).toHaveFocus());
    expect(generate).not.toBeVisible();
    // The wait takes the form's place from the top, not part way down where
    // a phone was scrolled to Generate.
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    const asked = screen.getByRole('region', { name: 'Your request' });
    const pairs = [...asked.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    expect(pairs).toEqual(expect.arrayContaining([
      ['Meal type', 'Main course'],
      ['People', '2'],
      ['Only from the fridge', 'No'],
    ]));
    expect(screen.getByText('Nothing is taken from the fridge until you mark the recipe as cooked.')).toBeVisible();

    const fill = screen.getByRole('progressbar', { name: 'Making your recipe' }).firstElementChild as HTMLElement;
    expect(parseFloat(fill.style.width)).toBeLessThan(90);
    scrollTo.mockClear();
    finish({
      recipe: { name: 'Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] },
      generation_id: null,
    });
    // The bar fills up first, the recipe held back under it (useWaitScreen).
    await waitFor(() => expect(fill.style.width).toBe('100%'));
    expect(screen.queryByText('Bowl')).toBeNull();
    const recipeTitle = await screen.findByRole('heading', { name: 'Bowl' });
    expect(screen.queryByRole('heading', { name: 'Making your recipe' })).toBeNull();
    // The recipe takes the form's place, from the top of the page: left under
    // the form, it sat below the fold of a phone scrolled to Generate.
    expect(generate).not.toBeVisible();
    // Same gap on the way out (useFocusAfterWait is an effect too).
    await waitFor(() => expect(recipeTitle).toHaveFocus());
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('goes back from the recipe to the form as it was left, for the next one', async () => {
    loginUser();
    const bowl = { name: 'Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] };
    mockedGenerate.mockResolvedValue({ recipe: bowl, generation_id: null });
    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });
    await user.type(screen.getByLabelText('Ingredients to feature'), 'leek{Enter}');
    const generate = screen.getByRole('button', { name: /generate recipe/i });
    await user.click(generate);

    const title = await screen.findByRole('heading', { name: 'Bowl' });
    expect(generate).not.toBeVisible();
    // No wait screen for an instant answer: the focus was on Generate, hidden
    // with the form, and moves to the recipe.
    await waitFor(() => expect(title).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    expect(generate).toBeVisible();
    expect(title).not.toBeVisible();
    expect(screen.getByRole('button', { name: /remove leek/i })).toBeVisible();
    expect(screen.getByText(/generate one recipe for what you're cooking/i)).toHaveFocus();

    await user.click(generate);
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(2));
    expect(mockedGenerate.mock.calls[1][0].ingredients_to_use).toEqual(['leek']);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Bowl' })).toBeVisible());
    expect(generate).not.toBeVisible();
  });

  it("brings the recipe back with cook mode when its timer's bubble is tapped from the form", async () => {
    // Cook mode lives in the recipe card; behind the form it would open over a
    // hidden card, without its scroll lock (ModalShell skips hidden screens).
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: { name: 'Quick Soup', meal_type: 'soup', meal_type_label: 'Soup', ingredients: [], steps: ['Simmer for 10 minutes'] },
      generation_id: 7,
    });
    renderWithTimers();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await user.click(await screen.findByRole('button', { name: '10 minutes' }));
    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    expect(screen.getByRole('heading', { name: 'Quick Soup', hidden: true })).not.toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Back to cooking Quick Soup' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Quick Soup' })).toBeVisible();
    expect(screen.getByRole('button', { name: /generate recipe/i, hidden: true })).not.toBeVisible();
  });

  it('tells someone alone that their saved allergies are not used, and sends them once added', async () => {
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
    mockedGenerate.mockResolvedValue({
      recipe: { name: 'Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] },
      generation_id: null,
    });
    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add the saved ones' }));
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(1));
    expect(mockedGenerate.mock.calls[0][0].allergens).toEqual(['eggs']);
    act(() => usePreferencesStore.getState().reset());
  });

  it('cooks for the members ticked, and leaves eaters out while everyone is', async () => {
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({
      userId: 1,
      healthConsent: true,
      householdsEnabled: true,
    } as unknown as AuthState);
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [
        { id: 1, email: 'me@example.com', profile: null, needs_consent: false },
        {
          id: 2, email: 'partner@example.com', needs_consent: false,
          profile: { diet_types: [], allergens: ['eggs'], avoid_ingredients: [], traces: ['eggs'], updated_at: null },
        },
      ],
      invites: [],
      max_members: 6,
      max_live_invites: 3,
    });
    mockedGenerate.mockResolvedValue({
      recipe: { name: 'Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] },
      generation_id: null,
    });
    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /generate recipe/i }));
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(1));
    expect(mockedGenerate.mock.calls[0][0].eaters).toBeUndefined();
    // Saved about the partner, who eats it too.
    expect(await screen.findByText(/^Even traces must be avoided: Eggs\./)).toBeInTheDocument();
    // Unticked since, for a plan: this recipe was still made for them.
    act(() => usePreferencesStore.setState({ leftOut: ['m2'] }));
    expect(screen.getByText(/^Even traces must be avoided: Eggs\./)).toBeInTheDocument();
    act(() => usePreferencesStore.setState({ leftOut: [] }));

    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    await user.click(screen.getByLabelText('partner@example.com'));
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(2));
    expect(mockedGenerate.mock.calls[1][0].eaters).toEqual([1]);
    expect(await screen.findByText('Bowl')).toBeInTheDocument();
    expect(screen.queryByText(/^Even traces/)).toBeNull();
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
    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();

    expect(await screen.findByRole('checkbox', { name: /i consent/i })).not.toBeChecked();
    expect(screen.getByRole('button', { name: /generate recipe/i })).toBeDisabled();

    await user.click(screen.getByLabelText('me@example.com (you)'));

    expect(screen.queryByRole('checkbox', { name: /i consent/i })).toBeNull();
    expect(screen.getByRole('button', { name: /generate recipe/i })).toBeEnabled();
  });

  it('sends the selected diet_types + allergens (and no legacy diet_type) in the generate request', async () => {
    // The FE->BE contract line for safety-relevant allergen data: a click on a
    // diet/allergen chip must land in the outgoing SingleRecipeRequest so the
    // backend's deterministic allergen screen actually sees it. buildRequest is
    // the one link the isolated component/store tests don't cover.
    loginUser();
    // Diets, allergens and avoid-chips are only sent after the consent
    // (HealthConsentCheckbox), so this runs as a consenting user.
    localStorage.setItem('mealbot_health_consent', 'true');
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Veg Bowl',
        meal_type: 'main_course',
        meal_type_label: 'Main course',
        ingredients: [],
        steps: ['Toss'],
      },
      generation_id: null,
    });

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit diets and allergies' }));
    await user.click(screen.getByRole('button', { name: 'Vegan' }));
    await user.click(screen.getByRole('button', { name: 'Peanuts' }));
    await user.click(screen.getByRole('checkbox', { name: 'Avoid traces too' }));
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));

    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(1));
    const call = mockedGenerate.mock.calls[0][0];
    expect(call.diet_types).toEqual(['vegan']);
    expect(call.allergens).toEqual(['peanuts']);
    expect(call.traces).toEqual(['peanuts']);
    expect(await screen.findByText(/^Even traces must be avoided: Peanuts\./)).toBeInTheDocument();
    act(() => usePreferencesStore.getState().reset());
    // The multi-select UI no longer sends the legacy scalar — backend reconciles.
    expect(call.diet_type).toBeUndefined();
  });

  it('starts with the diets, allergies and avoided food chosen in Plan ahead, and shares them back', async () => {
    loginUser();
    localStorage.setItem('mealbot_health_consent', 'true');
    usePreferencesStore.setState({ dietTypes: ['vegan'], allergens: ['peanuts'], avoidIngredients: 'celery, kiwi' });
    mockedGenerate.mockResolvedValueOnce({
      recipe: { name: 'Veg Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] },
      generation_id: null,
    });
    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit diets and allergies' }));
    await user.click(screen.getByRole('button', { name: 'Fish' }));
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));

    await waitFor(() => expect(mockedGenerate).toHaveBeenCalledTimes(1));
    expect(mockedGenerate.mock.calls[0][0]).toMatchObject({
      diet_types: ['vegan'],
      allergens: ['peanuts', 'fish'],
      avoid_ingredients: ['celery', 'kiwi'],
    });
    expect(usePreferencesStore.getState().allergens).toEqual(['peanuts', 'fish']);
  });

  it('asks for consent and holds Generate while a diet is picked without it', async () => {
    // GDPR Art. 9: diets and allergens go out only after the explicit consent.
    // The server 403s anyway; this is the proactive half. No diet, no question.
    loginUser();
    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    const generate = screen.getByRole('button', { name: /generate recipe/i });
    expect(screen.queryByRole('checkbox', { name: /i consent/i })).toBeNull();
    expect(generate).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Edit diets and allergies' }));
    await user.click(screen.getByRole('button', { name: 'Halal' }));
    expect(screen.getByRole('checkbox', { name: /i consent/i })).not.toBeChecked();
    expect(generate).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Halal' }));
    expect(screen.queryByRole('checkbox', { name: /i consent/i })).toBeNull();
    expect(generate).toBeEnabled();
  });

  it('surfaces generation errors inline without clearing the form', async () => {
    loginUser();
    mockedGenerate.mockRejectedValueOnce(new Error('LLM down'));

    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/llm down/i),
    );
    // No recipe card rendered on error.
    expect(screen.queryByRole('button', { name: /mark as cooked/i })).toBeNull();
  });

  it('leaves a missing subscription to the paywall', async () => {
    loginUser();
    mockedGenerate.mockRejectedValueOnce(new PaywallError());
    render(<CookNowForm />, { wrapper: createWrapper() });
    const generate = screen.getByRole('button', { name: /generate recipe/i });
    await userEvent.setup().click(generate);
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalled());
    await waitFor(() => expect(generate).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hints that the avoid list is not checked, from outside the field label', async () => {
    loginUser();
    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });
    // Bound by htmlFor, so the label still names exactly one control: the chip
    // input, not the hint button next to it.
    expect(screen.getByLabelText('Ingredients to avoid')).toBe(
      screen.getByPlaceholderText(/to avoid and press enter/i),
    );
    await user.click(screen.getByRole('button', { name: 'About the avoid list' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/nothing checks the recipe afterwards/i);
  });

  it('explains Mark as cooked only while the recipe can still be marked', async () => {
    loginUser();
    mockedGenerate.mockResolvedValueOnce({
      recipe: {
        name: 'Quick Soup',
        meal_type: 'soup',
        meal_type_label: 'Soup',
        ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
        steps: ['Simmer'],
      },
      generation_id: 7,
    });
    mockedCook.mockResolvedValueOnce({
      id: 42,
      day_index: 1,
      meal_index: 1,
      name: 'Quick Soup',
      meal_type: 'soup',
      cooked_at: '2026-04-23T10:00:00Z',
      is_favorite: false,
    });
    const hint = () => screen.queryByRole('button', { name: 'About marking as cooked' });

    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });
    expect(hint()).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await user.click(await screen.findByRole('button', { name: 'About marking as cooked' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(/there is no undo/i);

    // Editing hides the button row. The shared editor carries no plan-only
    // ingredient hint here: in Cook Now the edited recipe IS what gets debited.
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(hint()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About editing ingredients' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: /mark as cooked/i }));
    await screen.findByText(/✓ cooked/i);
    expect(hint()).not.toBeInTheDocument();
  });
});

describe('the Cook now result', () => {
  const soup = {
    name: 'Quick Soup',
    meal_type: 'soup',
    meal_type_label: 'Soup',
    ingredients: [{ name: 'chicken', quantity_grams: 200, is_spice: false }],
    steps: ['Simmer', 'Serve'],
    total_time_minutes: 20,
  };

  async function showRecipe(extra: Record<string, unknown> = {}) {
    loginUser();
    mockedGenerate.mockResolvedValueOnce({ recipe: soup, generation_id: 7, ...extra });
    render(<CookNowForm />, { wrapper: createWrapper() });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    const title = await screen.findByRole('heading', { name: 'Quick Soup' }, { timeout: 3000 });
    const article = title.closest('article');
    if (!article) throw new Error('the recipe is not an article');
    return { user, title, article };
  }

  // jsdom applies no module CSS, so a rule is read from the sheet itself.
  const sheet = readFileSync(resolve(process.cwd(), 'src/components/MealCard.module.css'), 'utf-8');
  const moduleRule = (selector: string) => {
    const at = sheet.indexOf(`${selector} {`);
    return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
  };

  it('is the recipe article of the day on a desktop: meta, a large title, ingredients beside steps', async () => {
    const { title, article } = await showRecipe();
    expect(article).toHaveClass(card.article, card.wide);
    expect(article.getAttribute('style')).toBeNull();
    expect(title).toHaveClass(card.title, card.titleWide);
    expect(within(article).getByText('Soup').parentElement).toHaveClass(card.meta);
    const [ingredients, steps] = within(article).getAllByRole('heading', { level: 4 });
    expect(ingredients).toHaveTextContent('Ingredients');
    expect(ingredients).toHaveClass(card.sectionLabel);
    expect(steps).toHaveTextContent('Steps');
    expect(ingredients.closest('section')?.parentElement).toHaveClass(card.columns);
    const start = within(article).getByRole('button', { name: 'Start cooking' });
    expect(start).toHaveClass(ui.primary);
    expect(start.parentElement).toHaveClass(card.actions);
    expect(start.parentElement).not.toHaveClass(card.footer);
  });

  it('keeps its actions in the flow on a phone, clear of the tab bar', async () => {
    // MealCard's sticky footer belongs to a recipe screen with no tab bar; on
    // New it would stick behind the fixed tab bar and the feedback bubble.
    setMobileViewport(true);
    const { title, article } = await showRecipe();
    expect(article).not.toHaveClass(card.wide);
    expect(title).not.toHaveClass(card.titleWide);
    const start = within(article).getByRole('button', { name: 'Start cooking' });
    expect(start).toHaveClass(ui.primary, ui.tall);
    expect(start.parentElement).toHaveClass(card.actions);
    expect(start.parentElement).not.toHaveClass(card.footer);
    expect(within(article).getByRole('button', { name: /mark as cooked/i }).parentElement?.parentElement).toBe(start.parentElement);
  });

  it('says on an accent line what was left out past its date', async () => {
    const { article } = await showRecipe({ past_dated_left_out: 2 });
    const note = within(article).getByText('2 items past their date were left out. Check them in the Fridge panel.');
    expect(note).toHaveClass(card.notice);
    expect(moduleRule('.article .notice')).toMatch(/background: var\(--accent-soft\)/);
    expect(moduleRule('.article .notice')).toMatch(/color: var\(--accent-text\)/);
  });

  it('shows a failed cook on its own line after the buttons, so none of them moves', async () => {
    mockedCook.mockRejectedValueOnce(new Error('Fridge write failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { user, article } = await showRecipe();
    const cook = within(article).getByRole('button', { name: /mark as cooked/i });
    await user.click(cook);
    const alert = await within(article).findByRole('alert');
    expect(alert).toHaveTextContent('Fridge write failed');
    expect(alert).toHaveClass(card.error);
    expect(cook.parentElement?.parentElement?.lastElementChild).toBe(alert);
    expect(moduleRule('.article .error')).toMatch(/flex-basis: 100%/);
  });

  it('keeps the no-undo hint with Mark as cooked when the row wraps', async () => {
    const { article } = await showRecipe();
    const cook = within(article).getByRole('button', { name: /mark as cooked/i });
    expect(cook.parentElement).toHaveClass(card.group);
    expect(cook.parentElement).toContainElement(within(article).getByRole('button', { name: 'About marking as cooked' }));
    expect(moduleRule('.group')).toMatch(/display: inline-flex/);
  });

  it('does not bring back a failed cook once the recipe is edited', async () => {
    mockedCook.mockRejectedValueOnce(new Error('Fridge write failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { user, article } = await showRecipe();
    await user.click(within(article).getByRole('button', { name: /mark as cooked/i }));
    await within(article).findByRole('alert');
    await user.click(within(article).getByRole('button', { name: 'Edit' }));
    await user.click(within(article).getByRole('button', { name: 'Save' }));
    expect(within(article).getByRole('button', { name: /mark as cooked/i })).toBeInTheDocument();
    expect(within(article).queryByRole('alert')).toBeNull();
  });

  it('floats a failed star over the page, so nothing in the recipe moves, until dismissed', async () => {
    mockedFavorite.mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { user, article } = await showRecipe();
    await user.click(within(article).getByRole('switch', { name: /add to cookbook/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't save to your cookbook");
    expect(article).not.toContainElement(alert);
    // FloatingAlert.test.tsx reads the rule that floats it.
    expect(alert).toHaveClass(floating.alert);
    await user.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('puts the Cooked line where the actions were and gives it the focus', async () => {
    mockedCook.mockResolvedValueOnce({ id: 42, name: 'Quick Soup', is_favorite: false });
    const { user, article } = await showRecipe();
    await user.click(within(article).getByRole('button', { name: /mark as cooked/i }));
    const line = await within(article).findByText('✓ Cooked');
    expect(line).toHaveClass(card.state);
    expect(line).toHaveFocus();
    expect(line.nextElementSibling).toBe(within(article).getByRole('button', { name: 'Left of 42' }));
    expect(within(article).queryByRole('button', { name: 'Start cooking' })).toBeNull();
    expect(within(article).queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

describe('an edited Cook now recipe', () => {
  const recipe = {
    name: 'Soup',
    meal_type: 'soup',
    meal_type_label: 'Soup',
    ingredients: [{ name: 'rice', quantity_grams: 100, is_spice: false }],
    steps: ['Cook'],
    total_time_minutes: 20,
  };
  const check = vi.mocked(checkEditedRecipe);

  async function edit(locale: 'en' | 'cs' = 'en', untick?: string) {
    loginUser();
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({ userId: 1, healthConsent: true, householdsEnabled: Boolean(untick) } as unknown as AuthState);
    useLocaleStore.setState({ locale, explicit: true });
    mockedGenerate.mockResolvedValue({ recipe, generation_id: 7 });
    render(<CookNowForm />, { wrapper: createWrapper() });
    if (untick) await userEvent.click(await screen.findByLabelText(untick));
    await userEvent.click(screen.getByRole('button', { name: locale === 'cs' ? 'Vytvořit recept' : 'Generate recipe' }));
    await userEvent.click(await screen.findByRole('button', { name: locale === 'cs' ? 'Upravit' : 'Edit' }));
    const name = screen.getByDisplayValue('rice');
    await userEvent.clear(name);
    await userEvent.type(name, 'cream');
    await userEvent.click(screen.getByRole('button', { name: locale === 'cs' ? /^Uložit/ : /^Save/ }));
  }

  beforeEach(() => {
    check.mockReset();
  });

  it('is checked against what it was made for, and warns in the words of a recipe', async () => {
    usePreferencesStore.setState({ allergens: ['milk'], avoidIngredients: 'okra' });
    check.mockResolvedValue([{ allergen: 'milk', label: 'Milk', ingredient: 'cream', source: 'ingredient' }]);
    await edit();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('this recipe contains Milk / dairy');
    expect(alert).toHaveTextContent('This recipe was meant to avoid that.');
    expect(check.mock.calls[0][0]).toEqual({
      meal_type: 'main_course',
      diet_types: [],
      allergens: ['milk'],
      recipe: { ...recipe, ingredients: [{ name: 'cream', quantity_grams: 100, is_spice: false }] },
    });
    // The edit counts either way.
    expect(screen.getByText('cream', { selector: 'article *' })).toBeInTheDocument();
    await userEvent.click(within(alert).getByRole('button'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is checked against a diet without an allergy too', async () => {
    usePreferencesStore.setState({ dietTypes: ['dairy_free'] });
    check.mockResolvedValue([]);
    await edit();
    await waitFor(() => expect(check).toHaveBeenCalled());
    expect(check.mock.calls[0][0]).toMatchObject({ diet_types: ['dairy_free'] });
  });

  it('keeps the edit and says so when the check did not run', async () => {
    usePreferencesStore.setState({ allergens: ['milk'] });
    check.mockRejectedValue(new Error('offline'));
    await edit('cs');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Tato úprava nebyla zkontrolována na alergie.');
    expect(alert).toHaveTextContent('Kontrola se nepovedla');
    expect(untranslatedEnglishIn(alert)).toEqual([]);
    expect(screen.getByText('cream', { selector: 'article *' })).toBeInTheDocument();
  });

  it('is checked for a child without an account although the form names no allergy', async () => {
    vi.mocked(fetchHousehold).mockResolvedValue({
      members: [{ id: 1, email: 'me@example.com', profile: null, needs_consent: false }],
      people: [5, 6].map((id) => ({
        id, name: `Child ${id}`, born: '2020-01-01', diet_hidden: false, diet_yours: true,
        diet: { diet_types: [], allergens: [], avoid_ingredients: [], updated_at: null },
      })),
      invites: [], max_members: 6, max_live_invites: 3,
    });
    check.mockResolvedValue([{ allergen: 'child', label: 'Not for a child this young', ingredient: 'cream', source: 'ingredient' }]);
    await edit('en', 'Child 6');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not for the youngest child who eats this:');
    expect(mockedGenerate.mock.lastCall?.[0]).toMatchObject({ people: [5] });
    expect(check.mock.calls[0][0]).toMatchObject({ people: [5] });
  });

  it('asks nothing when the recipe was made for no allergy', async () => {
    await edit();
    expect(await screen.findByText('cream', { selector: 'article *' })).toBeInTheDocument();
    expect(check).not.toHaveBeenCalled();
  });
});

describe("Something's missing on a Cook now recipe", () => {
  const recipe = {
    name: 'Kari', meal_type: 'soup', meal_type_label: 'Soup',
    ingredients: [{ name: 'limetka', quantity_grams: 65, is_spice: false }],
    steps: ['Cook'], total_time_minutes: 20,
  };
  const lemon = { ...recipe, ingredients: [{ name: 'citron', quantity_grams: 60, is_spice: false }] };
  const button = () => screen.queryByRole('button', { name: "Something's missing" });

  async function generated() {
    loginUser();
    vi.spyOn(AuthCtx, 'useAuth').mockReturnValue({ userId: 1, healthConsent: true, householdsEnabled: false } as unknown as AuthState);
    mockedGenerate.mockResolvedValue({ recipe, generation_id: 7 });
    render(<CookNowForm />, { wrapper: createWrapper() });
    await userEvent.click(screen.getByRole('button', { name: 'Generate recipe' }));
    await screen.findByText('limetka', { selector: 'article *' });
  }

  it('takes the rewritten recipe over, with the record it is cooked under', async () => {
    usePreferencesStore.setState({ allergens: ['milk'] });
    vi.mocked(missingFromRecipe).mockResolvedValue({
      answers: [{ missing: 'limetka', have_grams: null, solution: 'replace', use: 'citron', use_grams: 60, at_home: true, on_fridge_list: false, note: '' }],
      recipe: lemon, also_added: [], makes_less: false, suggestion_id: 9,
    });
    mockedCook.mockResolvedValue({ id: 42, name: 'Kari', is_favorite: false });
    await generated();
    await userEvent.click(button()!);
    await userEvent.click(screen.getByRole('checkbox', { name: /^limetka/ }));
    await userEvent.click(screen.getByRole('button', { name: 'What can I do?' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Change the recipe' }));

    expect(await screen.findByText('citron', { selector: 'article *' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Asked for the people it was made for, in the language it is written in.
    expect(vi.mocked(missingFromRecipe).mock.calls[0]).toEqual([
      expect.objectContaining({ recipe, missing: ['limetka'], have: {}, pieces: {}, allergens: ['milk'] }), 'en',
    ]);
    // An earlier edit's allergen can still be in it, so it is read again.
    expect(vi.mocked(checkEditedRecipe).mock.lastCall?.[0]).toMatchObject({ recipe: lemon, allergens: ['milk'] });

    await userEvent.click(screen.getByRole('button', { name: 'Mark as cooked' }));
    await waitFor(() => expect(mockedCook).toHaveBeenCalled());
    expect(mockedCook.mock.calls[0][0]).toMatchObject({ recipe: lemon, generation_id: 9 });
    // Cooked, the recipe is settled.
    await waitFor(() => expect(button()).toBeNull());
  });

  it('sends the language of the recipe, not one the app was switched to since', async () => {
    vi.mocked(missingFromRecipe).mockReset().mockReturnValue(new Promise(() => {}));
    await generated();
    await userEvent.click(button()!);
    act(() => useLocaleStore.setState({ locale: 'cs', explicit: true }));
    await userEvent.click(screen.getByRole('checkbox', { name: /^limetka/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Jak si poradit?' }));
    expect(vi.mocked(missingFromRecipe).mock.calls[0][1]).toBe('en');
    act(() => useLocaleStore.setState({ locale: 'en', explicit: false }));
  });

  it('waits while the recipe is on its way to the cookbook', async () => {
    mockedFavorite.mockReturnValue(new Promise(() => {}));
    await generated();
    await userEvent.click(screen.getByRole('switch', { name: /add to cookbook/i }));
    await waitFor(() => expect(button()).toBeDisabled());
  });
});

describe('CookNowForm colours come from the module', () => {
  // The intro and the generate-failure alert sit on the page ground. Inline
  // colours there shipped at 2.08:1 and 2.40:1 in dark mode; module tokens
  // switch with the scheme, so pin that nothing inline is left.
  it('gives the intro the muted module style', () => {
    loginUser();
    render(<CookNowForm />, { wrapper: createWrapper() });
    const intro = screen.getByText(/generate one recipe for what/i);
    expect(intro).toHaveClass(newForm.intro);
    expect(intro.getAttribute('style')).toBeNull();
  });

  it('shows a failure in the shared alert', async () => {
    loginUser();
    mockedGenerate.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<CookNowForm />, { wrapper: createWrapper() });
    await userEvent.setup().click(screen.getByRole('button', { name: /generate recipe/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveClass(ui.alert);
    expect(alert.getAttribute('style')).toBeNull();
  });
});

describe('CookNowForm: use-soon prefill (B6)', () => {
  const soon = (days: number) => addDaysISO(todayISO(), days);
  // What GET /fridge answers; a test swaps it to stand for a later refetch.
  let fridge: object[] = [];
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    fridge = [
      { id: 1, name: 'cream', quantity_grams: 200, need_to_use: true, expiration_date: soon(2) },
      { id: 2, name: 'chicken', quantity_grams: 500, need_to_use: true, expiration_date: soon(0) },
      { id: 3, name: 'old milk', quantity_grams: 500, need_to_use: true, expiration_date: '2000-01-01' },
      { id: 4, name: 'oats', quantity_grams: 300, need_to_use: false, expiration_date: null },
    ];
    mockedAuthFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/fridge'
          ? ({ ok: true, status: 200, json: () => Promise.resolve(fridge) } as unknown as Response)
          : okEmpty(),
      ),
    );
  });

  it('prefills the chips with what the fridge says to use soon, earliest first, and sends them', async () => {
    loginUser();
    const bowl = { name: 'Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] };
    mockedGenerate.mockResolvedValue({ recipe: bowl, generation_id: null });
    const user = userEvent.setup();
    render(<CookNowForm />, { wrapper: createWrapper() });

    expect(await screen.findByRole('button', { name: 'Remove chicken' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove cream' })).toBeInTheDocument();
    // Past its date: no generation sees it, so it is not put forward.
    expect(screen.queryByRole('button', { name: 'Remove old milk' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove oats' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await waitFor(() => expect(mockedGenerate).toHaveBeenCalled());
    expect(mockedGenerate.mock.calls[0][0].ingredients_to_use).toEqual(['chicken', 'cream']);
  });

  it('prefills one recipe with the earliest 5 use-soon foods, not all of them', async () => {
    loginUser();
    fridge = ['f', 'b', 'e', 'a', 'd', 'c'].map((name, i) => ({
      id: i + 1, name, quantity_grams: 100, need_to_use: true, expiration_date: soon('abcdef'.indexOf(name)),
    }));
    render(<CookNowForm />, { wrapper: createWrapper() });
    expect(await screen.findByRole('button', { name: 'Remove e' })).toBeInTheDocument();
    const shown = screen.getAllByRole('button', { name: /^Remove [a-f]$/ }).map((b) => b.getAttribute('aria-label'));
    expect(shown).toEqual(['Remove a', 'Remove b', 'Remove c', 'Remove d', 'Remove e']);
  });

  it('keeps a removed chip out while the fridge list reloads from scratch', async () => {
    // A list being reloaded is not "nothing is use soon": read as that, it
    // would forget what the user removed and offer it again when it lands.
    loginUser();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider><CookNowForm /></AuthProvider>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Remove chicken' }));

    // The reload answers only when told to, so the form renders without a list.
    let answer: () => void = () => {};
    mockedAuthFetch.mockImplementation((url: string) =>
      url === '/fridge'
        ? new Promise<Response>((done) => {
            answer = () => done({ ok: true, status: 200, json: () => Promise.resolve(fridge) } as unknown as Response);
          })
        : Promise.resolve(okEmpty()),
    );
    act(() => void queryClient.resetQueries({ queryKey: ['fridge'] }));
    await waitFor(() => expect(mockedAuthFetch.mock.calls.filter(([url]) => url === '/fridge')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Remove cream' })).toBeInTheDocument();

    await act(async () => answer());
    await waitFor(() => expect(queryClient.getQueryState(['fridge', 1])?.status).toBe('success'));
    expect(screen.getByRole('button', { name: 'Remove cream' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove chicken' })).not.toBeInTheDocument();
  });

  it('keeps a removed chip out when the form remounts (a mode switch)', async () => {
    loginUser();
    const user = userEvent.setup();
    const wrapper = createWrapper();
    const { unmount } = render(<CookNowForm />, { wrapper });
    await user.click(await screen.findByRole('button', { name: 'Remove chicken' }));
    expect(screen.queryByRole('button', { name: 'Remove chicken' })).not.toBeInTheDocument();

    // The Plan tab unmounts this form; coming back mounts a new one.
    unmount();
    render(<CookNowForm />, { wrapper });
    expect(await screen.findByRole('button', { name: 'Remove cream' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove chicken' })).not.toBeInTheDocument();
  });

  it("is the list the panel's + adds to while it is on screen on New, and not once its recipe is", async () => {
    loginUser();
    window.history.replaceState(null, '', '/app/new');
    const bowl = { name: 'Bowl', meal_type: 'main_course', meal_type_label: 'Main course', ingredients: [], steps: ['Toss'] };
    mockedGenerate.mockResolvedValue({ recipe: bowl, generation_id: null });
    const user = userEvent.setup();
    const { unmount } = render(<CookNowForm />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: 'Remove chicken' });
    expect(useUseUpStore.getState().target).toBe('cook_now');

    await user.click(screen.getByRole('button', { name: /generate recipe/i }));
    await screen.findByRole('heading', { name: 'Bowl' });
    expect(useUseUpStore.getState().target).toBeNull();

    await user.click(screen.getByRole('button', { name: 'New recipe' }));
    expect(useUseUpStore.getState().target).toBe('cook_now');
    // The Plan tab unmounts the form: its claim goes with it.
    unmount();
    expect(useUseUpStore.getState().target).toBeNull();
  });

  it('is not the panel\'s target on another screen, where it is hidden', async () => {
    loginUser();
    window.history.replaceState(null, '', '/app');
    render(<CookNowForm />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: 'Remove chicken' });
    expect(useUseUpStore.getState().target).toBeNull();
  });

  it('tells a wide screen that the fridge beside it adds use-soon items with +', async () => {
    loginUser();
    setWideViewport(true);
    render(<CookNowForm />, { wrapper: createWrapper() });
    expect(await screen.findByText(/from the fridge on the right with the \+ button/i)).toBeInTheDocument();
  });

  it('does not mention the + without the panel', async () => {
    loginUser();
    render(<CookNowForm />, { wrapper: createWrapper() });
    await screen.findByRole('button', { name: 'Remove chicken' });
    expect(screen.queryByText(/from the fridge on the right/i)).not.toBeInTheDocument();
  });
});
