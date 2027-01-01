/// <reference types="node" />
// The marketing landing wears the brand: its colours are the tokens in
// public/brand/tokens.json, written out literally (the page has to paint
// before any script runs), and nothing else. These pin the copy to the source
// and keep every text colour readable on the ground it lands on.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import tokens from "../../public/brand/tokens.json";
import { cssVars, type Scheme } from "../theme/tokens";
import { contrastRatio } from "./contrast";
import { landingCss, landingHtml, mediaBlock } from "./landingCss";

const DARK = "@media (prefers-color-scheme: dark)";
/** Every static page in the brand's colours: both landings, the two Czech ad
 *  landings, the Czech search page and the support pages. */
const PAGES = [
  "index.html",
  "cs/index.html",
  "cs/lednice.html",
  "cs/spotrebovat.html",
  "cs/bezlepkovy-jidelnicek.html",
  "cs/jak-dlouho-vydrzi-po-otevreni.html",
  "cs/jak-dlouho-vydrzi-v-lednici.html",
  "cs/kolik-ryze-testovin-a-masa-na-osobu.html",
  "cs/kolik-vazi-cibule-mrkev-a-vejce.html",
  "support.html",
  "cs/support.html",
];
const SCHEMES: Scheme[] = ["light", "dark"];

/** `--name: value;` declarations of the first top-level `:root { }` in `css`. */
function rootVars(css: string): Record<string, string> {
  const m = /(^|\})\s*:root\s*\{([^}]*)\}/.exec(css);
  if (!m) throw new Error("no :root block");
  return Object.fromEntries(
    [...m[2].matchAll(/(--[a-z-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1], d[2].trim()]),
  );
}

const norm = (vars: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v.toLowerCase().replace(/\s+/g, " ")]));

const css = landingCss();
const darkBlock = mediaBlock(css, DARK);
const lightVars = rootVars(css);
const darkVars = rootVars(darkBlock);
const value = (scheme: Scheme, name: string): string => (scheme === "light" ? lightVars : { ...lightVars, ...darkVars })[name];

/** Rules as [selector, body], comments already stripped by landingCss. */
function rules(sheet: string): [string, string][] {
  return [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
}
const colourOf = (body: string, prop: RegExp): string | null => prop.exec(body)?.[1] ?? null;
const BG = /(?:^|[;\s])background(?:-color)?\s*:\s*var\((--[a-z-]+)\)/;
const FG = /(?:^|[;\s])color\s*:\s*var\((--[a-z-]+)\)/;

describe("landing page colours", () => {
  it("copies the light tokens into :root, exactly", () => {
    expect(norm(lightVars)).toEqual(norm(cssVars("light")));
  });

  it("copies the dark tokens into the dark query, exactly", () => {
    // The font and the corner radius do not change with the scheme.
    const colours = Object.entries(cssVars("dark")).filter(([name]) => name !== "--font" && name !== "--radius");
    expect(norm(darkVars)).toEqual(norm(Object.fromEntries(colours)));
  });

  it("writes no colour anywhere else in the sheet", () => {
    for (const file of PAGES) {
      const sheet = landingCss(file);
      const rest = sheet.replace(/(^|\})\s*:root\s*\{[^}]*\}/, "$1").replace(mediaBlock(sheet, DARK), "");
      expect(rest.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi), file).toBeNull();
      const body = landingHtml(file).split("<body")[1];
      expect(body.match(/(?:fill|stroke|color)="#[0-9a-f]{3,8}"/gi)).toBeNull();
    }
  });

  it("uses only custom properties it defines", () => {
    const defined = Object.keys(cssVars("light"));
    for (const file of PAGES) {
      const used = [...landingHtml(file).matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]);
      expect(used.filter((name) => !defined.includes(name))).toEqual([]);
    }
  });

  it("keeps every text colour AA on the ground it is painted on", () => {
    const failures: string[] = [];
    for (const scheme of SCHEMES) {
      // Each page's own sheet: the ad landings add rules of their own.
      for (const [selector, body] of PAGES.flatMap((file) => {
        const sheet = landingCss(file);
        return rules(sheet.replace(mediaBlock(sheet, DARK), ""));
      })) {
        const fg = colourOf(body, FG);
        if (!fg) continue;
        // A rule that paints its own ground is read against it; one that does
        // not can land on the page or on a card, so it must pass on both.
        const bg = colourOf(body, BG);
        for (const ground of bg ? [bg] : ["--bg", "--surface"]) {
          if (value(scheme, ground) === undefined || ground === fg) continue;
          const ratio = contrastRatio(value(scheme, fg), value(scheme, ground));
          if (ratio < 4.5) failures.push(`${scheme} ${selector}: ${fg} on ${ground} = ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("gives the browser chrome the ground colour of each scheme, on every page", () => {
    for (const file of PAGES) {
      const html = readFileSync(resolve(process.cwd(), file), "utf-8");
      for (const scheme of SCHEMES) {
        const meta = new RegExp(
          `<meta name="theme-color" content="([^"]+)" media="\\(prefers-color-scheme: ${scheme}\\)"`,
        ).exec(html);
        expect(meta?.[1].toLowerCase()).toBe(tokens.color[scheme].bg.value.toLowerCase());
      }
    }
  });

  it("heads the page with the wordmark, not the icon", () => {
    for (const file of PAGES) {
      const html = landingHtml(file);
      expect(html).toMatch(/<p class="wordmark">Mealbot<\/p>/);
      expect(html).not.toMatch(/viewBox="0 0 96 96"/);
    }
  });
});
