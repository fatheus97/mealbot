import { describe, expect, it } from "vitest";
import { czk, monthsBetween, monthsFrom, niceTop, percent, short, statement } from "./numbers";

const plain = (text: string) => text.replace(/\u00a0/g, " ");

describe("the admin's numbers", () => {
  it.each([[0, "0"], [0.034, "0,034"], [0.35, "0,35"], [7.25, "7,3"], [7, "7"], [45.6, "46"], [999, "999"], [45_300, "45,3k"], [1_250_000, "1,3M"]])(
    "%s is short for %s", (n, text) => expect(plain(short(n))).toBe(text));
  it("shows hellers only where they say something", () => {
    expect([5.3, 99.99, 100.4, -1234.5].map((n) => plain(czk(n)))).toEqual(["5,30 Kč", "99,99 Kč", "100 Kč", "-1 235 Kč"]);
  });
  it("never writes a small cost as nothing", () => {
    expect([0, 0.3, -0.3, 0.6, 1234, -1234].map((n) => plain(statement(n)))).toEqual(["0", "< 1", "> −1", "1", "1 234", "−1 234"]);
  });
  it.each([[0, 0, "0 %"], [1, 400, "< 1 %"], [1, 4, "25 %"]])("%s of %s is %s", (part, of, text) => expect(percent(part, of)).toBe(text));
  it.each([[0, 1], [0.35, 0.4], [1, 1], [101, 200], [230, 300], [2700, 3000], [7800, 8000], [8100, 10_000]])("an axis up to %s ends at %s", (max, top) => {
    expect(niceTop(max)).toBeCloseTo(top);
  });
  it("counts months over the new year", () => {
    expect(monthsFrom("2026-12-01", 3)).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
    expect(monthsBetween("2026-12-01", "2027-03-01")).toBe(3);
  });
});
