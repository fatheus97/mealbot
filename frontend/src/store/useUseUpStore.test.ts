import { describe, it, expect } from "vitest";
import { useUseUpStore } from "./useUseUpStore";
import { FIELD_LIMITS } from "../constants/fieldLimits";

const store = () => useUseUpStore.getState();
const chips = (mode: "plan_ahead" | "cook_now" = "plan_ahead") => store().lists[mode].chips;

describe("useUseUpStore", () => {
  it("prefills each list from the use-soon names, in their order", () => {
    store().sync("plan_ahead", ["chicken", "cream"]);
    expect(chips()).toEqual(["chicken", "cream"]);
    // The other form keeps its own list (board D-New), filled the same way.
    expect(chips("cook_now")).toEqual([]);
  });

  it("keeps the chips the user changed and adds only what newly turned use soon", () => {
    store().sync("plan_ahead", ["chicken"]);
    store().edit("plan_ahead", ["chicken", "pasta"]);
    store().sync("plan_ahead", ["chicken", "cream"]);
    expect(chips()).toEqual(["chicken", "pasta", "cream"]);
  });

  it("never brings back a prefilled chip the user removed", () => {
    store().sync("plan_ahead", ["chicken", "cream"]);
    store().edit("plan_ahead", ["cream"]);
    store().sync("plan_ahead", ["chicken", "cream"]);
    store().sync("plan_ahead", ["Chicken", "cream", "peppers"]);
    expect(chips()).toEqual(["cream", "peppers"]);
  });

  it("drops a prefilled chip once its food stops being use soon, never one the user added", () => {
    // Cooked away, or the switch turned off: planning around it again would
    // put it on the next shopping list.
    store().sync("plan_ahead", ["chicken"]);
    store().edit("plan_ahead", ["chicken", "pasta"]);
    store().sync("plan_ahead", []);
    expect(chips()).toEqual(["pasta"]);
    // Use soon again later (a new pack): offered afresh.
    store().sync("plan_ahead", ["chicken"]);
    expect(chips()).toEqual(["pasta", "chicken"]);
  });

  it("does not drop a chip the user re-added by hand when its food stops being use soon", () => {
    store().sync("plan_ahead", ["chicken"]);
    store().toggle("plan_ahead", "chicken");
    store().toggle("plan_ahead", "chicken");
    store().sync("plan_ahead", []);
    expect(chips()).toEqual(["chicken"]);
  });

  it("does not duplicate a chip the user typed in another case", () => {
    store().edit("plan_ahead", ["Chicken"]);
    store().sync("plan_ahead", ["chicken"]);
    expect(chips()).toEqual(["Chicken"]);
    // And having been offered, it stays out once the user removes it.
    store().edit("plan_ahead", []);
    store().sync("plan_ahead", ["chicken"]);
    expect(chips()).toEqual([]);
  });

  it("stops at the chip limit, and what did not fit does not slip in later", () => {
    const many = Array.from({ length: FIELD_LIMITS.ingredientsToUse + 2 }, (_, i) => `food ${i}`);
    store().sync("plan_ahead", many);
    expect(chips()).toEqual(many.slice(0, FIELD_LIMITS.ingredientsToUse));
    store().edit("plan_ahead", chips().slice(1));
    store().sync("plan_ahead", [...many]);
    expect(chips()).toHaveLength(FIELD_LIMITS.ingredientsToUse - 1);
  });

  it("prefills one Cook now recipe with the earliest 5 only; the plan takes all", () => {
    const six = ["a", "b", "c", "d", "e", "f"];
    store().sync("cook_now", six);
    store().sync("plan_ahead", six);
    expect(chips("cook_now")).toEqual(six.slice(0, 5));
    expect(chips()).toEqual(six);
    // Only prefill stops at 5: the panel's "+" adds on up to the request limit.
    store().toggle("cook_now", "f");
    expect(chips("cook_now")).toEqual(six);
  });

  it("toggles a name in and out, and adds nothing to a full list", () => {
    store().toggle("cook_now", "eggs");
    expect(chips("cook_now")).toEqual(["eggs"]);
    store().toggle("cook_now", "EGGS");
    expect(chips("cook_now")).toEqual([]);
    const full = Array.from({ length: FIELD_LIMITS.ingredientsToUse }, (_, i) => `food ${i}`);
    store().edit("cook_now", full);
    store().toggle("cook_now", "eggs");
    expect(chips("cook_now")).toEqual(full);
  });

  it("leaves the state alone when a sync changes nothing", () => {
    store().sync("plan_ahead", ["chicken"]);
    const before = store().lists;
    store().sync("plan_ahead", ["chicken"]);
    expect(store().lists).toBe(before);
  });

  it("names the form on screen; a form leaving releases only its own claim", () => {
    store().claim("cook_now");
    store().release("plan_ahead");
    expect(store().target).toBe("cook_now");
    store().release("cook_now");
    expect(store().target).toBeNull();
  });

  it("forgets everything on reset (a session ending)", () => {
    store().sync("plan_ahead", ["chicken"]);
    store().claim("plan_ahead");
    store().reset();
    expect(chips()).toEqual([]);
    expect(store().target).toBeNull();
    store().sync("plan_ahead", ["chicken"]);
    expect(chips()).toEqual(["chicken"]);
  });
});
