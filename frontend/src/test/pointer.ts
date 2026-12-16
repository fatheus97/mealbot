import { fireEvent } from "@testing-library/react";

/**
 * A mouse press that starts on `from` and is let go over `to`, fired the way a
 * browser fires it: mousedown on `from`, mouseup on `to`, then click on their
 * nearest common ancestor. So a drag out of a dialog's field onto its backdrop
 * clicks the backdrop itself, as a plain click on the backdrop does.
 */
export function pressAndRelease(from: Element, to: Element): void {
  fireEvent.mouseDown(from);
  fireEvent.mouseUp(to);
  let common: Element | null = from;
  while (common && !common.contains(to)) common = common.parentElement;
  if (common) fireEvent.click(common);
}
