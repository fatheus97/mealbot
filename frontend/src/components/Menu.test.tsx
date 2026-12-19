import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Menu } from "./Menu";
import { setMobileViewport } from "../test/media";
import ui from "../theme/ui.module.css";

describe("Menu", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setMobileViewport(false);
  });

  const details = () => screen.getByText("Delete").closest("details")!;
  const toggle = (open: boolean) => {
    details().open = open;
    fireEvent(details(), new Event("toggle"));
  };
  /** Opens the menu, whose panel is 150px, with its 44px button at `top` of a
   *  screen with 100px of what floats at the bottom of a phone. */
  const openAt = (top: number, screenHeight = 800) => {
    vi.stubGlobal("innerHeight", screenHeight);
    vi.spyOn(details(), "getBoundingClientRect").mockReturnValue({ top, bottom: top + 44 } as DOMRect);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(150);
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ scrollMarginBottom: "100px" } as CSSStyleDeclaration);
    toggle(true);
    return screen.getByText("Delete").closest(`.${ui.menuPanel}`);
  };
  const show = () => render(<Menu label="Plan actions"><button type="button">Delete</button></Menu>);

  it.each([
    ["down, with room above what floats at the bottom", 500, 800, false],
    ["up, when it would end under that", 501, 800, true],
    ["down, when there is no room above either", 150, 300, false],
  ])("on a phone opens %s", (_, top, screenHeight, up) => {
    setMobileViewport(true);
    show();
    expect(openAt(top, screenHeight)?.classList.contains(ui.menuUp)).toBe(up);
  });

  it("opens down again once its card is scrolled up the screen", () => {
    setMobileViewport(true);
    show();
    expect(openAt(700)).toHaveClass(ui.menuUp);
    toggle(false);
    expect(openAt(100)).not.toHaveClass(ui.menuUp);
  });

  it("always opens down on a desktop, which has nothing floating there", () => {
    show();
    expect(openAt(700)).not.toHaveClass(ui.menuUp);
  });
});
