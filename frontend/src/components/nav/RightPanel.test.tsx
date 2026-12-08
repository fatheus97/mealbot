import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { RightPanel, type PanelTab } from "./RightPanel";

function panel(tab: PanelTab, hidden = false, inert = false) {
  const slots: { fridge: HTMLDivElement | null; shopping: HTMLDivElement | null } = { fridge: null, shopping: null };
  const onTab = vi.fn();
  const node = (t: PanelTab) => (
    <RightPanel
      tab={t}
      onTab={onTab}
      hidden={hidden}
      inert={inert}
      fridgeSlot={(n) => {
        slots.fridge = n;
      }}
      shoppingSlot={(n) => {
        slots.shopping = n;
      }}
    />
  );
  const view = renderWithProviders(node(tab));
  return { slots, onTab, rerenderTab: (t: PanelTab) => view.rerender(node(t)) };
}

describe("RightPanel", () => {
  it("shows the slot of the pressed tab and asks for the other on a click", async () => {
    const { slots, onTab, rerenderTab } = panel("fridge");
    expect(screen.getByRole("complementary", { name: "Fridge and shopping" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Fridge" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Shopping" })).toHaveAttribute("aria-pressed", "false");
    expect(slots.fridge).toBeVisible();
    expect(slots.shopping).not.toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Shopping" }));
    expect(onTab).toHaveBeenCalledWith("shopping");
    rerenderTab("shopping");
    expect(screen.getByRole("button", { name: "Shopping" })).toHaveAttribute("aria-pressed", "true");
    expect(slots.shopping).toBeVisible();
    expect(slots.fridge).not.toBeVisible();
  });

  it("hides on a full screen but stays mounted, slots and all", () => {
    const { slots } = panel("fridge", true);
    // By its label: Testing Library gives a hidden <aside> no landmark role.
    expect(document.querySelector('aside[aria-label="Fridge and shopping"]')).not.toBeVisible();
    expect(slots.fridge).toBeInTheDocument();
    expect(slots.shopping).toBeInTheDocument();
  });

  it("goes inert while the fridge editor is open, still in view", () => {
    panel("fridge", false, true);
    const aside = screen.getByRole("complementary", { name: "Fridge and shopping" });
    expect(aside).toHaveAttribute("inert");
    expect(aside).toBeVisible();
  });

  it("is not inert otherwise", () => {
    panel("fridge");
    expect(screen.getByRole("complementary", { name: "Fridge and shopping" })).not.toHaveAttribute("inert");
  });
});
