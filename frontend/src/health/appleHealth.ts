/**
 * A cooked meal into Apple Health on an iPhone and Health Connect on Android 14
 * and later (mobile/README.md). The native half is the MealHealth plugin, in
 * mobile/meal-health and in mobile/android's MealHealth.java. In a browser and on
 * an older Android the plugin is missing, so nothing here calls anything.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import { useHealthStore } from "../store/useHealthStore";
import type { MealNutrition } from "../types";

interface MealHealthPlugin {
  /** An entry the app wrote for the same id before is replaced. */
  saveMeal(meal: {
    id: string;
    name: string;
    kcal: number;
    protein: number;
    fat: number;
    carbohydrate: number;
  }): Promise<{ saved: boolean }>;
  removeMeal(meal: { id: string }): Promise<void>;
}

const MealHealth = registerPlugin<MealHealthPlugin>("MealHealth");

/** Only in the phone apps, also while it is switched off (useHealthStore). */
export function canSaveMeals(): boolean {
  return Capacitor.isPluginAvailable("MealHealth");
}

const TOLD_KEY = "mealbot_health_told";

/** Whether to say that a meal went to Health: true once on this phone, for the first one. */
export function firstMealSaved(): boolean {
  try {
    if (window.localStorage.getItem(TOLD_KEY)) return false;
    window.localStorage.setItem(TOLD_KEY, "1");
    return true;
  } catch {
    return false; // no storage: better never than after every meal
  }
}

/**
 * Writes one serving of a meal just marked cooked. Only a complete figure
 * goes in: an "at least" would sit in Health as an exact number and
 * understate the day, which is worse than a missing entry. Resolves whether
 * it wrote; never throws, because the meal is cooked either way.
 */
export async function saveCookedMeal(
  mealEntryId: number,
  name: string,
  nutrition: MealNutrition | null,
): Promise<boolean> {
  // Before the plugin: switched off, the phone is not even asked for its permission.
  if (!canSaveMeals() || !useHealthStore.getState().on) return false;
  if (!nutrition?.per_serving || !nutrition.complete) return false;
  const { kcal, protein, fat, carbohydrate } = nutrition.per_serving;
  try {
    const { saved } = await MealHealth.saveMeal({ id: String(mealEntryId), name, kcal, protein, fat, carbohydrate });
    return saved;
  } catch (err) {
    // Visible in Safari's Web Inspector or chrome://inspect attached to the phone.
    console.warn("Health: meal not saved", err);
    return false;
  }
}

/**
 * Takes back what saveCookedMeal wrote, once the meal is no longer cooked. Also
 * after the switch went off: the entry is from before.
 *
 * ponytail: only on the phone that wrote it. A meal unmarked on a computer or
 * on a partner's phone stays in this one's Health until somebody removes it
 * there; a check at launch would fix that if it turns out to matter.
 */
export async function removeCookedMeal(mealEntryId: number): Promise<void> {
  if (!canSaveMeals()) return;
  try {
    await MealHealth.removeMeal({ id: String(mealEntryId) });
  } catch (err) {
    console.warn("Health: meal not removed", err);
  }
}
