import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { FloatingAlert } from "./FloatingAlert";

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
});
