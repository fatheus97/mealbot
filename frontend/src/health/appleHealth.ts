/**
 * A cooked meal into Apple Health on an iPhone and Health Connect on Android 14
 * and later (mobile/README.md). The native half is the MealHealth plugin, in
 * mobile/meal-health and in mobile/android's MealHealth.java. In a browser and on
 * an older Android the plugin is missing, so nothing here calls anything.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import { useHealthStore } from "../store/useHealthStore";
import type { CookedMealFigures, MealNutrition } from "../types";
import { mealOfDay } from "../constants/mealTypes";
import { parseISODateLocal, toISODate } from "../utils/planDates";

interface Meal {
  id: string;
  name: string;
  /** When it was eaten, in milliseconds. An app from before 2026-12-30 writes every meal as eaten now. */
  at?: number;
  kcal: number;
  protein: number;
  fat: number;
  carbohydrate: number;
}

interface MealHealthPlugin {
  /** An entry the app wrote for the same id before is replaced. */
  saveMeal(meal: Meal): Promise<{ saved: boolean }>;
  /** At most MANY, all of these or none. Not in an app from before 2026-12-30: canImportMeals(). */
  saveMeals(meals: { meals: Meal[] }): Promise<{ saved: boolean }>;
  removeMeal(meal: { id: string }): Promise<void>;
}

const MealHealth = registerPlugin<MealHealthPlugin>("MealHealth");

/** Only in the phone apps, also while it is switched off (useHealthStore). */
export function canSaveMeals(): boolean {
  return Capacitor.isPluginAvailable("MealHealth");
}

/** Whether the installed app can take many meals at once, each at its own time. */
export function canImportMeals(): boolean {
  const { PluginHeaders = [] } = Capacitor as { PluginHeaders?: { name: string; methods: { name?: string }[] }[] };
  return PluginHeaders.some((p) => p.name === "MealHealth" && p.methods.some((m) => m.name === "saveMeals"));
}

const HOURS: Record<string, number> = { breakfast: 8, snack: 15, dinner: 19, dessert: 19 };

/**
 * When a meal was eaten, as far as we know: when it was marked as cooked. Marked on a
 * later day than the one it is planned for (the next morning, or several at once), it
 * belongs to its own day, at the usual hour.
 */
export function eatenAt(day: string | null, mealType: string, cookedAt: Date): Date {
  if (!day || day >= toISODate(cookedAt)) return cookedAt;
  const at = parseISODateLocal(day);
  at.setHours(HOURS[mealOfDay(mealType)] ?? 12);
  return at;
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
  at: Date,
): Promise<boolean> {
  // Before the plugin: switched off, the phone is not even asked for its permission.
  if (!canSaveMeals() || !useHealthStore.getState().on) return false;
  if (!nutrition?.per_serving || !nutrition.complete) return false;
  const { kcal, protein, fat, carbohydrate } = nutrition.per_serving;
  try {
    const { saved } = await MealHealth.saveMeal({ id: String(mealEntryId), name, at: at.getTime(), kcal, protein, fat, carbohydrate });
    return saved;
  } catch (err) {
    // Visible in Safari's Web Inspector or chrome://inspect attached to the phone.
    console.warn("Health: meal not saved", err);
    return false;
  }
}

const MANY = 1000;

/**
 * Writes meals cooked before, each on its own day, and resolves to how many. One that is
 * there already is replaced, so doing it again adds nothing twice. Throws when the phone
 * refuses (code "DENIED") or fails: here the person waits for the answer.
 */
export async function importMeals(cooked: CookedMealFigures[]): Promise<number> {
  const meals = cooked.map(({ meal_entry_id, name, meal_type, day, cooked_at, per_serving: { kcal, protein, fat, carbohydrate } }) => ({
    id: String(meal_entry_id),
    name: name.slice(0, 200), // the most the app takes
    at: eatenAt(day, meal_type, new Date(cooked_at)).getTime(),
    kcal, protein, fat, carbohydrate,
  }));
  for (let i = 0; i < meals.length; i += MANY) await MealHealth.saveMeals({ meals: meals.slice(i, i + MANY) });
  return meals.length;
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
