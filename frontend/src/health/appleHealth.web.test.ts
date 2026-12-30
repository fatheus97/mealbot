import { describe, expect, it, vi } from "vitest";
import { saveCookedMeal } from "./appleHealth";

// No mock of @capacitor/core here: the real one, in a browser-like page with
// neither a web implementation nor the native bridge, has to say the plugin
// is missing, or a core upgrade could make the web app call a plugin that
// is not there.
describe("saveCookedMeal with the real Capacitor core", () => {
  it("does nothing in a browser", async () => {
    const warn = vi.spyOn(console, "warn");
    await expect(saveCookedMeal(5, "Porridge", {
      day_index: 0, meal_index: 0, withheld_reason: null, servings: 1, complete: true, coverage: 1,
      per_serving: { kcal: 540, kj: 2259, protein: 21, fat: 12, carbohydrate: 80 },
      ingredients: [], leftover_of: null, sources: ["ciqual"],
    }, new Date())).resolves.toBe(false);
    // Returned before trying, not after a failed call.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
