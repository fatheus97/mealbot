import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import tokens from "../../public/brand/tokens.json";
import { contrastRatio } from "../test/contrast";
import {
  COLOR_KEYS,
  TYPE_KEYS,
  adFormatsText,
  applyTheme,
  cssVarName,
  cssVars,
  fillTokenText,
  renderSwatches,
  renderTypeScale,
  tokenAt,
} from "./render";

const THEMES = ["light", "dark"] as const;

describe("brand tokens", () => {
  it("defines the same colour keys in both themes, as #rrggbb", () => {
    expect(Object.keys(tokens.color.dark)).toEqual(Object.keys(tokens.color.light));
    for (const theme of THEMES) {
      for (const key of COLOR_KEYS) expect(tokens.color[theme][key].value).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  // Every pair the manual and the ads put text (or a control outline) on.
  // Text needs 4.5:1, an outline that marks a control needs 3:1 (WCAG 1.4.11).
  const TEXT_PAIRS: ReadonlyArray<[string, string]> = [
    ["fg", "bg"], ["fg", "surface"], ["fgMuted", "bg"], ["fgMuted", "surface"],
    ["primaryText", "bg"], ["primaryText", "surface"], ["onPrimary", "primary"],
    ["fg", "primarySoft"], ["fg", "accentSoft"], ["accentText", "accentSoft"], ["accentText", "bg"],
    ["bg", "fg"], // a selected choice: ink fill with ground-coloured text
  ];
  const OUTLINE_PAIRS: ReadonlyArray<[string, string]> = [["lineStrong", "bg"], ["lineStrong", "surface"], ["primary", "surface"]];

  for (const theme of THEMES) {
    const c = (key: string) => tokens.color[theme][key as keyof typeof tokens.color.light].value;
    it.each(TEXT_PAIRS)(`${theme}: text %s on %s passes AA`, (fg, bg) => {
      expect(contrastRatio(c(fg), c(bg))).toBeGreaterThanOrEqual(4.5);
    });
    it.each(OUTLINE_PAIRS)(`${theme}: outline %s on %s passes 3:1`, (fg, bg) => {
      expect(contrastRatio(c(fg), c(bg))).toBeGreaterThanOrEqual(3);
    });
  }

  it("negative control: a grey the manual must never use for text fails the same check", () => {
    // `line` is decoration only; if someone set it as text it must not pass.
    expect(contrastRatio(tokens.color.light.line.value, tokens.color.light.bg.value)).toBeLessThan(4.5);
  });
});

describe("brand page rendering", () => {
  it("maps camelCase keys to CSS custom properties", () => {
    expect(cssVarName("fgMuted")).toBe("--fg-muted");
    expect(cssVarName("bg")).toBe("--bg");
  });

  it("sets one custom property per colour plus scrim, font and radius, from the theme asked for", () => {
    const vars = cssVars("dark");
    expect(Object.keys(vars)).toHaveLength(COLOR_KEYS.length + 3);
    expect(vars["--primary"]).toBe(tokens.color.dark.primary.value);
    expect(vars["--scrim"]).toBe(tokens.scrim.dark);
    expect(vars["--radius"]).toBe("4px");
    expect(vars["--font"]).toContain("'Archivo Variable'");

    applyTheme(document.documentElement, "light");
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe(tokens.color.light.bg.value);
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("renders a swatch for every colour token and a row for every type style", () => {
    const swatches = document.createElement("div");
    renderSwatches(swatches, "light");
    expect([...swatches.querySelectorAll<HTMLElement>(".swatch")].map((s) => s.dataset.color)).toEqual(COLOR_KEYS);
    expect(swatches.textContent).toContain(tokens.color.light.primary.value);

    const scale = document.createElement("div");
    renderTypeScale(scale);
    expect([...scale.querySelectorAll<HTMLElement>(".type-row")].map((r) => r.dataset.type)).toEqual(TYPE_KEYS);
  });

  it("resolves dotted paths and reports the ones that do not exist", () => {
    expect(tokenAt("wordmark.minSize")).toBe(13);
    expect(tokenAt("wordmark.nope")).toBeUndefined();

    const scope = document.createElement("div");
    scope.innerHTML = '<span data-token="font.family"></span><span data-token="space.scale"></span><span data-token="no.such"></span><span data-token="color"></span>';
    expect(fillTokenText(scope)).toEqual(["no.such", "color"]);
    expect(scope.children[0].textContent).toBe("Archivo");
    expect(scope.children[1].textContent).toBe("4, 8, 12, 16, 24, 32, 40");
  });

  it("every data-token in the real page resolves to a value", () => {
    const html = readFileSync(resolve(import.meta.dirname, "../../brand/index.html"), "utf8");
    const page = new DOMParser().parseFromString(html, "text/html");
    expect(page.querySelectorAll("[data-token]").length).toBeGreaterThan(10);
    expect(fillTokenText(page)).toEqual([]);
  });

  it("draws the mark only in the brand's primary green and its on-primary white", () => {
    const allowed = [tokens.color.light.primary.value, tokens.color.light.onPrimary.value];
    for (const file of ["favicon.svg", "brand/mark-full.svg"]) {
      const svg = readFileSync(resolve(import.meta.dirname, "../../public", file), "utf8");
      const used = [...svg.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toUpperCase());
      expect(used.length, file).toBeGreaterThan(0);
      for (const colour of used) expect(allowed, `${file} uses ${colour}`).toContain(colour);
    }
  });

  it("lists the ad formats", () => {
    expect(adFormatsText()).toBe("feed 1080×1350");
  });
});
