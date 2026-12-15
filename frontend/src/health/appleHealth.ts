/**
 * A cooked meal into Apple Health: the web half of the iPhone spike
 * (mobile/README.md). The native half is the MealHealth plugin in
 * mobile/meal-health, which only the iPhone shell carries. In a browser the
 * plugin is missing, so nothing here calls anything.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import type { MealNutrition } from "../types";

interface MealHealthPlugin {
  saveMeal(meal: {
    name: string;
    kcal: number;
    protein: number;
    fat: number;
    carbohydrate: number;
  }): Promise<{ saved: boolean }>;
}

const MealHealth = registerPlugin<MealHealthPlugin>("MealHealth");

/**
 * Writes one serving of a meal just marked cooked. Only a complete figure
 * goes in: an "at least" would sit in Health as an exact number and
 * understate the day, which is worse than a missing entry. Resolves whether
 * it wrote; never throws, because the meal is cooked either way.
 *
 * ponytail: unmarking a cooked meal leaves its Health entry, and cooking it
 * again writes a second one. Fine for the spike; the real app would key the
 * entry on the meal (HKMetadataKeySyncIdentifier) and delete it on uncook.
 */
export async function saveCookedMeal(name: string, nutrition: MealNutrition | null): Promise<boolean> {
  if (!Capacitor.isPluginAvailable("MealHealth")) return false;
  if (!nutrition?.per_serving || !nutrition.complete) return false;
  const { kcal, protein, fat, carbohydrate } = nutrition.per_serving;
  try {
    const { saved } = await MealHealth.saveMeal({ name, kcal, protein, fat, carbohydrate });
    return saved;
  } catch (err) {
    // Visible in Safari's Web Inspector attached to the phone.
    console.warn("Apple Health: meal not saved", err);
    return false;
  }
}
