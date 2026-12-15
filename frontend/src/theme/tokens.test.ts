import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import tokens from "../../public/brand/tokens.json";
import { COLOR_KEYS, SCRIM, T, cssVarName, cssVars, installTheme } from "./tokens";
import { stripComments } from "../test/contrast";
import { setColorScheme } from "../test/media";

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf-8");

afterEach(() => {
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.theme;
});

describe("theme tokens", () => {
  it("gives every colour token a CSS reference, and only those", () => {
    expect(Object.keys(T).sort()).toEqual([...COLOR_KEYS].sort());
    expect(T.fgMuted).toBe("var(--fg-muted)");
    expect(cssVarName("primarySoft")).toBe("--primary-soft");
  });

  it("defines every referenced variable in both schemes, from tokens.json", () => {
    for (const scheme of ["light", "dark"] as const) {
      const vars = cssVars(scheme);
      for (const key of COLOR_KEYS) {
        expect(vars[cssVarName(key)]).toBe(tokens.color[scheme][key].value);
      }
      expect(vars["--radius"]).toBe(`${tokens.radius.value}px`);
      expect(vars["--scrim"]).toBe(tokens.scrim[scheme]);
      expect(vars["--font"]).toContain(tokens.font.family);
    }
  });

  it("dims behind a dialog with see-through ink, not a colour token", () => {
    expect(SCRIM).toBe("var(--scrim)");
    expect(COLOR_KEYS).not.toContain("scrim");
    for (const scheme of ["light", "dark"] as const) {
      const m = /^rgba\(\d+, \d+, \d+, (0\.\d+)\)$/.exec(tokens.scrim[scheme]);
      expect(m, tokens.scrim[scheme]).not.toBeNull();
      // Dark enough to set the dialog apart, light enough to show the
      // screen it came from.
      expect(Number(m?.[1])).toBeGreaterThanOrEqual(0.4);
      expect(Number(m?.[1])).toBeLessThanOrEqual(0.7);
    }
  });

  it("leaves the app stylesheet no colour of its own, only variables it sets", () => {
    const css = stripComments(read("src/index.css"));
    expect(css.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi)).toBeNull();
    const used = [...css.matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]);
    expect(used).toEqual(expect.arrayContaining(["--bg", "--fg", "--font"]));
    const defined = Object.keys(cssVars("light"));
    expect(used.filter((name) => !defined.includes(name))).toEqual([]);
  });

  it("gives the browser chrome the ground colour of each scheme", () => {
    const html = read("app.html");
    for (const scheme of ["light", "dark"] as const) {
      const meta = new RegExp(
        `<meta name="theme-color" content="([^"]+)" media="\\(prefers-color-scheme: ${scheme}\\)"`,
      ).exec(html);
      expect(meta?.[1].toLowerCase()).toBe(tokens.color[scheme].bg.value.toLowerCase());
    }
    // One value only, so the manifest takes the light ground (the app's default).
    const manifest = JSON.parse(read("public/site.webmanifest")) as Record<string, string>;
    expect(manifest.theme_color.toLowerCase()).toBe(tokens.color.light.bg.value.toLowerCase());
    expect(manifest.background_color.toLowerCase()).toBe(tokens.color.light.bg.value.toLowerCase());
  });

  it("follows the OS scheme on install", () => {
    setColorScheme("dark");
    const unhook = installTheme();
    const root = document.documentElement;
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.getPropertyValue("--bg")).toBe(tokens.color.dark.bg.value);
    unhook();

    setColorScheme("light");
    installTheme()();
    expect(root.dataset.theme).toBe("light");
    expect(root.style.getPropertyValue("--fg")).toBe(tokens.color.light.fg.value);
  });
});
