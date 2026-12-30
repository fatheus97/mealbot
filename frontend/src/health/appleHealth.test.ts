import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MealNutrition } from "../types";

const { isPluginAvailable, phone, saveMeal, saveMeals, removeMeal } = vi.hoisted(() => ({
  isPluginAvailable: vi.fn<(name: string) => boolean>(),
  phone: {} as { PluginHeaders?: { name: string; methods: { name: string }[] }[] },
  saveMeals: vi.fn(),
  saveMeal: vi.fn(),
  removeMeal: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: Object.assign(phone, { isPluginAvailable }),
  registerPlugin: () => ({ saveMeal, saveMeals, removeMeal }),
}));

import { useHealthStore } from "../store/useHealthStore";
import { canImportMeals, eatenAt, firstMealSaved, importMeals, removeCookedMeal, saveCookedMeal } from "./appleHealth";

const NOW = new Date(2026, 11, 30, 8, 15);

const nutrition = (over: Partial<MealNutrition> = {}): MealNutrition => ({
  day_index: 0, meal_index: 0, withheld_reason: null, servings: 2, complete: true, coverage: 1,
  per_serving: { kcal: 540, kj: 2259, protein: 21.5, fat: 12.25, carbohydrate: 80 },
  ingredients: [], leftover_of: null, sources: ["ciqual"],
  ...over,
});

beforeEach(() => {
  isPluginAvailable.mockReset().mockReturnValue(true);
  saveMeal.mockReset().mockResolvedValue({ saved: true });
  removeMeal.mockReset().mockResolvedValue(undefined);
});

describe("firstMealSaved", () => {
  it("is true once on a phone", () => {
    window.localStorage.clear();
    expect([firstMealSaved(), firstMealSaved()]).toEqual([true, false]);
  });
});

describe("eatenAt", () => {
  it.each([
    ["marked on its day", "2026-12-30", "breakfast", NOW],
    ["cooked ahead", "2026-12-31", "hot_dinner", NOW],
    ["in a plan without dates", null, "hot_dinner", NOW],
    ["marked the next morning", "2026-12-29", "hot_dinner", new Date(2026, 11, 29, 19)],
    ["marked days later", "2026-12-20", "savory_breakfast", new Date(2026, 11, 20, 8)],
    ["a kind without an hour of its own", "2026-12-20", "soup", new Date(2026, 11, 20, 12)],
  ])("%s", (_, day, type, at) => expect(eatenAt(day, type, NOW)).toEqual(at));
});

describe("importMeals", () => {
  const cooked = (id: number, name = "Dal") => ({
    meal_entry_id: id, name, meal_type: "lunch", day: "2026-12-29", cooked_at: NOW.toISOString(),
    per_serving: { kcal: 540, kj: 2259, protein: 21.5, fat: 12.25, carbohydrate: 80 },
  });

  it("needs an app that takes many at once", () => {
    expect(canImportMeals()).toBe(false); // a browser
    phone.PluginHeaders = [{ name: "MealHealth", methods: [{ name: "saveMeal" }] }];
    expect(canImportMeals()).toBe(false); // the app from before
    phone.PluginHeaders = [{ name: "MealHealth", methods: [{ name: "saveMeal" }, { name: "saveMeals" }] }];
    expect(canImportMeals()).toBe(true);
  });

  it("writes each on its own day, a thousand at a time", async () => {
    saveMeals.mockReset().mockResolvedValue({ saved: true });
    await expect(importMeals(Array.from({ length: 1001 }, (_, i) => cooked(i + 1, "x".repeat(300))))).resolves.toBe(1001);
    expect(saveMeals.mock.calls.map(([{ meals }]) => meals.length)).toEqual([1000, 1]);
    expect(saveMeals).toHaveBeenLastCalledWith({ meals: [{
      id: "1001", name: "x".repeat(200), at: new Date(2026, 11, 29, 12).getTime(), kcal: 540, protein: 21.5, fat: 12.25, carbohydrate: 80,
    }] });
  });

  it("says when the phone refuses", async () => {
    saveMeals.mockReset().mockRejectedValue(Object.assign(new Error("no"), { code: "DENIED" }));
    await expect(importMeals([cooked(1)])).rejects.toMatchObject({ code: "DENIED" });
  });
});

describe("saveCookedMeal", () => {
  it("writes one serving's energy and macros under the meal's name", async () => {
    await expect(saveCookedMeal(5, "Porridge with raspberries", nutrition(), NOW)).resolves.toBe(true);
    expect(isPluginAvailable).toHaveBeenCalledWith("MealHealth");
    // kj stays behind: Health takes energy once, in kcal.
    expect(saveMeal).toHaveBeenCalledWith({
      id: "5", name: "Porridge with raspberries", at: NOW.getTime(), kcal: 540, protein: 21.5, fat: 12.25, carbohydrate: 80,
    });
  });

  it("switched off, writes nothing and never asks the phone, but still takes back an older entry", async () => {
    useHealthStore.setState({ on: false });
    try {
      await expect(saveCookedMeal(5, "Porridge", nutrition(), NOW)).resolves.toBe(false);
      expect(saveMeal).not.toHaveBeenCalled();
      await removeCookedMeal(5);
      expect(removeMeal).toHaveBeenCalledWith({ id: "5" });
    } finally {
      useHealthStore.setState({ on: true });
    }
  });

  it("does nothing in a browser, where the plugin is missing", async () => {
    isPluginAvailable.mockReturnValue(false);
    await expect(saveCookedMeal(5, "Porridge", nutrition(), NOW)).resolves.toBe(false);
    expect(saveMeal).not.toHaveBeenCalled();
  });

  it.each([
    ["an 'at least' figure", nutrition({ complete: false })],
    ["a withheld figure", nutrition({ per_serving: null, withheld_reason: "coverage" })],
    ["no figures at all (the setting is off)", null],
  ])("writes nothing for %s", async (_, figure) => {
    await expect(saveCookedMeal(5, "Porridge", figure, NOW)).resolves.toBe(false);
    expect(saveMeal).not.toHaveBeenCalled();
  });

  it("swallows a refusal, since the meal is cooked either way", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    saveMeal.mockRejectedValue(Object.assign(new Error("Mealbot may not write meals to Apple Health"), { code: "DENIED" }));
    await expect(saveCookedMeal(5, "Porridge", nutrition(), NOW)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith("Health: meal not saved", expect.any(Error));
    warn.mockRestore();
  });
});

describe("removeCookedMeal", () => {
  it("takes back the entry of that meal", async () => {
    await removeCookedMeal(5);
    expect(removeMeal).toHaveBeenCalledWith({ id: "5" });
  });

  it("does nothing in a browser", async () => {
    isPluginAvailable.mockReturnValue(false);
    await removeCookedMeal(5);
    expect(removeMeal).not.toHaveBeenCalled();
  });

  it("swallows a failure, also from an app version that cannot remove yet", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    removeMeal.mockRejectedValue(Object.assign(new Error("not implemented"), { code: "UNIMPLEMENTED" }));
    await expect(removeCookedMeal(5)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("Health: meal not removed", expect.any(Error));
    warn.mockRestore();
  });
});
