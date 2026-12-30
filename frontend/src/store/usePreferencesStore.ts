import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Allergen, DietType } from '../types';

export type PlannerMode = "plan_ahead" | "cook_now";

interface PreferencesState {
  // Form Values
  days: number;
  // Combinable dietary patterns + structured allergens (dietary differentiator
  // slice 5). Replaced the old single `dietType` — see the persist `migrate`.
  dietTypes: DietType[];
  allergens: Allergen[];
  // Even traces of them.
  avoidTraces: boolean;
  mealsPerDay: number;
  peopleCount: number;
  // Which people peopleCount was set by hand for (EaterChoice's `who`): for any
  // others the number follows from the ticks (headCount). Null: never set.
  peopleCountFor: string | null;
  // Whom this device leaves out of the cooking, as unticked (useEaterChoice).
  leftOut: string[];
  tastePreferences: string;
  avoidIngredients: string;
  stockOnly: boolean;
  // Active tab in the planner; persisted so reloads land on the same mode.
  mode: PlannerMode;

  // Actions
  setDays: (days: number) => void;
  toggleDietType: (diet: DietType) => void;
  toggleAllergen: (allergen: Allergen) => void;
  setAvoidTraces: (avoidTraces: boolean) => void;
  setMealsPerDay: (meals: number) => void;
  setPeopleCount: (count: number, who: string) => void;
  setLeftOut: (keys: string[]) => void;
  setTastePreferences: (tastes: string) => void;
  setAvoidIngredients: (avoids: string) => void;
  setStockOnly: (stockOnly: boolean) => void;
  setMode: (mode: PlannerMode) => void;
  reset: () => void;
}

export const DEFAULT_PREFERENCES = {
  days: 3,
  // No diet selected by default — an empty list renders the prompt's
  // "balanced, varied nutrition" default (equivalent to the old "balanced").
  dietTypes: [] as DietType[],
  allergens: [] as Allergen[],
  avoidTraces: false,
  mealsPerDay: 3,
  peopleCount: 2,
  peopleCountFor: null as string | null,
  leftOut: [] as string[],
  tastePreferences: "",
  avoidIngredients: "",
  stockOnly: false,
  mode: "plan_ahead" as PlannerMode,
};

// The taste wish every new user started with until version 2: English, under
// the folded "More wishes", so nobody chose or saw it.
const OLD_PRESET_TASTES = "Mediterranean, Italian, light";

/** The tastes and the avoid list are kept as comma text; the API and the chip
 *  field take a list. */
export const parseList = (input: string): string[] =>
  input.split(",").map((s) => s.trim()).filter((s) => s.length > 0);

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set) => ({
      ...DEFAULT_PREFERENCES,

      setDays: (days) => set({ days }),
      toggleDietType: (diet) =>
        set((s) => ({ dietTypes: toggle(s.dietTypes, diet) })),
      toggleAllergen: (allergen) =>
        set((s) => ({ allergens: toggle(s.allergens, allergen) })),
      setAvoidTraces: (avoidTraces) => set({ avoidTraces }),
      setMealsPerDay: (mealsPerDay) => set({ mealsPerDay }),
      setPeopleCount: (peopleCount, who) => set({ peopleCount, peopleCountFor: who }),
      setLeftOut: (leftOut) => set({ leftOut }),
      setTastePreferences: (tastePreferences) => set({ tastePreferences }),
      setAvoidIngredients: (avoidIngredients) => set({ avoidIngredients }),
      setStockOnly: (stockOnly) => set({ stockOnly }),
      setMode: (mode) => set({ mode }),
      reset: () => set({ ...DEFAULT_PREFERENCES }),
    }),
    {
      name: 'mealbot-preferences', // The key used in localStorage
      version: 3,
      migrate: (persisted, version) => {
        // Until version 3 the number was always set by hand. One that is not the
        // default was meant, so a household of two that cooks for four keeps it.
        if (persisted && typeof persisted === 'object' && 'peopleCount' in persisted
            && persisted.peopleCount !== DEFAULT_PREFERENCES.peopleCount) {
          Object.assign(persisted, { peopleCountFor: "" });
        }
        if (persisted && typeof persisted === 'object' && 'tastePreferences' in persisted
            && persisted.tastePreferences === OLD_PRESET_TASTES) {
          persisted.tastePreferences = "";
        }
        // v0 stored a single `dietType: DietType | ""`. Widen it to the
        // combinable `dietTypes` list and add an empty `allergens` list, so a
        // returning user's saved diet isn't dropped on the upgrade.
        if (version === 0 && persisted && typeof persisted === 'object') {
          const old = persisted as Record<string, unknown>;
          const legacy = old.dietType;
          const dietTypes =
            typeof legacy === 'string' && legacy !== ''
              ? [legacy as DietType]
              : [];
          delete old.dietType;
          // Partial state; persist merges it over the store's actions/defaults.
          return { ...old, dietTypes, allergens: [] } as unknown as PreferencesState;
        }
        return persisted as PreferencesState;
      },
    }
  )
);
