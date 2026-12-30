import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AuthProvider } from '../contexts/AuthContext';
import { DEFAULT_LOCALE, useLocaleStore } from '../store/useLocaleStore';
import { DEFAULT_PREFERENCES, usePreferencesStore } from '../store/usePreferencesStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { CookNowForm } from './CookNowForm';
import { MealPlanner } from './MealPlanner';

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchHousehold: vi.fn(),
  fetchMealsAtHome: vi.fn(),
  fetchUserProfile: vi.fn(),
  generateRecipe: vi.fn(),
  updateUserProfile: vi.fn(),
}));
import { authFetch, fetchMealsAtHome, fetchUserProfile, generateRecipe } from '../api';

const mockedFetch = vi.mocked(authFetch);
const mockedMeals = vi.mocked(fetchMealsAtHome);

function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={client}><AuthProvider>{children}</AuthProvider></QueryClientProvider>;
}

/** The plans asked for: the bodies of POST /plan. */
const asked = () => mockedFetch.mock.calls
  .filter(([url, init]) => url.startsWith('/plan?') && init?.method === 'POST')
  .map(([, init]) => JSON.parse(String(init?.body)) as { stock_only: boolean; home_meals?: number[][] | null });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('mealbot_token', 'test-token');
  localStorage.setItem('mealbot_user_id', '1');
  localStorage.setItem('mealbot_user_email', 'test@test.com');
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  usePreferencesStore.setState({ ...DEFAULT_PREFERENCES, days: 3, mealsPerDay: 3, peopleCount: 2 });
  mockedMeals.mockReset();
  vi.mocked(generateRecipe).mockReset();
  vi.mocked(fetchUserProfile).mockReset().mockRejectedValue(new Error('not needed'));
  // A plan asked for never comes: only the asking is looked at.
  mockedFetch.mockReset().mockImplementation((url: string) => url.startsWith('/plan?') ? new Promise(() => {}) : Promise.resolve({
    ok: true, status: 200, json: () => Promise.resolve(url === '/config' ? {} : []),
  } as unknown as Response));
});

describe('a plan made only from what is at home', () => {
  const onlyStock = () => screen.getByRole('switch', { name: 'Cook only from what you have' });
  const generate = () => screen.getByRole('button', { name: 'Generate Plan' });

  it('says how far the food goes, and asks before making more meals than that', async () => {
    mockedMeals.mockResolvedValue(4);
    const user = userEvent.setup();
    render(<MealPlanner show="all" />, { wrapper: Wrapper });
    expect(screen.queryByText(/the food you have/)).not.toBeInTheDocument();
    expect(mockedMeals).not.toHaveBeenCalled();

    await user.click(onlyStock());
    expect(await screen.findByText('For this many people, the food you have is enough for about 4 meals.')).toBeInTheDocument();
    expect(mockedMeals).toHaveBeenCalledWith(2);

    await user.click(generate());
    const dialog = screen.getByRole('dialog', { name: 'Not enough food at home' });
    expect(dialog).toHaveTextContent('enough for about 4 of the 9 meals');
    expect(dialog).toHaveTextContent('the missing food goes on your shopping list');
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(asked()).toEqual([]);

    await user.click(generate());
    await user.click(screen.getByRole('button', { name: 'Generate anyway' }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0].stock_only).toBe(true);
  });

  it('asks nothing when there is enough, when the switch is off, or when the count did not come', async () => {
    mockedMeals.mockResolvedValue(9);
    const user = userEvent.setup();
    const { unmount } = render(<MealPlanner show="all" />, { wrapper: Wrapper });
    await user.click(onlyStock());
    await screen.findByText(/about 9 meals/);
    await user.click(generate());
    await waitFor(() => expect(asked()).toHaveLength(1));
    unmount();

    usePreferencesStore.setState({ stockOnly: false });
    mockedMeals.mockResolvedValue(0);
    const off = render(<MealPlanner show="all" />, { wrapper: Wrapper });
    await user.click(generate());
    await waitFor(() => expect(asked()).toHaveLength(2));
    off.unmount();

    usePreferencesStore.setState({ stockOnly: true });
    mockedMeals.mockReset().mockRejectedValue(new Error('down'));
    render(<MealPlanner show="all" />, { wrapper: Wrapper });
    await waitFor(() => expect(mockedMeals).toHaveBeenCalled());
    await user.click(generate());
    await waitFor(() => expect(asked()).toHaveLength(3));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is about the picked meals only, once somebody wants some', async () => {
    mockedMeals.mockResolvedValue(1);
    const user = userEvent.setup();
    render(<MealPlanner show="all" />, { wrapper: Wrapper });
    expect(screen.queryByRole('switch', { name: 'Only for some meals' })).not.toBeInTheDocument();
    await user.click(onlyStock());
    await user.click(screen.getByRole('switch', { name: 'Only for some meals' }));
    const picker = within(screen.getByRole('group', { name: 'Only for some meals' }));
    expect(picker.getAllByRole('button')).toHaveLength(9);

    // None picked is a plan with shopping, and the form says so.
    expect(screen.getByText(/Until you do, the whole plan is cooked with shopping/)).toBeInTheDocument();
    await user.click(generate());
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0].stock_only).toBe(false);
  });

  it('sends the picked meals and counts only them', async () => {
    mockedMeals.mockResolvedValue(1);
    const user = userEvent.setup();
    render(<MealPlanner show="all" />, { wrapper: Wrapper });
    await user.click(onlyStock());
    await user.click(screen.getByRole('switch', { name: 'Only for some meals' }));
    const [breakfast, lunch, , , , , last] = within(screen.getByRole('group', { name: 'Only for some meals' })).getAllByRole('button');
    expect(breakfast).toHaveAccessibleName(/^Breakfast, /);
    // The number of meals says which ones, too.
    const count = screen.getByRole('spinbutton', { name: 'Meals per day' });
    expect(count).toHaveAccessibleDescription('Breakfast, Lunch, Dinner');
    for (const chip of [breakfast, lunch, last, last]) await user.click(chip);
    expect(breakfast).toHaveAttribute('aria-pressed', 'true');
    expect(last).toHaveAttribute('aria-pressed', 'false');
    await screen.findByText(/about 1 meal\./);
    await user.click(generate());
    expect(screen.getByRole('dialog')).toHaveTextContent('about 1 of the 2 meals');
    await user.click(screen.getByRole('button', { name: 'Generate anyway' }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]).toMatchObject({ stock_only: true, home_meals: [[0, 1], [], []] });
  });

  it('counts the meals of the saved day layout', async () => {
    vi.mocked(fetchUserProfile).mockResolvedValue({
      id: 1, email: 'test@test.com', country: null, language: 'English', measurement_system: 'metric',
      variability: 'traditional', include_spices: true, track_snacks: true, show_pieces: false, show_nutrition: false,
      need_to_use_enabled: true, waste_tracking_enabled: false, onboarding_completed: true, is_admin: false,
      default_day_layout: ['breakfast', 'dinner'],
    } as Awaited<ReturnType<typeof fetchUserProfile>>);
    mockedMeals.mockResolvedValue(1);
    const user = userEvent.setup();
    render(<MealPlanner show="all" />, { wrapper: Wrapper });
    await user.click(onlyStock());
    await screen.findByText(/about 1 meal\./);
    await user.click(generate());
    expect(screen.getByRole('dialog')).toHaveTextContent('about 1 of the 6 meals');
  });
});

it('one recipe from a fridge with nothing to cook asks first, in Czech too', async () => {
  useLocaleStore.setState({ locale: 'cs', explicit: true });
  mockedMeals.mockResolvedValue(0);
  vi.mocked(generateRecipe).mockReturnValue(new Promise(() => {}));
  const user = userEvent.setup();
  render(<CookNowForm />, { wrapper: Wrapper });
  await user.click(screen.getByRole('switch', { name: 'Použít jen to, co je v lednici' }));
  await screen.findByText('Zásoby teď nestačí ani na jedno celé jídlo.');
  await user.click(screen.getByRole('button', { name: 'Vytvořit recept' }));
  expect(screen.getByRole('dialog', { name: 'Doma na to není dost surovin' })).toBeInTheDocument();
  expect(untranslatedEnglishIn(document.body)).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Vytvořit i tak' }));
  await waitFor(() => expect(generateRecipe).toHaveBeenCalledTimes(1));
});
