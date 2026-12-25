import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "../../test/test-utils";
import { PHONE_BOTTOM_CLEARANCE, TAB_BAR_BOTTOM, TAB_BAR_TOP_EDGE, TabBar } from "./Navigation";

// jsdom does no layout, so these read the inline styles that place the bar.
// What it looks like on a phone is checked in the iOS Simulator (PR notes).
describe("phone TabBar", () => {
  it("floats above the bottom edge, clear of the sides, so the page runs on under it", () => {
    renderWithProviders(<TabBar view="today" onToday={() => {}} />);
    const bar = screen.getByRole("navigation", { name: "Main navigation" });
    expect(bar.style.position).toBe("fixed");
    expect(bar.style.bottom).toBe(TAB_BAR_BOTTOM);
    expect(bar.style.left).toBe("16px");
    expect(bar.style.right).toBe("16px");
  });

  it("puts only the open tab on the chip", () => {
    renderWithProviders(<TabBar view="fridge" onToday={() => {}} />);
    const open = screen.getByRole("button", { name: "Fridge" });
    const other = screen.getByRole("button", { name: "Today" });
    expect(open).toHaveAttribute("aria-current", "page");
    expect(open.style.background).toBe("var(--bg)");
    expect(other).not.toHaveAttribute("aria-current");
    expect(other.style.background).not.toBe(open.style.background);
  });

  it("keeps a screen's last line scrollable clear of the floating bar", () => {
    expect(TAB_BAR_TOP_EDGE).toContain(TAB_BAR_BOTTOM);
    expect(PHONE_BOTTOM_CLEARANCE).toContain(TAB_BAR_TOP_EDGE);
    // And of the timers above it, however many there are.
    expect(PHONE_BOTTOM_CLEARANCE).toContain("max(4.5rem, var(--timers-h, 0px) + 1.5rem)");
  });
});
