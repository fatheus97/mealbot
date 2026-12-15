import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MealNutrition } from "../types";

const { isPluginAvailable, saveMeal } = vi.hoisted(() => ({
  isPluginAvailable: vi.fn<(name: string) => boolean>(),
  saveMeal: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isPluginAvailable },
  registerPlugin: () => ({ saveMeal }),
}));

import { saveCookedMeal } from "./appleHealth";

const nutrition = (over: Partial<MealNutrition> = {}): MealNutrition => ({
  day_index: 0, meal_index: 0, withheld_reason: null, servings: 2, complete: true, coverage: 1,
  per_serving: { kcal: 540, kj: 2259, protein: 21.5, fat: 12.25, carbohydrate: 80 },
  ingredients: [], leftover_of: null, sources: ["ciqual"],
  ...over,
});

beforeEach(() => {
  isPluginAvailable.mockReset().mockReturnValue(true);
  saveMeal.mockReset().mockResolvedValue({ saved: true });
});

describe("saveCookedMeal", () => {
  it("writes one serving's energy and macros under the meal's name", async () => {
    await expect(saveCookedMeal("Porridge with raspberries", nutrition())).resolves.toBe(true);
    expect(isPluginAvailable).toHaveBeenCalledWith("MealHealth");
    // kj stays behind: Health takes energy once, in kcal.
    expect(saveMeal).toHaveBeenCalledWith({
      name: "Porridge with raspberries", kcal: 540, protein: 21.5, fat: 12.25, carbohydrate: 80,
    });
  });

  it("does nothing in a browser, where the plugin is missing", async () => {
    isPluginAvailable.mockReturnValue(false);
    await expect(saveCookedMeal("Porridge", nutrition())).resolves.toBe(false);
    expect(saveMeal).not.toHaveBeenCalled();
  });

  it.each([
    ["an 'at least' figure", nutrition({ complete: false })],
    ["a withheld figure", nutrition({ per_serving: null, withheld_reason: "coverage" })],
    ["no figures at all (the setting is off)", null],
  ])("writes nothing for %s", async (_, figure) => {
    await expect(saveCookedMeal("Porridge", figure)).resolves.toBe(false);
    expect(saveMeal).not.toHaveBeenCalled();
  });

  it("swallows a refusal, since the meal is cooked either way", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    saveMeal.mockRejectedValue(Object.assign(new Error("Mealbot may not write meals to Apple Health"), { code: "DENIED" }));
    await expect(saveCookedMeal("Porridge", nutrition())).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith("Apple Health: meal not saved", expect.any(Error));
    warn.mockRestore();
  });
});
