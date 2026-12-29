import { describe, it, expect, beforeEach } from 'vitest';
import { usePreferencesStore, DEFAULT_PREFERENCES } from './usePreferencesStore';

beforeEach(() => {
  usePreferencesStore.setState({
    days: 3,
    dietTypes: [],
    allergens: [],
    mealsPerDay: 3,
    peopleCount: 2,
    tastePreferences: '',
    avoidIngredients: '',
  });
  localStorage.removeItem('mealbot-preferences');
});

describe('usePreferencesStore', () => {
  it('has correct initial defaults', () => {
    const state = usePreferencesStore.getState();
    expect(state.days).toBe(3);
    expect(state.mealsPerDay).toBe(3);
    expect(state.peopleCount).toBe(2);
    expect(state.dietTypes).toEqual([]);
    expect(state.allergens).toEqual([]);
    expect(state.tastePreferences).toBe('');
    expect(state.avoidIngredients).toBe('');
  });

  it('setDays updates days', () => {
    usePreferencesStore.getState().setDays(5);
    expect(usePreferencesStore.getState().days).toBe(5);
  });

  it('toggleDietType adds then removes a diet (combinable)', () => {
    const { toggleDietType } = usePreferencesStore.getState();
    toggleDietType('vegan');
    toggleDietType('gluten_free');
    expect(usePreferencesStore.getState().dietTypes).toEqual(['vegan', 'gluten_free']);
    toggleDietType('vegan');
    expect(usePreferencesStore.getState().dietTypes).toEqual(['gluten_free']);
  });

  it('toggleAllergen adds then removes an allergen', () => {
    const { toggleAllergen } = usePreferencesStore.getState();
    toggleAllergen('milk');
    toggleAllergen('peanuts');
    expect(usePreferencesStore.getState().allergens).toEqual(['milk', 'peanuts']);
    toggleAllergen('milk');
    expect(usePreferencesStore.getState().allergens).toEqual(['peanuts']);
  });

  it('setMealsPerDay updates mealsPerDay', () => {
    usePreferencesStore.getState().setMealsPerDay(4);
    expect(usePreferencesStore.getState().mealsPerDay).toBe(4);
  });

  it("keeps the number of people somebody set before it followed from who is ticked", () => {
    for (const [peopleCount, kept] of [[4, ""], [2, null]] as const) {
      usePreferencesStore.setState({ peopleCountFor: null }); // writes to the storage itself
      localStorage.setItem('mealbot-preferences', JSON.stringify({ state: { peopleCount }, version: 2 }));
      usePreferencesStore.persist.rehydrate();
      expect(usePreferencesStore.getState()).toMatchObject({ peopleCount, peopleCountFor: kept, leftOut: [] });
    }
  });

  it('setPeopleCount updates peopleCount', () => {
    usePreferencesStore.getState().setPeopleCount(6, "");
    expect(usePreferencesStore.getState().peopleCount).toBe(6);
  });

  it('setTastePreferences updates tastePreferences', () => {
    usePreferencesStore.getState().setTastePreferences('spicy, sweet');
    expect(usePreferencesStore.getState().tastePreferences).toBe('spicy, sweet');
  });

  it('setAvoidIngredients updates avoidIngredients', () => {
    usePreferencesStore.getState().setAvoidIngredients('peanuts');
    expect(usePreferencesStore.getState().avoidIngredients).toBe('peanuts');
  });

  it('persist middleware saves to localStorage', () => {
    usePreferencesStore.getState().setDays(7);

    const stored = JSON.parse(localStorage.getItem('mealbot-preferences') ?? '{}');
    expect(stored.state?.days).toBe(7);
  });

  it('reset() restores defaults and clearStorage() wipes the persisted entry', async () => {
    const store = usePreferencesStore.getState();
    store.setDays(7);
    store.toggleDietType('vegan');
    store.toggleAllergen('milk');
    store.setTastePreferences('umami');
    store.setAvoidIngredients('gluten');

    expect(localStorage.getItem('mealbot-preferences')).not.toBeNull();

    usePreferencesStore.getState().reset();
    await usePreferencesStore.persist.clearStorage();

    const state = usePreferencesStore.getState();
    expect(state.days).toBe(DEFAULT_PREFERENCES.days);
    expect(state.dietTypes).toEqual(DEFAULT_PREFERENCES.dietTypes);
    expect(state.allergens).toEqual(DEFAULT_PREFERENCES.allergens);
    expect(state.mealsPerDay).toBe(DEFAULT_PREFERENCES.mealsPerDay);
    expect(state.peopleCount).toBe(DEFAULT_PREFERENCES.peopleCount);
    expect(state.tastePreferences).toBe(DEFAULT_PREFERENCES.tastePreferences);
    expect(state.avoidIngredients).toBe(DEFAULT_PREFERENCES.avoidIngredients);
    expect(state.stockOnly).toBe(DEFAULT_PREFERENCES.stockOnly);
    expect(localStorage.getItem('mealbot-preferences')).toBeNull();
  });

  it('migrates a v0 persisted single dietType to the combinable dietTypes list', () => {
    // A returning user upgraded from the single-select era: their saved
    // `dietType: 'vegan'` must widen to `dietTypes: ['vegan']`, not be dropped.
    localStorage.setItem(
      'mealbot-preferences',
      JSON.stringify({
        state: { days: 5, dietType: 'vegan', mealsPerDay: 2, peopleCount: 4, tastePreferences: 'sour', avoidIngredients: 'gluten' },
        version: 0,
      }),
    );

    usePreferencesStore.persist.rehydrate();

    const state = usePreferencesStore.getState();
    expect(state.days).toBe(5);
    expect(state.dietTypes).toEqual(['vegan']);
    expect(state.allergens).toEqual([]);
    expect(state.peopleCount).toBe(4);
    // The legacy scalar field is gone.
    expect((state as unknown as Record<string, unknown>).dietType).toBeUndefined();
  });

  it("migrates a v0 blob whose dietType is '' (the old '(None)' default) to []", () => {
    // The MOST common returning-user state: they never picked a diet, so v0
    // persisted `dietType: ''`. It must collapse to `dietTypes: []` — NOT
    // `['']`, which would be an invalid enum sent to the backend (422) and a
    // phantom selected chip. Guards the `legacy !== ''` branch of migrate().
    localStorage.setItem(
      'mealbot-preferences',
      JSON.stringify({
        state: { days: 4, dietType: '', mealsPerDay: 3, peopleCount: 2 },
        version: 0,
      }),
    );

    usePreferencesStore.persist.rehydrate();

    const state = usePreferencesStore.getState();
    expect(state.days).toBe(4);
    expect(state.dietTypes).toEqual([]);
    expect(state.allergens).toEqual([]);
    expect((state as unknown as Record<string, unknown>).dietType).toBeUndefined();
  });

  it('starts with no taste wish, and drops the English one it used to fill in', () => {
    // Filled in under the folded "More wishes", it went out with every plan:
    // at least half the meals had to be Mediterranean, Italian or light.
    expect(DEFAULT_PREFERENCES.tastePreferences).toBe('');
    const stored = (tastePreferences: string) => {
      localStorage.setItem('mealbot-preferences', JSON.stringify({ state: { days: 5, tastePreferences }, version: 1 }));
      usePreferencesStore.persist.rehydrate();
      const { days, tastePreferences: now } = usePreferencesStore.getState();
      return [days, now];
    };
    expect(stored('Mediterranean, Italian, light')).toEqual([5, '']);
    // The user's own wishes stay as they wrote them.
    expect(stored('Mediterranean, light')).toEqual([5, 'Mediterranean, light']);
  });

  it('migrates a v0 blob with no dietType key at all to []', () => {
    // A blob predating the diet field (or a corrupt one) must still yield a
    // valid state with empty dietTypes/allergens rather than undefined.
    localStorage.setItem(
      'mealbot-preferences',
      JSON.stringify({
        state: { days: 6, mealsPerDay: 2, peopleCount: 3 },
        version: 0,
      }),
    );

    usePreferencesStore.persist.rehydrate();

    const state = usePreferencesStore.getState();
    expect(state.days).toBe(6);
    expect(state.dietTypes).toEqual([]);
    expect(state.allergens).toEqual([]);
  });
});
