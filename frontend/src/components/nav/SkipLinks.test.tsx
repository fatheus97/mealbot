import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// jsdom applies no stylesheet, so the hiding is read from the module. The
// jumps themselves are tested in App.test.tsx, against the real landmarks.
describe("SkipLinks styles", () => {
  const css = readFileSync(resolve(process.cwd(), "src/components/nav/SkipLinks.module.css"), "utf-8");

  it("keeps the links above the page until the keyboard reaches one", () => {
    expect(css).toMatch(/\.link \{[^}]*position: fixed;[^}]*transform: translateY\(-200%\);/);
    expect(css).toMatch(/\.link:focus \{\s*transform: none;\s*\}/);
  });

  it("draws a focused link over the demo banner", () => {
    const banner = readFileSync(resolve(process.cwd(), "src/components/DemoBanner.module.css"), "utf-8");
    const z = (sheet: string) => Number(/z-index: (\d+);/.exec(sheet)?.[1]);
    expect(z(css)).toBeGreaterThan(z(banner));
  });
});
