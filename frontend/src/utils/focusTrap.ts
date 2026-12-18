import type { KeyboardEvent } from "react";

/**
 * A dialog's focus trap, as its `onKeyDown`: Tab and Shift+Tab cycle within
 * the element, so keyboard users can't reach the page underneath.
 *
 * This QUERIES the live DOM instead of cycling a fixed set of refs, and that
 * is load-bearing. ConfirmDialog's first trap cycled its Cancel/Confirm refs
 * and was documented as "exhaustive" because it only ever had two tabbable
 * controls; the moment a caller rendered a focusable child, Shift+Tab off that
 * child matched none of its cases and fell through to the browser default,
 * escaping the dialog entirely. A trap that silently stops trapping when the
 * markup grows is worse than no trap, because nothing looks broken.
 */
export function trapTab(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== "Tab") return;
  const tabbable = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
    // A disabled control is not tabbable, and neither is a non-checked radio
    // in a group that has a checked member — but the browser handles the
    // latter's arrow-key roving itself, and treating the group as one stop
    // here would fight it. Filtering on `disabled` alone is enough to keep
    // the first/last ends correct, which is all the cycle needs.
  ).filter((el) => !el.hasAttribute("disabled"));
  if (tabbable.length === 0) return;
  const first = tabbable[0];
  const last = tabbable[tabbable.length - 1];
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && e.currentTarget.contains(active);
  if (e.shiftKey) {
    if (!inside || active === first) {
      e.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    e.preventDefault();
    first.focus();
  }
}
