import { describe, it, expect } from "vitest";
import { untranslatedEnglishIn } from "./i18nAssertions";
import { en } from "../i18n/en";

function node(text: string): HTMLElement {
  const div = document.createElement("div");
  div.textContent = text;
  return div;
}

describe("untranslatedEnglishIn", () => {
  it("lets a proper name through, and still catches the English word inside it", () => {
    // No key is "Open" on its own today (the plan list's cards open
    // themselves; "Open {meal}" stops at its placeholder), so the test brings
    // its own: without one the first assertion would pass for want of
    // anything to match.
    const dictionary = en as Record<string, string>;
    dictionary["test.open"] = "Open";
    try {
      // Czech copy names the database in English; its "Open" is not a missed key.
      expect(untranslatedEnglishIn(node("Obsahuje informace z databáze Open Food Facts."))).toEqual([]);
      // The control: the same word as a label of its own is a missed translation.
      expect(untranslatedEnglishIn(node("Open"))).toContain("test.open: Open");
      expect(untranslatedEnglishIn(node("Open Food Facts · Open"))).toContain("test.open: Open");
    } finally {
      delete dictionary["test.open"];
    }
  });

  it("still reports a key whose own English value contains a proper name", () => {
    const keys = untranslatedEnglishIn(node(en["prefs.showNutritionHint"])).map((f) => f.split(":")[0]);
    expect(keys).toContain("prefs.showNutritionHint");
  });
});
