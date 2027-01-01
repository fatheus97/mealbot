/// <reference types="node" />
// The landing bundle run against each page's own markup: which clicks count,
// what is sent, and that a failing counter leaves the page alone.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SEARCH =
  "?utm_source=meta&utm_medium=paid&utm_campaign=x&utm_content=c-0012&fbclid=IwAR0abc&email=jan%40novak.cz";
const TAGS = { utm_source: "meta", utm_campaign: "x", utm_content: "c-0012" };

const PAGES = [
  { file: "index.html", path: "/", lang: "en", login: true },
  { file: "cs/index.html", path: "/cs", lang: "cs", login: true },
  { file: "cs/lednice.html", path: "/cs/lednice", lang: "cs", login: false },
  { file: "cs/spotrebovat.html", path: "/cs/spotrebovat", lang: "cs", login: false },
  { file: "cs/bezlepkovy-jidelnicek.html", path: "/cs/bezlepkovy-jidelnicek", lang: "cs", login: false },
  { file: "cs/jak-dlouho-vydrzi-po-otevreni.html", path: "/cs/jak-dlouho-vydrzi-po-otevreni", lang: "cs", login: false },
  { file: "cs/jak-dlouho-vydrzi-v-lednici.html", path: "/cs/jak-dlouho-vydrzi-v-lednici", lang: "cs", login: false },
  { file: "cs/kolik-ryze-testovin-a-masa-na-osobu.html", path: "/cs/kolik-ryze-testovin-a-masa-na-osobu", lang: "cs", login: false },
  { file: "cs/kolik-vazi-cibule-mrkev-a-vejce.html", path: "/cs/kolik-vazi-cibule-mrkev-a-vejce", lang: "cs", login: false },
] as const;

let sent: { body: Record<string, unknown>; init: RequestInit }[] = [];
const steps = () => sent.map((s) => s.body.step);

function stubFetch({ counter = "ok" as "ok" | "fails" | "throws" } = {}): void {
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      if (url === "/api/page-steps") {
        sent.push({ body: JSON.parse(String(init.body)), init });
        if (counter === "throws") throw new TypeError("blocked by an extension");
        if (counter === "fails") return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ registration_enabled: true }), { status: 200 }),
      );
    }),
  );
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const $ = (id: string) => document.getElementById(id) as HTMLElement;

async function load(page: (typeof PAGES)[number], search: string = SEARCH): Promise<void> {
  const html = readFileSync(resolve(process.cwd(), page.file), "utf-8");
  document.documentElement.lang = page.lang;
  document.body.innerHTML = html.match(/<body>([\s\S]*?)<\/body>/)?.[1] ?? "";
  window.history.replaceState({}, "", `${page.path}${search}`);
  vi.resetModules(); // a fresh page load: the module's memory starts empty
  await import("./main");
  await settle();
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.body.style.overflow = "";
  window.history.replaceState({}, "", "/");
});

describe.each(PAGES)("step counter on $path", (page) => {
  it("counts the opening with the link's tags, and nothing else from the address", async () => {
    stubFetch();
    await load(page);
    expect(sent.map((s) => s.body)).toEqual([{ step: "landing", ...TAGS }]);
    const { init } = sent[0];
    expect(init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit" });
    expect(init.headers).toEqual({ "Content-Type": "application/json", "Accept-Language": page.lang });
    expect(window.localStorage).toHaveLength(0);
    expect(document.cookie).toBe("");
  });

  it("counts the sign-up dialog once per page load, from the button or from the log-in dialog", async () => {
    stubFetch();
    await load(page);
    $("cta-primary").click();
    expect($("auth-register-form").hidden).toBe(false);
    $("auth-close").click();
    $("cta-primary").click();
    $("auth-switch").click(); // to log in, and back
    $("auth-switch").click();
    expect(steps()).toEqual(["landing", "register_open"]);

    stubFetch();
    await load(page); // a reload counts again
    $("cta-primary").click();
    expect(steps()).toEqual(["landing", "register_open"]);
  });

  it.each(["fails", "throws"] as const)("works as before when the counter %s", async (counter) => {
    stubFetch({ counter });
    await load(page);
    $("cta-primary").click();
    await settle();
    expect(steps()).toEqual(["landing", "register_open"]);
    expect($("auth-modal").hidden).toBe(false);
  });
});

describe.each(PAGES.filter((p) => p.login))("log in on $path", (page) => {
  it("does not count the log-in dialog, only a switch from it to registration", async () => {
    stubFetch();
    await load(page);
    $("cta-login").click();
    expect($("auth-modal").hidden).toBe(false);
    expect(steps()).toEqual(["landing"]);
    $("auth-switch").click();
    expect(steps()).toEqual(["landing", "register_open"]);
  });
});

it("a visitor the page sends on to the app did not open the landing", async () => {
  stubFetch();
  window.localStorage.setItem("mealbot_user_id", "7");
  await load(PAGES[0]);
  expect(steps()).toEqual([]);
});

it("sends no tags for a plain visit", async () => {
  stubFetch();
  await load(PAGES[0], "");
  expect(sent.map((s) => s.body)).toEqual([{ step: "landing" }]);
});

// People find the search page without a tagged link, so it would drown in the
// "no tags" row of the admin's table. A tag in the link still wins (above).
it.each([
  [PAGES[4], "bezlepkovy-jidelnicek"],
  [PAGES[5], "jak-dlouho-vydrzi-po-otevreni"],
  [PAGES[6], "jak-dlouho-vydrzi-v-lednici"],
  [PAGES[7], "kolik-ryze-testovin-a-masa-na-osobu"],
  [PAGES[8], "kolik-vazi-cibule-mrkev-a-vejce"],
] as const)("counts a plain visit to a search page under the page's own name (%#)", async (page, utm_content) => {
  stubFetch();
  await load(page, "");
  $("cta-primary").click();
  expect(sent.map((s) => s.body)).toEqual([
    { step: "landing", utm_content },
    { step: "register_open", utm_content },
  ]);
  // backend page_steps._TAG: anything else would be filed as "other".
  expect(utm_content).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/);
  expect(window.localStorage).toHaveLength(0);
});
