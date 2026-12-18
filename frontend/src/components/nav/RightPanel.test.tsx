import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { RightPanel, type PanelTab } from "./RightPanel";
import { DEFAULT_LOCALE, useLocaleStore } from "../../store/useLocaleStore";

function panel(tab: PanelTab, hidden = false, inert = false, shoppingCount: number | null = null) {
  const slots: { fridge: HTMLDivElement | null; shopping: HTMLDivElement | null } = { fridge: null, shopping: null };
  const onTab = vi.fn();
  const node = (t: PanelTab) => (
    <RightPanel
      tab={t}
      onTab={onTab}
      hidden={hidden}
      inert={inert}
      shoppingCount={shoppingCount}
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

  it("counts an open draft's lines on the Shopping tab, as board D-Draft does", () => {
    panel("shopping", false, false, 13);
    expect(screen.getByRole("button", { name: "Shopping · 13" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Fridge" })).toBeInTheDocument();
  });

  it("names the tab plainly when no draft is open", () => {
    panel("shopping");
    expect(screen.getByRole("button", { name: "Shopping" })).toBeInTheDocument();
  });

  it("counts a draft that needs nothing as 0, in Czech too", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    try {
      panel("fridge", false, false, 0);
      expect(screen.getByRole("button", { name: "Nákup · 0" })).toHaveAttribute("aria-pressed", "false");
    } finally {
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    }
  });

  it("is not inert otherwise", () => {
    panel("fridge");
    expect(screen.getByRole("complementary", { name: "Fridge and shopping" })).not.toHaveAttribute("inert");
  });
});
