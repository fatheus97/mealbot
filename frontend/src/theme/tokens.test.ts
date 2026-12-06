import { afterEach, describe, expect, it } from "vitest";
import tokens from "../../public/brand/tokens.json";
import { COLOR_KEYS, T, cssVarName, cssVars, installTheme } from "./tokens";
import { setColorScheme } from "../test/media";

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
      expect(vars["--font"]).toContain(tokens.font.family);
    }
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
