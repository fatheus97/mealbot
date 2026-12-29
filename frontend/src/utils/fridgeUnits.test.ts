import { describe, it, expect } from "vitest";
import { makeI18n } from "../i18n";
import { formatStockAmount, inputValue, inUnit, knownPieceGrams, packsText, shownUnit, toGrams } from "./fridgeUnits";

const en = makeI18n("en");
const cs = makeI18n("cs");

describe("formatStockAmount", () => {
  it("calls the pieces of a tinned food tins, and says when the weight is drained", () => {
    const beans = { grams: 240, total_grams: 400 };
    expect(formatStockAmount(480, "ks", 240, cs, beans)).toBe("2 plechovky (480 g po slití)");
    expect(formatStockAmount(360, "ks", 240, cs, beans)).toBe("1,5 plechovky (360 g po slití)");
    // Typed with the weight of the whole tin: that is not a drained weight.
    expect(formatStockAmount(800, "ks", 400, cs, beans)).toBe("2 plechovky (800 g)");
    // A row in grams stays as it was typed: nobody said which of the two weights it is.
    expect(formatStockAmount(400, "g", null, cs, beans)).toBe("400 g");
  });

  it("shows grams and millilitres whole, as the fridge showed grams before", () => {
    expect(formatStockAmount(250.4, "g", null, en)).toBe("250 g");
    expect(formatStockAmount(1000, "ml", null, en)).toBe("1000 ml");
    // No unit (a fixture or a cache from before units) is grams.
    expect(formatStockAmount(1400, undefined, undefined, en)).toBe("1400 g");
  });

  it("counts pieces to at most one decimal, in the UI's language", () => {
    expect(formatStockAmount(360, "ks", 60, en)).toBe("6 pcs");
    expect(formatStockAmount(300, "ks", 120, en)).toBe("2.5 pcs");
    expect(formatStockAmount(300, "ks", 120, cs)).toBe("2,5 ks");
    expect(formatStockAmount(350, "ks", 60, cs)).toBe("5,8 ks");
  });

  it("shows pieces with no weight in grams: there is nothing to count by", () => {
    expect(formatStockAmount(360, "ks", null, en)).toBe("360 g");
    expect(shownUnit("ks", null)).toBe("g");
    expect(shownUnit("ks", 60)).toBe("ks");
    expect(shownUnit("ml", null)).toBe("ml");
  });
});

describe("conversions", () => {
  it("keeps the number for g and ml and counts by the weight for pieces", () => {
    expect(inUnit(500, "ml", null)).toBe(500);
    expect(inUnit(360, "ks", 60)).toBe(6);
    expect(toGrams(6, "ks", 60)).toBe(360);
    expect(toGrams(500, "ml", null)).toBe(500);
    expect(Number.isNaN(toGrams(NaN, "ks", 60))).toBe(true);
  });

  it("fills a field with a number that parses back (a dot, pieces to one decimal)", () => {
    expect(inputValue(12.5, "g", null)).toBe("12.5");
    expect(inputValue(350, "ks", 60)).toBe("5.8");
    expect(inputValue(360, "ks", 60)).toBe("6");
  });
});

describe("packsText", () => {
  it.each([
    ["two packs", { quantity_grams: 200, pack_grams: 100 }, "2 × 100 g"],
    ["packs of a third of a kilo", { quantity_grams: 1000, pack_grams: 1000 / 3 }, "3 × 333 g"],
    ["cartons", { quantity_grams: 2000, unit: "ml" as const, pack_grams: 1000 }, "2 × 1000 ml"],
    ["pieces that come several in a pack", { quantity_grams: 500, unit: "ks" as const, piece_grams: 50, pack_grams: 250 }, "2 × 250 g"],
    ["pieces that are packs", { quantity_grams: 600, unit: "ks" as const, piece_grams: 150, pack_grams: 150 }, null],
    ["one pack", { quantity_grams: 200, pack_grams: 200 }, null],
    ["a part of the second pack", { quantity_grams: 150, pack_grams: 100 }, null],
    ["a size nobody knows", { quantity_grams: 200, pack_grams: null }, null],
    ["an amount not typed yet", { quantity_grams: NaN, pack_grams: 100 }, null],
  ])("names %s", (_what, item, text) => {
    expect(packsText(item, en)).toBe(text);
  });
});

describe("knownPieceGrams", () => {
  it("knows a piece only by an exact name of the English table", () => {
    expect(knownPieceGrams(" Egg ")).toBe(55);
    expect(knownPieceGrams("banana")).toBe(120);
    // The table is English: a Czech name, a plural or a near miss is no match.
    expect(knownPieceGrams("vejce")).toBeNull();
    expect(knownPieceGrams("eggs")).toBeNull();
    expect(knownPieceGrams("")).toBeNull();
    // An inherited property is no food.
    expect(knownPieceGrams("constructor")).toBeNull();
  });
});
