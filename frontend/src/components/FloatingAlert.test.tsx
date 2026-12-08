import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FloatingAlert } from "./FloatingAlert";
import ui from "../theme/ui.module.css";
import styles from "./FloatingAlert.module.css";

describe("FloatingAlert", () => {
  it("stays visible when the screen that raised it is hidden", () => {
    // App hides a screen the user leaves; a warning about the plan must stay
    // up while they read the shopping list it applies to.
    render(
      <div hidden>
        <FloatingAlert dismissLabel="Dismiss" onDismiss={() => {}}>
          Contains peanuts
        </FloatingAlert>
      </div>,
    );
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("floats on the warning skin, out of document flow (CLS)", () => {
    render(
      <FloatingAlert dismissLabel="Dismiss" onDismiss={() => {}}>
        Contains peanuts
      </FloatingAlert>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass(styles.alert);
    expect(alert).toHaveClass(ui.bannerWarn);
    // jsdom applies no stylesheet, so read the rule that floats it.
    const css = readFileSync(resolve(process.cwd(), "src/components/FloatingAlert.module.css"), "utf8");
    expect(css).toMatch(/\.alert\s*\{[^}]*position:\s*fixed;/);
    // Below the demo banner, which publishes its height while it shows.
    expect(css).toMatch(/\.alert\s*\{[^}]*top:\s*calc\(var\(--demo-banner-h, 0px\) \+ 16px\);/);
    // A border shorthand resets border-color and, when this sheet loads after
    // ui's, beats the skin's colour.
    expect(css).toMatch(/\.alert\s*\{[^}]*border-style:\s*solid;/);
    expect(css).not.toMatch(/\.alert\s*\{[^}]*\bborder:/);
  });
});
