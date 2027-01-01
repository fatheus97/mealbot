/// <reference types="node" />
// What only /cs/kolik-vazi-cibule-mrkev-a-vejce has: numbers that must agree with
// each other and with the app. What it shares with the other pages: searchPages.test.ts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { PIECE_WEIGHTS_G } from "../utils/pieces";

const doc = new DOMParser().parseFromString(
  readFileSync(resolve(process.cwd(), "cs/kolik-vazi-cibule-mrkev-a-vejce.html"), "utf-8"),
  "text/html",
);
const rows = (section: string): string[][] =>
  [...doc.querySelectorAll(`#${section} tbody tr`)]
    .map((row) => [...row.children].map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim()))
    .filter((cells) => cells.length > 1);
const text = (id: string): string => (doc.getElementById(id)?.textContent ?? "").replace(/\s+/g, " ");

it("lists every food with three sizes, the small one first", () => {
  expect(rows("tabulka")).toHaveLength(19);
  for (const [food, ...sizes] of rows("tabulka")) {
    const grams = sizes.map(Number);
    expect(grams, food).toHaveLength(3);
    expect(grams, food).toEqual([...grams].sort((a, b) => a - b));
    expect(new Set(grams).size, food).toBe(3);
  }
});

it("says in its first sentences what its tables say", () => {
  const medium = new Map(rows("tabulka").map(([food, , grams]) => [food, grams]));
  for (const [food, word] of [["Cibule", "asi"], ["Mrkev", "mrkev"], ["Brambora", "brambora"], ["Rajče", "rajče"], ["Paprika", "paprika"]] as const) {
    expect(text("hero")).toContain(`${word} ${medium.get(food)} g`);
  }
  expect(text("hero")).toContain(`česneku má ${new Map(rows("jeden").map(([a, b]) => [a, b])).get("Stroužek česneku")} g`);
  expect(rows("vejce")[1]).toEqual(["M", "53 až 63 g", "asi 50 g"]);
});

it("counts what to buy from what is lost", () => {
  expect(rows("ubytek").length).toBeGreaterThan(10);
  for (const [food, lost, buy] of rows("ubytek")) {
    expect(buy, food).toBe(`${Math.ceil(500 / (1 - parseInt(lost ?? "") / 100) / 10) * 10} g`);
  }
  expect(text("ubytek")).toContain(`kupte v zimě ${Math.round(250 / 0.65)} g`);
});

// The app shows "2 ks" for the same grams. Where the two differ on purpose, docs/search-pages.md says why.
it("agrees with the pieces the app counts", () => {
  const medium = new Map(rows("tabulka").map(([food, , grams]) => [food, Number(grams)]));
  for (const [food, key] of [["Cibule", "onion"], ["Mrkev", "carrot"], ["Rajče", "tomato"], ["Paprika", "bell pepper"], ["Cuketa", "courgette"], ["Jablko", "apple"], ["Hruška", "pear"], ["Banán", "banana"], ["Pomeranč", "orange"], ["Broskev", "peach"], ["Jarní cibulka", "spring onion"]] as const) {
    expect(Math.abs(medium.get(food)! - PIECE_WEIGHTS_G[key]!), food).toBeLessThanOrEqual(5);
  }
});
