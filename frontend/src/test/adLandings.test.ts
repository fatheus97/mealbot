/// <reference types="node" />
// The Czech ad landings: /cs/lednice (ads 1 and 2 of the first paid test) and
// /cs/spotrebovat (ads 3 and 4). Each is the page one ad promise lands on, so
// what matters is that it stays off search, wears the same brand as /cs,
// keeps the same registration-aware CTA, and hands the ad's utm_content to
// the access request (or signup) like the main landing does.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORBIDDEN_CS } from "./forbiddenCs";

// h1 and lede: the headline and primary text of the page's ads, word for
// word (cs-test-1 v2, mealbot-ads/cs-test-1/BUILD-SHEET.md). One exception:
// planning leftovers is an option, so the page does not say, as the ad did,
// that every plan counts on them.
const PAGES = [
  {
    file: "cs/lednice.html",
    path: "/cs/lednice",
    h1: "Co bude k večeři? Mrkněte do lednice",
    lede: "Stačí vyfotit lednici. Mealbot naplánuje jídla na celý týden z toho, co doma máte.",
  },
  {
    file: "cs/spotrebovat.html",
    path: "/cs/spotrebovat",
    h1: "Nejdřív to, co je potřeba sníst",
    lede: "Mealbot sestaví týdenní plán z toho, co už máte v lednici, a umí naplánovat i zbytky. Méně vyhozeného jídla.",
  },
] as const;

const read = (file: string): string => readFileSync(resolve(process.cwd(), file), "utf-8");
const head = (html: string): string => html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";
const body = (html: string): string => html.match(/<body>([\s\S]*?)<\/body>/)?.[1] ?? "";
const firstStyle = (html: string): string => html.match(/<style>[\s\S]*?<\/style>/)?.[0].replace(/\r\n/g, "\n") ?? "";

/** What a visitor reads: the body without comments and tags, plus every alt
 *  text (a screen reader reads those too). */
function visibleText(html: string): string {
  const b = body(html).replace(/<!--[\s\S]*?-->/g, "");
  const alts = [...b.matchAll(/\balt="([^"]*)"/g)].map((m) => m[1]);
  return [b.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " "), ...alts].join(" ").replace(/\s+/g, " ");
}

describe.each(PAGES)("ad landing $path (source)", ({ file, path, h1, lede }) => {
  const html = read(file);

  it("opens with its ad's headline and text, word for word", () => {
    expect(html.match(/<h1>([^<]*)<\/h1>/g)).toEqual([`<h1>${h1}</h1>`]);
    const shown = /<p class="lede muted">([^<]*)<\/p>/.exec(body(html))?.[1].replace(/\s+/g, " ").trim();
    expect(shown).toBe(lede);
  });

  it("stays out of search: noindex, a canonical to itself, no hreflang", () => {
    expect(head(html)).toContain('<meta name="robots" content="noindex" />');
    expect(head(html)).toContain(`<link rel="canonical" href="https://trymealbot.com${path}" />`);
    expect(html).not.toMatch(/hreflang=/);
    expect(read("public/sitemap.xml")).not.toContain(path);
  });

  it("shows its own title and the Czech card when somebody sends the link on", () => {
    const of = (name: string) => html.match(new RegExp(`(?:property|name)="${name}"\\s+content="([^"]+)"`))?.[1];
    expect(of("og:url")).toBe(`https://trymealbot.com${path}`);
    expect(`${of("og:title")} | Mealbot`).toBe(html.match(/<title>(.*)<\/title>/)?.[1]);
    expect(of("og:description")).toBe(of("description"));
    expect(of("og:image")).toBe("https://trymealbot.com/og-cs.png");
  });

  it("is a Czech page", () => {
    expect(html).toMatch(/<html lang="cs">/);
  });

  it("carries the brand stylesheet of /cs byte for byte", () => {
    const own = firstStyle(html);
    expect(own.length).toBeGreaterThan(5000);
    expect(own).toBe(firstStyle(read("cs/index.html")));
  });

  it("has the primary CTA at the top and once more at the end, both open-state links to /app", () => {
    for (const id of ["cta-primary", "cta-primary-end"]) {
      expect(html).toMatch(new RegExp(`<a id="${id}" class="btn btn-primary btn-big" href="/app">Vyzkoušet 10 dní zdarma</a>`));
    }
    expect(html).toMatch(/<h2 id="access-heading">Máte otázku, než začnete\?<\/h2>/);
    // One primary, and one quieter way in for whoever will not sign up yet:
    // the demo, reserved but invisible until /api/config says it runs.
    expect(html.match(/class="btn btn-primary btn-big"/g)).toHaveLength(2);
    expect(html).toMatch(/<a id="cta-demo" class="btn btn-tertiary cta-reserved"[^>]*>Projít si ukázku bez registrace<\/a>/);
    expect(html).not.toMatch(/id="cta-login"/);
  });

  it("is served by nginx from its own file, not the app's catch-all", () => {
    const conf = read("nginx.conf");
    expect(conf).toMatch(new RegExp(`location = ${path} \\{\\s*try_files ${path}\\.html =404;\\s*\\}`));
  });

  it("animates real app frames: small WebP files, described, with a still frame for reduced motion", () => {
    const imgs = [...html.matchAll(/<img ([^>]*)\/>/g)].map((m) => m[1]);
    expect(imgs.length).toBeGreaterThanOrEqual(3);
    expect(imgs.length).toBeLessThanOrEqual(5);
    let bytes = 0;
    for (const attrs of imgs) {
      const src = /src="\/(src\/landing\/shots\/[a-z-]+\.webp)"/.exec(attrs)?.[1];
      expect(src, attrs).toBeDefined();
      const data = readFileSync(resolve(process.cwd(), src!));
      expect(data.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(data.subarray(8, 12).toString("latin1")).toBe("WEBP");
      bytes += data.length;
      expect(attrs).toMatch(/width="\d+" height="\d+"/);
      expect(/alt="([^"]+)"/.exec(attrs)?.[1].length ?? 0).toBeGreaterThan(20);
    }
    expect(bytes).toBeLessThan(400 * 1024);
    expect(imgs.filter((a) => a.includes('class="still"'))).toHaveLength(1);
    const css = html.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.frames img \{\s*animation: none;\s*\}\s*\.frames img\.still \{\s*opacity: 1;\s*\}/,
    );
  });

  it("writes Czech typography and makes no claim the app does not back", () => {
    const text = visibleText(html);
    expect(text.length).toBeGreaterThan(800);
    expect(text).not.toMatch(/[—–…]/);
    // Czech quotes only: every „ closes with “, and no English pair appears.
    expect(text.match(/„/g)?.length ?? 0).toBe(text.match(/“/g)?.length ?? 0);
    expect(text).not.toMatch(/”/);
    expect(text).not.toMatch(/"[^"]{2,}"/);
    // "Free" is said on the button only, in the ad's words, with the price after
    // the trial right below it. The trial takes a card, so the page says that too.
    expect(text.split("Vyzkoušet 10 dní zdarma").join("")).not.toMatch(/zdarma/i);
    expect(text.replace(/&nbsp;/g, " ")).toContain("Potom 4,99 € měsíčně. Zrušit můžete kdykoli.");
    expect(text).toContain("Kartu zadáte na začátku");
    expect(text).not.toMatch(/bez (platební )?karty/i);
    for (const pattern of FORBIDDEN_CS) expect(text).not.toMatch(pattern);
    // Non-standard spoken forms (csRegister.test.ts bans these on /cs).
    // „mrkněte“ is standard, expressive Czech: the owner cleared it for
    // marketing on 2026-12-17, and the /cs/lednice ad headline uses it.
    expect(text).not.toMatch(/(^|[^\p{L}])koukn/iu);
  });

  it("states the price and the trial the app actually charges", () => {
    // frontend/src/i18n/cs.ts billing.paywall: 4,99 € a month, 35,88 € a year
    // (2,99 € a month); backend config trial_period_days = 10.
    const text = visibleText(html).replace(/&nbsp;/g, " ");
    expect(text).toContain("4,99 € měsíčně, nebo 35,88 € za rok (2,99 € měsíčně)");
    expect(text).toContain("Prvních 10 dní je zkušební verze.");
    // backend services/household.py MAX_MEMBERS = 6; one subscription covers them all.
    expect(text).toContain("Cena je jedna pro celou domácnost, až 6 účtů");
  });
});

// Built output: what nginx serves. ci.yml builds before it tests.
describe("ad landings (built dist/)", () => {
  const built = PAGES.map((p) => resolve(process.cwd(), "dist", p.file));
  it("are built (run `npm run build` first)", () => {
    for (const f of built) expect(existsSync(f), f).toBe(true);
  });

  describe.skipIf(!built.every((f) => existsSync(f)))("output", () => {
    it.each(PAGES)("$path loads hashed assets, never a source path", ({ file }) => {
      const html = read(`dist/${file}`);
      expect(html).not.toContain("/src/");
      expect(html).toMatch(/<script type="module" crossorigin src="\/assets\/[^"]+\.js"><\/script>/);
      expect([...html.matchAll(/<img [^>]*src="\/assets\/[^"]+\.webp"/g)].length).toBeGreaterThanOrEqual(3);
    });
  });
});

// The page's own bundle, run against the page's own markup in jsdom: the ad's
// utm_content must survive to the access request, and the CTA must switch
// exactly as the main landing's does.
describe.each(PAGES)("ad landing $path (behaviour)", ({ file, path }) => {
  const markup = body(read(file));
  let posted: unknown[] = [];
  let steps: unknown[] = [];

  /** `config` is the /api/config body, or how that call fails. */
  function stubFetch(config: object | "network-error" | 503): void {
    posted = [];
    steps = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/config") {
          if (config === "network-error") throw new TypeError("Failed to fetch");
          if (config === 503) return new Response("down", { status: 503 });
          return new Response(JSON.stringify(config), { status: 200 });
        }
        if (url === "/api/access-requests") {
          posted.push(JSON.parse(String(init?.body)));
          return new Response("{}", { status: 200 });
        }
        if (url === "/api/auth/demo") {
          return new Response(JSON.stringify({ id: 1, email: "demo@example.com", is_demo: true, is_admin: false }), { status: 200 });
        }
        if (url === "/api/page-steps") steps.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 404 });
      }),
    );
  }

  async function load(config: Parameters<typeof stubFetch>[0], extra = ""): Promise<HTMLAnchorElement[]> {
    stubFetch(config);
    document.documentElement.lang = "cs";
    document.body.innerHTML = markup;
    window.history.replaceState({}, "", `${path}?utm_source=facebook&utm_campaign=cs-test-1&utm_content=42${extra}`);
    vi.resetModules();
    await import("../landing/main");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/config"));
    await new Promise((r) => setTimeout(r, 0));
    return ["cta-primary", "cta-primary-end"].map((id) => document.getElementById(id) as HTMLAnchorElement);
  }

  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    document.body.style.overflow = "";
    window.history.replaceState({}, "", "/");
  });

  it("closed registration: both CTAs become anchors to the form, and the request carries the ad's utm_content", async () => {
    const ctas = await load({ registration_enabled: false, demo_mode: true });
    const modal = document.getElementById("auth-modal")!;
    for (const cta of ctas) {
      expect(cta.getAttribute("href")).toBe("#access");
      expect(cta.textContent).toBe("Požádat o přístup");
      // The anchor jump must happen: no register dialog that would 403.
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      cta.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
      expect(modal.hidden).toBe(true);
    }
    expect(document.getElementById("access-heading")!.textContent).toBe("Soukromá alfa verze");
    expect(document.getElementById("access-intro")!.textContent).toContain("ozveme se vám s pozvánkou");
    (document.getElementById("access-email") as HTMLInputElement).value = "reader@example.com";
    document.getElementById("access-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      email: "reader@example.com",
      utm_source: "facebook",
      utm_campaign: "cs-test-1",
      utm_content: "42",
    });
  });

  it("open registration: both CTAs say Vyzkoušet 10 dní zdarma and open the register dialog", async () => {
    const ctas = await load({ registration_enabled: true, demo_mode: false });
    const modal = document.getElementById("auth-modal")!;
    for (const cta of ctas) {
      expect(cta.textContent).toBe("Vyzkoušet 10 dní zdarma");
      expect(cta.getAttribute("href")).toBe(
        "/app?utm_source=facebook&utm_campaign=cs-test-1&utm_content=42",
      );
      modal.hidden = true;
      cta.click();
      expect(modal.hidden).toBe(false);
      expect((document.getElementById("auth-register-form") as HTMLFormElement).hidden).toBe(false);
    }
    const { getStoredAttribution } = await import("../utils/attribution");
    expect(getStoredAttribution().utm_content).toBe("42");
  });

  it("offers the demo when it runs: one tap starts it and counts it for the ad", async () => {
    await load({ registration_enabled: true, demo_mode: true });
    const demo = document.getElementById("cta-demo") as HTMLAnchorElement;
    expect(demo.classList.contains("cta-reserved")).toBe(false);
    demo.click();
    await vi.waitFor(() =>
      expect(steps).toContainEqual({ step: "demo", utm_source: "facebook", utm_campaign: "cs-test-1", utm_content: "42" }),
    );
    expect(document.getElementById("auth-modal")!.hidden).toBe(true);
  });

  it.each([{ registration_enabled: true, demo_mode: false }, "network-error"] as const)(
    "keeps the demo out of sight when it does not run (%j)",
    async (config) => {
      await load(config);
      expect(document.getElementById("cta-demo")!.classList.contains("cta-reserved")).toBe(true);
    },
  );

  it("opens the register dialog by itself for a visitor sent by the demo", async () => {
    await load({ registration_enabled: true }, "&register=1");
    expect(document.getElementById("auth-modal")!.hidden).toBe(false);
    expect((document.getElementById("auth-register-form") as HTMLFormElement).hidden).toBe(false);
    // The same visit going on: the ad's landing is not counted twice.
    expect(steps).toEqual([expect.objectContaining({ step: "register_open", utm_content: "42" })]);
  });

  it.each(["network-error", 503] as const)(
    "a failed /api/config (%s) keeps the open page: the button opens the register dialog",
    async (failure) => {
      // The register endpoint enforces the flag on its own, so an unknown
      // state shows the open page rather than turning signups away.
      const ctas = await load(failure);
      const modal = document.getElementById("auth-modal")!;
      for (const cta of ctas) {
        expect(cta.textContent).toBe("Vyzkoušet 10 dní zdarma");
        expect(cta.getAttribute("href")).toBe(
          "/app?utm_source=facebook&utm_campaign=cs-test-1&utm_content=42",
        );
        modal.hidden = true;
        cta.click();
        expect(modal.hidden).toBe(false);
        expect((document.getElementById("auth-register-form") as HTMLFormElement).hidden).toBe(false);
      }
      expect(document.getElementById("access-heading")!.textContent).toBe("Máte otázku, než začnete?");
    },
  );
});
