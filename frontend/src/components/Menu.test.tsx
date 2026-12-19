import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Menu } from "./Menu";
import { PHONE_BOTTOM_CLEARANCE } from "./nav/Navigation";
import { setMobileViewport } from "../test/media";

describe("Menu", () => {
  /** Opens the menu and returns what was scrolled into view. */
  const openMenu = () => {
    const scrolled: HTMLElement[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this as HTMLElement);
    });
    render(<Menu label="Plan actions"><button type="button">Delete</button></Menu>);
    const details = screen.getByText("Delete").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    return scrolled;
  };

  it("on a phone scrolls the panel clear of the tab bar as it opens", () => {
    setMobileViewport(true);
    const [room, ...rest] = openMenu();
    expect(rest).toEqual([]);
    expect(room.parentElement).toContainElement(screen.getByText("Delete"));
    expect(room.style.height).toBe(PHONE_BOTTOM_CLEARANCE);
  });

  it("scrolls nothing on a desktop, which has no tab bar", () => {
    expect(openMenu()).toEqual([]);
  });
});
