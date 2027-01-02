/// <reference types="node" />
// What every page for SEARCH must hold (docs/search-pages.md), unlike the ad
// landings (adLandings.test.ts), which must stay out of search. What is special
// to a page has its own check: weeklyPlanPage.test.ts for the gluten-free week,
// .github/scripts/check-opened-page.py for the times of the two pages about how long food keeps,
// perPerson.test.ts for the grams per person, pieceWeights.test.ts for the weight of one piece.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_CS } from "./forbiddenCs";

const PAGES = [
  {
    NAME: "bezlepkovy-jidelnicek",
    h1: "Bezlepkový jídelníček na týden",
    title: "Bezlepkový jídelníček na týden s recepty a nákupním seznamem | Mealbot",
  },
  {
    NAME: "jak-dlouho-vydrzi-po-otevreni",
    h1: "Jak dlouho vydrží potraviny po otevření",
    title: "Jak dlouho vydrží potraviny po otevření: tabulka | Mealbot",
  },
  {
    NAME: "jak-dlouho-vydrzi-v-lednici",
    h1: "Jak dlouho vydrží maso a hotové jídlo v lednici a mrazáku",
    title: "Jak dlouho vydrží maso a hotové jídlo v lednici a mrazáku | Mealbot",
  },
  {
    NAME: "kolik-ryze-testovin-a-masa-na-osobu",
    h1: "Kolik rýže, těstovin, brambor a masa na osobu",
    title: "Kolik rýže, těstovin a masa na osobu: tabulka i pro děti | Mealbot",
  },
  {
    NAME: "kolik-vazi-cibule-mrkev-a-vejce",
    h1: "Kolik váží cibule, mrkev, brambora nebo vejce",
    title: "Kolik váží cibule, mrkev a vejce: tabulka v gramech | Mealbot",
  },
];

const read = (file: string): string => readFileSync(resolve(process.cwd(), file), "utf-8");
const parsed = (html: string): Document => new DOMParser().parseFromString(html, "text/html");
const clean = (node: Element | null): string => (node?.textContent ?? "").replace(/\s+/g, " ").trim();

describe.each(PAGES)("/cs/$NAME", ({ NAME, h1, title }) => {
  const FILE = `cs/${NAME}.html`;
  const URL = `https://trymealbot.com/cs/${NAME}`;
  const html = read(FILE);
  const doc = parsed(html);
  const all = (selector: string): HTMLElement[] => [...doc.querySelectorAll<HTMLElement>(selector)];
  const mainText = clean(doc.querySelector("main"));

  it("is indexable, with a canonical to itself and no hreflang twin", () => {
    expect(doc.querySelector('meta[name="robots"]')).toBeNull();
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(URL);
    expect(html).not.toMatch(/hreflang=/);
    expect(doc.documentElement.lang).toBe("cs");
    expect(doc.title).toBe(title);
    expect(doc.querySelector('meta[name="description"]')?.getAttribute("content")?.length).toBeLessThanOrEqual(160);
  });

  it("is in the sitemap once, claiming no equivalent in another language", () => {
    const blocks = [...read("public/sitemap.xml").matchAll(/<url>[\s\S]*?<\/url>/g)].map((m) => m[0]);
    const own = blocks.filter((b) => b.includes(`<loc>${URL}</loc>`));
    expect(own).toHaveLength(1);
    expect(own[0]).not.toContain("xhtml:link");
  });

  it("is served by nginx from its own file, not the app's catch-all", () => {
    expect(read("nginx.conf")).toMatch(
      new RegExp(`location = /cs/${NAME} \\{\\s*try_files /cs/${NAME}\\.html =404;\\s*\\}`),
    );
  });

  it("leads on to another of these pages, and one of them leads here", () => {
    const others = PAGES.filter((page) => page.NAME !== NAME);
    const leads = (from: Document, to: string) => from.querySelector(`main a[href="/cs/${to}"]`) !== null;
    expect(others.some((page) => leads(doc, page.NAME))).toBe(true);
    expect(others.some((page) => leads(parsed(read(`cs/${page.NAME}.html`)), NAME))).toBe(true);
  });

  it("is linked from the Czech home page", () => {
    expect(read("cs/index.html")).toContain(`<a href="/cs/${NAME}">`);
  });

  it("has one h1, unique ids, and no jump that leads nowhere", () => {
    expect(html).not.toMatch(/<[a-z]+&/); // a hard space put inside a tag: the link is gone, the build only warns
    expect(all("h1").map(clean)).toEqual([h1]);
    const ids = all("[id]").map((el) => el.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    const jumps = all("a[href^='#']").map((a) => a.getAttribute("href")!.slice(1));
    expect(jumps.filter((id) => !ids.includes(id))).toEqual([]);
  });

  it("carries the brand stylesheet of /cs byte for byte", () => {
    const brand = (page: string): string => page.match(/<style>[\s\S]*?<\/style>/)?.[0].replace(/\r\n/g, "\n") ?? "";
    expect(brand(html).length).toBeGreaterThan(5000);
    expect(brand(html)).toBe(brand(read("cs/index.html")));
  });

  it("writes Czech typography and makes no claim the app does not back", () => {
    // An en dash only in a range of numbers.
    expect(mainText.replace(/(\d)–(?=\d)/g, "$1")).not.toMatch(/[—–…”"]/);
    expect(mainText.match(/„/g)?.length).toBe(mainText.match(/“/g)?.length);
    for (const pattern of FORBIDDEN_CS) expect(mainText).not.toMatch(pattern);
    expect(mainText).not.toMatch(/(^|[^\p{L}])koukn/iu);
  });

  it("shows its own title and the Czech card when somebody sends the link on", () => {
    const of = (name: string) => doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content");
    expect(of("og:url")).toBe(doc.querySelector('link[rel="canonical"]')?.getAttribute("href"));
    expect(`${of("og:title")} | Mealbot`).toBe(doc.title);
    expect(of("og:description")).toBe(of("description"));
    expect(of("og:image")).toBe("https://trymealbot.com/og-cs.png");
  });

  it("invites once, with the button, price and trial of the other landings", () => {
    expect(html).toContain('<a id="cta-primary" class="btn btn-primary btn-big" href="/app">Vyzkoušet 10 dní zdarma</a>');
    expect(all(".btn-big")).toHaveLength(1);
    expect(mainText.split("Vyzkoušet 10 dní zdarma").join("")).not.toMatch(/zdarma/i);
    const note = clean(doc.getElementById("cta-note"));
    expect(note).toContain("4,99 € měsíčně, nebo 35,88 € za rok");
    expect(note).toContain("Bez platební karty, po 10 dnech zkušební doba sama skončí.");
    // What cta.ts rewrites when registration closes.
    for (const id of ["access", "access-heading", "access-intro", "access-form"]) expect(doc.getElementById(id), id).not.toBeNull();
  });

  // Built output: what nginx serves. ci.yml builds before it tests.
  const dist = resolve(process.cwd(), "dist", FILE);
  it("is built (run `npm run build` first) and loads hashed assets only", () => {
    expect(existsSync(dist)).toBe(true);
    const built = readFileSync(dist, "utf-8");
    expect(built).not.toContain("/src/");
    expect(built).toMatch(/<script type="module" crossorigin src="\/assets\/[^"]+\.js"><\/script>/);
    expect(built).not.toMatch(/name="robots"/);
  });
});
