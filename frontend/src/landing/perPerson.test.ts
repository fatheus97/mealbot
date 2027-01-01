import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { people, sumForTheFamily } from "./perPerson";

const PAGE = readFileSync(resolve(process.cwd(), "cs/kolik-ryze-testovin-a-masa-na-osobu.html"), "utf-8");

const sums = (): Record<string, string> =>
  Object.fromEntries(
    [...document.querySelectorAll("#together li")].map((li) => [
      li.querySelector("span")?.textContent?.replaceAll("\u00a0", " ") ?? "",
      li.querySelector("strong")?.textContent ?? "",
    ]),
  );

const type = (id: string, value: string): void => {
  const input = document.getElementById(id) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("grams per person", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = new DOMParser().parseFromString(PAGE, "text/html").documentElement.innerHTML;
  });

  // Rádce školní jídelny 3 (SZÚ 2016), pages 20 and 21, and page 30 for an adult's potatoes.
  it("shows what the guide says", () => {
    const rows = [...document.querySelectorAll("tr[data-per-person]")].map((row) =>
      [...row.children].map((cell) => cell.textContent?.replaceAll("\u00a0", " ")).join(" | "),
    );
    expect(rows).toEqual([
      "Rýže, bulgur, pohanka | 45 | 60 | 70 | 80",
      "Těstoviny, kuskus | 45 | 60 | 70 | 80",
      "Brambory | 160 | 190 | 230 | 260",
      "Houskový knedlík | 100 | 100 | 130 | 160",
      "Maso bez kosti | 65 | 75 | 80 | 100",
      "Mleté maso | 50 | 60 | 65 | 80",
      "Kuře s kostí a kůží | 125 | 175 | 200 | 250",
      "Jiné maso s kostí | 85 | 95 | 100 | 125",
      "Ryba | 75 | 105 | 120 | 150",
      "Luštěniny jako hlavní jídlo | 80 | 90 | 100 | 100",
      "Dušená zelenina, aspoň | 70 | 100 | 120 | 150",
      "Syrová zelenina, aspoň | 70 | 100 | 100 | 120",
    ]);
    // What a child of some age eats of an adult's potatoes, from the monthly amounts on page 18.
    expect([1600, 1900, 2300].map((g) => Math.round((g / 2620) * 26) * 10)).toEqual([160, 190, 230]);
  });

  it("adds it up for the family, and again when it changes", () => {
    expect(document.getElementById("vypocet")?.hidden).toBe(true); // a page without the script
    sumForTheFamily(document);
    expect(document.getElementById("vypocet")?.hidden).toBe(false);
    expect(Object.keys(sums())).toHaveLength(12);
    expect(sums()).toMatchObject({ "Rýže, bulgur, pohanka": "205 g", "Maso bez kosti": "265 g", "Dušená zelenina, aspoň": "370 g" });
    type("eaters-1", "1");
    type("eaters-0", "");
    expect(sums()).toMatchObject({ "Rýže, bulgur, pohanka": "220 g", Brambory: "710 g" });
    type("eaters-3", "0");
    expect(sums()["Dušená zelenina, aspoň"]).toBe("100 g");
  });

  it("does nothing on a page without the sum", () => {
    document.getElementById("eaters-2")?.remove();
    sumForTheFamily(document);
    expect(document.getElementById("vypocet")?.hidden).toBe(true);
  });
});

it.each([["2", 2], ["", 0], ["-3", 0], ["2.7", 2], ["999", 50], ["abc", 0]])("reads %j as %i people", (typed, n) => {
  expect(people(typed)).toBe(n);
});
