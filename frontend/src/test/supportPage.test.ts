/// <reference types="node" />
// /support and /cs/support, the Support URL of the app stores. App Review opens
// it: it has to say how to reach us, and it may not sell anything (docs/app-store-page.md).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cs } from "../i18n/cs";
import { en } from "../i18n/en";
import { FORBIDDEN_CS } from "./forbiddenCs";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf-8");
const PAGES = [
  { file: "support.html", path: "/support", lang: "en", words: en },
  { file: "cs/support.html", path: "/cs/support", lang: "cs", words: cs },
] as const;

/** Names of screens and buttons the page sends people to. */
const LABELS = [
  "settings.section.feedback",
  "settings.section.subscription",
  "settings.yourData",
  "settings.deleteAccount",
  "settings.exportData",
  "billing.app.restore",
  "verify.resend",
  "auth.forgotPassword",
] as const;

const plain = (text: string) => text.replace(/&nbsp;|\s+/g, " ");

describe.each(PAGES)("$path", ({ file, path, lang, words }) => {
  const html = read(file);
  const text = plain(html.split("<body>")[1].replace(/<[^>]+>/g, " "));

  it("says how to reach us", () => {
    expect(html).toContain('<a href="mailto:info@trymealbot.com">info@trymealbot.com</a>');
  });

  it("sells nothing: no price, no link to the landing page or the app", () => {
    expect(text).not.toMatch(/€|EUR|Kč|CZK|\d+[.,]\d\d/);
    expect(html).not.toMatch(/href="(?:https:\/\/trymealbot\.com)?\/(?:cs|app)?\/?"/);
  });

  it("calls the screens and buttons what the app calls them", () => {
    // The app puts an emoji in front of some; Czech declines a name inside a sentence.
    const missing = LABELS.map((key) => plain(words[key]).replace(/^[^\p{L}]+/u, "")).filter(
      (label) => !text.includes(label) && !(lang === "cs" && label === "Zpětná vazba" && text.includes("Zpětnou vazbou")),
    );
    expect(missing).toEqual([]);
  });

  it("is in its language, and stays out of search", () => {
    expect(html).toContain(`<html lang="${lang}">`);
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).toContain(`<link rel="canonical" href="https://trymealbot.com${path}" />`);
    expect(read("public/sitemap.xml")).not.toContain(path);
  });
});

it("answers the same questions in both languages", () => {
  const [a, b] = PAGES.map(({ file }) => read(file).match(/<h[1-3]>|href="(?:mailto:|https:)[^"]*"/g)?.map((m) => m.replace("/cs/", "/")));
  expect(a).toEqual(b);
});

it("promises nobody that food is safe", () => {
  for (const pattern of FORBIDDEN_CS) expect(read("cs/support.html")).not.toMatch(pattern);
});
