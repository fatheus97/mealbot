import { useEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import ui from "../theme/ui.module.css";
import { PHONE_BOTTOM_CLEARANCE } from "./nav/Navigation";

/** Between the ⋯ button and the panel (.menuPanel's offset past the button). */
const PANEL_GAP = 6;

interface MenuProps {
  /** The accessible name of the ⋯ button, e.g. "Plan actions". */
  label: string;
  /** Rows of the panel. A button with `ui.menuItem` closes the menu when
   *  chosen; anything else (an "i" hint, a date field) leaves it open. */
  children: ReactNode;
}

/**
 * An overflow menu: a <details> whose summary is a 44px ⋯ button.
 *
 * <details> opens and closes itself but, unlike a menu, stays open on a click
 * elsewhere, Escape, or Tab out of it. Escape from inside hands focus back to
 * the ⋯ button; from anywhere else it leaves focus where it is.
 *
 * The panel takes no room in the page, so the menu of the last card on a phone
 * would open under the tab bar with nothing left to scroll. It opens upward
 * there. The page must not grow for it instead: it would shrink as the menu
 * closes, and a tap that closes it would land on another card.
 */
export function Menu({ label, children }: MenuProps) {
  const ref = useRef<HTMLDetailsElement>(null);
  const isMobile = useIsMobile();
  const [up, setUp] = useState(false);

  useEffect(() => {
    const close = (event: PointerEvent | KeyboardEvent) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        const focusInside = menu.contains(document.activeElement);
        menu.open = false;
        if (focusInside) menu.querySelector("summary")?.focus();
      } else if (!menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  const placePanel = () => {
    const menu = ref.current;
    const panel = menu?.querySelector<HTMLElement>(`.${ui.menuPanel}`);
    if (!isMobile || !menu?.open || !panel) return;
    const button = menu.getBoundingClientRect();
    const height = panel.offsetHeight + PANEL_GAP;
    // What floats at the bottom, in px: the browser works the calc() out.
    const floating = parseFloat(getComputedStyle(panel).scrollMarginBottom) || 0;
    setUp(button.bottom + height > window.innerHeight - floating && button.top > height);
  };

  // A click on nothing focusable blurs to null; the pointerdown above has
  // already judged those, so only a real focus target outside closes here.
  const closeOnFocusOut = (event: FocusEvent<HTMLDetailsElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false;
  };
  const closeAfterAction = (event: MouseEvent) => {
    const menu = ref.current;
    if (!menu || !(event.target as Element).closest(`.${ui.menuItem}`)) return;
    menu.open = false;
    // The chosen item hides with the panel; the ⋯ button keeps the focus (and
    // a dialog the item opened hands it back there).
    menu.querySelector("summary")?.focus();
  };

  return (
    <details
      ref={ref}
      onBlur={closeOnFocusOut}
      onToggle={placePanel}
      className={ui.menu}
    >
      <summary aria-label={label} className={ui.iconButton}>
        <span aria-hidden="true">⋯</span>
      </summary>
      <div
        className={up ? `${ui.menuPanel} ${ui.menuUp}` : ui.menuPanel}
        style={{ scrollMarginBottom: PHONE_BOTTOM_CLEARANCE }}
        onClick={closeAfterAction}
      >
        {children}
      </div>
    </details>
  );
}
