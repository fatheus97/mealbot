import { describe, it, expect } from "vitest";
import { isExpired, leftAfterPlans, namesToUseSoon, plannableNames, STILL_FINE_EXTENSION_DAYS } from "./expiry";
import { todayISO, addDaysISO } from "./planDates";
import type { StockItem } from "../types";

function item(over: Partial<StockItem> = {}): StockItem {
  return {
    id: 1,
    name: "Yogurt",
    quantity_grams: 500,
    need_to_use: false,
    expiration_date: addDaysISO(todayISO(), -3),
    ...over,
  };
}

describe("isExpired", () => {
  it("is true only PAST the date, not on it", () => {
    // On the date itself the food is still within its own stated life, so
    // asking the user to judge it would be asking too early.
    expect(isExpired(item({ expiration_date: addDaysISO(todayISO(), -1) }))).toBe(true);
    expect(isExpired(item({ expiration_date: todayISO() }))).toBe(false);
    expect(isExpired(item({ expiration_date: addDaysISO(todayISO(), 1) }))).toBe(false);
  });

  it("is false for an item with no date at all", () => {
    expect(isExpired(item({ expiration_date: null }))).toBe(false);
  });

  it("is NARROWER than the fridge's need_to_use window", () => {
    // get_fridge_items auto-ticks need_to_use at today+2. "Use this up soon"
    // and "is this still edible?" are different questions, and prompting on
    // the former would train the user to click through the latter.
    const soon = item({ expiration_date: addDaysISO(todayISO(), 2), need_to_use: true });
    expect(isExpired(soon)).toBe(false);
  });

  it("compares far-apart years correctly as dates, not strings by length", () => {
    expect(isExpired(item({ expiration_date: "2019-12-31" }))).toBe(true);
    expect(isExpired(item({ expiration_date: "2099-01-01" }))).toBe(false);
  });
});

describe("STILL_FINE_EXTENSION_DAYS", () => {
  it("is a positive re-ask interval, so an answered item cannot stay expired", () => {
    // A zero or negative value would leave the item past its date, so the very
    // next finished plan would ask about it again — the loop this prevents.
    expect(STILL_FINE_EXTENSION_DAYS).toBeGreaterThan(0);
    const pushed = addDaysISO(todayISO(), STILL_FINE_EXTENSION_DAYS);
    expect(isExpired(item({ expiration_date: pushed }))).toBe(false);
  });
});

describe("leftAfterPlans", () => {
  it("is what the plans leave, never less than nothing", () => {
    expect(leftAfterPlans({ quantity_grams: 550, planned_grams: 400 })).toBe(150);
    expect(leftAfterPlans({ quantity_grams: 250, planned_grams: 400 })).toBe(0);
    expect(leftAfterPlans({ quantity_grams: 250 })).toBe(250);
  });
});

describe("plannableNames", () => {
  it("leaves out food the confirmed plans will use up", () => {
    const names = plannableNames([
      item({ name: "carrots", expiration_date: null, quantity_grams: 400, planned_grams: 400 }),
      item({ name: "rice", expiration_date: null, quantity_grams: 1000, planned_grams: 300 }),
    ]);
    expect(names).toEqual(["rice"]);
  });

  it("offers everything except food past its date", () => {
    // The server leaves past-dated food out of every generation, so a chip
    // for it would ask the model to plan around it anyway.
    const names = plannableNames([
      item({ name: "old milk", expiration_date: addDaysISO(todayISO(), -1) }),
      item({ name: "yogurt", expiration_date: todayISO() }),
      item({ name: "oats", expiration_date: null }),
    ]);
    expect(names).toEqual(["yogurt", "oats"]);
  });

  it("is empty while the fridge has not loaded", () => {
    expect(plannableNames(undefined)).toEqual([]);
  });
});

describe("namesToUseSoon", () => {
  it("is what the fridge tags use soon, earliest date first, undated last", () => {
    const names = namesToUseSoon([
      item({ name: "cream", need_to_use: true, expiration_date: addDaysISO(todayISO(), 2) }),
      item({ name: "opened jar", need_to_use: true, expiration_date: null }),
      item({ name: "carrots", need_to_use: false, expiration_date: addDaysISO(todayISO(), 1) }),
      item({ name: "chicken", need_to_use: true, expiration_date: todayISO() }),
    ]);
    expect(names).toEqual(["chicken", "cream", "opened jar"]);
  });

  it("leaves out food past its date, which no generation sees", () => {
    const names = namesToUseSoon([
      item({ name: "old milk", need_to_use: true, expiration_date: addDaysISO(todayISO(), -1) }),
    ]);
    expect(names).toEqual([]);
  });

  it("leaves out food the confirmed plans will use up", () => {
    const names = namesToUseSoon([
      item({ name: "carrots", need_to_use: true, expiration_date: null, quantity_grams: 400, planned_grams: 400 }),
      item({ name: "leek", need_to_use: true, expiration_date: null, quantity_grams: 400, planned_grams: 100 }),
    ]);
    expect(names).toEqual(["leek"]);
  });

  it("names a food once, however many packs of it there are", () => {
    const names = namesToUseSoon([
      item({ name: "Eggs", need_to_use: true, expiration_date: addDaysISO(todayISO(), 2) }),
      item({ name: " eggs ", need_to_use: true, expiration_date: addDaysISO(todayISO(), 1) }),
    ]);
    expect(names).toEqual(["eggs"]);
  });

  it("is empty while the fridge has not loaded", () => {
    expect(namesToUseSoon(undefined)).toEqual([]);
  });
});
