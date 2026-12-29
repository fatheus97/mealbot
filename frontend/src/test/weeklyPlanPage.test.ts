/// <reference types="node" />
// /cs/bezlepkovy-jidelnicek: a whole gluten-free week for people who search,
// unlike the ad landings (adLandings.test.ts), which must stay out of search.
// Two things make the page worth having, and both rot silently when somebody
// edits a recipe: the one shopping list covers every recipe, and nothing on it
// has gluten. Rules for the next such page: docs/search-pages.md.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_CS } from "./forbiddenCs";

const NAME = "bezlepkovy-jidelnicek";
const FILE = `cs/${NAME}.html`;
const URL = `https://trymealbot.com/cs/${NAME}`;

const read = (file: string): string => readFileSync(resolve(process.cwd(), file), "utf-8");
const html = read(FILE);
const doc = new DOMParser().parseFromString(html, "text/html");
const all = <T extends HTMLElement>(selector: string, root: ParentNode = doc): T[] => [...root.querySelectorAll<T>(selector)];
const clean = (node: Element | null): string => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const main = doc.querySelector("main")!;
const mainText = clean(main);
const recipes = all("article.recipe").filter((a) => a.querySelector(".ing"));
const shopping = all(".shop li");

/** "1,5 kg" or "400 g" in grams; a millilitre counts as a gram, as in the app. */
const grams = (amount: string, unit: string): number =>
  Number(amount.replace(",", ".")) * (unit === "kg" || unit === "l" ? 1000 : 1);

/** The grain words no line may hold. Each stands alone or as a beginning, so
 *  „zažitá“ or „sladká paprika“ is not a hit. Oats only count when certified,
 *  and the page has none. */
const GLUTEN =
  /(?<!\p{L})(pšeni|žit[oan]|ječm|ječn|ov(es|sa|se)|špald|kamut|tritikal|kuskus|bulgur|krupk|krup(?!ic)|kroup|strouhan|seitan|semolin|slad(?![kiu])|cereáli|knedl|rohlík|housk|polohrub|hladk[áéo]u? mouk|hrub[áéo]u? mouk|sójov[áéo]u? omáčk)/iu;
/** Foods that exist both with gluten and without: only the labelled ones do. */
const NEEDS_LABEL = /chl[eé]b|těstovin|gnocchi|mouk|krupic|pohank|jáh[le]|bujón/i;

describe("the page in search", () => {
  it("is indexable, with a canonical to itself and no hreflang twin", () => {
    expect(doc.querySelector('meta[name="robots"]')).toBeNull();
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(URL);
    expect(html).not.toMatch(/hreflang=/);
    expect(doc.documentElement.lang).toBe("cs");
    expect(doc.title).toMatch(/^Bezlepkový jídelníček na týden .* \| Mealbot$/);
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

  it("is linked from the Czech home page", () => {
    expect(read("cs/index.html")).toContain(`<a href="/cs/${NAME}">`);
  });

  it("has one h1, unique ids, and no jump that leads nowhere", () => {
    expect(all("h1").map(clean)).toEqual(["Bezlepkový jídelníček na týden"]);
    const ids = all("[id]").map((el) => el.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    const jumps = all("a[href^='#']").map((a) => a.getAttribute("href")!.slice(1));
    expect(jumps.length).toBeGreaterThan(30);
    expect(jumps.filter((id) => !ids.includes(id))).toEqual([]);
  });

  it("carries the brand stylesheet of /cs byte for byte", () => {
    const brand = (page: string): string => page.match(/<style>[\s\S]*?<\/style>/)?.[0].replace(/\r\n/g, "\n") ?? "";
    expect(brand(html).length).toBeGreaterThan(5000);
    expect(brand(html)).toBe(brand(read("cs/index.html")));
  });
});

describe("the week", () => {
  it("has three meals on each of seven days, in the overview and below it", () => {
    const days = all(".week > li");
    expect(days).toHaveLength(7);
    for (const day of days) {
      const id = day.querySelector("a")!.getAttribute("href")!;
      const linked = all("ul a", day).map((a) => a.getAttribute("href")!.slice(1));
      expect(linked).toHaveLength(3);
      expect(all("article", doc.querySelector(id)!).map((a) => a.id)).toEqual(linked);
    }
  });

  it("writes every recipe out: portions, ingredients and steps", () => {
    expect(recipes).toHaveLength(18);
    for (const r of recipes) {
      expect(clean(r.querySelector("p.muted")), r.id).toMatch(/(Snídaně|Oběd|Večeře) · [24] porce/);
      expect(all(".ing li", r).length, r.id).toBeGreaterThanOrEqual(5);
      expect(all(".method li", r).length, r.id).toBeGreaterThanOrEqual(3);
    }
    // The other three are the second half of a dish cooked the day before.
    const rest = all("article.recipe").filter((a) => !a.querySelector(".ing"));
    expect(rest).toHaveLength(3);
    for (const r of rest) {
      const source = doc.querySelector(r.querySelector("a")!.getAttribute("href")!);
      expect(clean(source!.querySelector("p.muted")), r.id).toContain("4 porce");
    }
  });
});

describe("the shopping list", () => {
  const bought = new Map(shopping.map((li) => [li.dataset.food!, Number(li.dataset.g)]));

  it("covers every ingredient of every recipe, and lists nothing that is not cooked", () => {
    const cooked = new Map<string, number>();
    for (const li of all("article .ing li[data-food]")) {
      cooked.set(li.dataset.food!, (cooked.get(li.dataset.food!) ?? 0) + Number(li.dataset.g));
    }
    expect(bought.size).toBe(shopping.length);
    const short = [...cooked].filter(([food, g]) => !((bought.get(food) ?? 0) >= g));
    expect(short).toEqual([]);
    expect([...bought.keys()].filter((food) => !cooked.has(food))).toEqual([]);
  });

  it("adds up what the reader sees: the number in each line is its data-g", () => {
    const wrong: string[] = [];
    let checked = 0;
    // A recipe line opens with its amount or holds it in brackets; a list line
    // has it after the comma ("2 plechovky po 400 g" is a pack, not a weight).
    for (const [lines, amount] of [
      [all("article .ing li[data-food]"), /([\d,]+) (kg|g|ml|l)(?!\p{L})/u],
      [shopping, /, ([\d,]+) (kg|g|ml|l)(?!\p{L})/u],
    ] as const) {
      for (const li of lines) {
        const m = amount.exec(clean(li));
        if (!m) continue;
        checked += 1;
        if (grams(m[1], m[2]) !== Number(li.dataset.g)) wrong.push(clean(li));
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });

  it("leaves out only the staples the page names", () => {
    const named = clean(doc.getElementById("doma"));
    const STAPLES = [/sůl|soli/, /pepř/, /řepkov\p{L}+ olej/u, /cukr/, /kmín/, /majoránk/, /paprik/, /skořic/];
    for (const staple of STAPLES) expect(named).toMatch(staple);
    const parts = all("article .ing li[data-home]").flatMap((li) => clean(li).split(", "));
    expect(parts.length).toBeGreaterThan(20);
    expect(parts.filter((p) => !STAPLES.some((s) => s.test(p)))).toEqual([]);
    // Every line is one or the other, so nothing can hide between the two.
    expect(all("article .ing li:not([data-food]):not([data-home])")).toEqual([]);
  });
});

describe("gluten", () => {
  it("names no gluten grain in any dish, ingredient, step or list line", () => {
    const lines = [...all("article h3, article li, article p"), ...shopping].map(clean);
    expect(lines.length).toBeGreaterThan(250);
    expect(lines.filter((line) => GLUTEN.test(line))).toEqual([]);
  });

  it("the word list does catch what it is for", () => {
    for (const bad of ["100 g pšeničné mouky", "kroupy", "strouhanka", "ovesné vločky", "2 lžíce sójové omáčky", "polohrubá mouka", "žitný chléb", "ječný slad"]) {
      expect(bad).toMatch(GLUTEN);
    }
  });

  it("asks for the label on every food that has a version with gluten", () => {
    const risky = all("article .ing li[data-food]").filter((li) => NEEDS_LABEL.test(clean(li)));
    const foods = new Set(risky.map((li) => li.dataset.food!));
    const labelled = shopping.filter((li) => li.dataset.label === "bez lepku");
    expect([...foods].sort()).toEqual(labelled.map((li) => li.dataset.food!).sort());
    for (const li of labelled) expect(clean(li.closest("div")!.querySelector("h3"))).toContain("„bez lepku“");
    const advice = clean(doc.getElementById("lepek")).split("kupujte jen s nápisem")[0];
    for (const li of labelled) {
      const stem = NEEDS_LABEL.exec(clean(li))![0].slice(0, 4).toLowerCase();
      expect(advice.toLowerCase(), clean(li)).toContain(stem);
    }
  });

  it("says it is an aid, no guarantee, and that nobody has cooked it", () => {
    expect(clean(doc.getElementById("lepek"))).toContain("Je to ale pomůcka, ne záruka.");
    const origin = clean(doc.getElementById("puvod"));
    // The recipes are not as the app wrote them, and the page has to say so.
    expect(origin).toContain("opravili v nich množství, časy, pořadí kroků a české názvy");
    expect(origin).toContain("Uvařené je zatím nemáme a nutriční terapeut je neviděl.");
    expect(origin).toContain("Nejde o výživové ani lékařské doporučení.");
  });
});

describe("the text and the invitation", () => {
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
    expect(note).toContain("Kartu zadáte až po registraci, při spuštění zkušební doby");
    // What cta.ts rewrites when registration closes.
    for (const id of ["access", "access-heading", "access-intro", "access-form"]) expect(doc.getElementById(id), id).not.toBeNull();
  });

  it("prints the week, the list and the recipes, and nothing to click", () => {
    const print = /@media print \{[\s\S]*?\n {6}\}/.exec(html.replace(/\r\n/g, "\n"))![0];
    const hidden = /([^{}]+)\{\s*display: none;/.exec(print)![1];
    for (const part of [".site-head", ".jump", "#start", "#access", "footer", "#auth-modal"]) expect(hidden).toContain(part);
    expect(hidden).not.toMatch(/recipe|shop|week/);
    expect(print).toMatch(/\.recipe,[^{}]*\{\s*break-inside: avoid;/);
  });
});

// Built output: what nginx serves. ci.yml builds before it tests.
describe("the built page", () => {
  const dist = resolve(process.cwd(), "dist", FILE);
  it("is built (run `npm run build` first) and loads hashed assets only", () => {
    expect(existsSync(dist)).toBe(true);
    const built = readFileSync(dist, "utf-8");
    expect(built).not.toContain("/src/");
    expect(built).toMatch(/<script type="module" crossorigin src="\/assets\/[^"]+\.js"><\/script>/);
    expect(built).not.toMatch(/name="robots"/);
  });
});
