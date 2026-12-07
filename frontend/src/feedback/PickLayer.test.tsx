import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PickLayer } from "./PickLayer";
import type { Pick } from "./context";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";

// jsdom has no layout, so it has no hit testing either: point every lookup at
// whatever the test says is under the pointer.
let underPointer: Element[] = [];

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  underPointer = [];
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => underPointer,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const pageClick = vi.fn();
  const pageSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
  const onPicked = vi.fn<(pick: Pick) => void>();
  const onSkip = vi.fn();
  const onCancel = vi.fn();
  render(
    <>
      <form onSubmit={pageSubmit}>
        <button type="submit" onClick={pageClick}>
          Lock
        </button>
      </form>
      <PickLayer onPicked={onPicked} onSkip={onSkip} onCancel={onCancel} />
    </>,
  );
  const target = screen.getByRole("button", { name: "Lock" });
  underPointer = [target];
  return { target, pageClick, pageSubmit, onPicked, onSkip, onCancel };
}

describe("PickLayer", () => {
  it("picks the element under a click and never presses it", () => {
    // Spendlik's lesson: the click that makes a pick must not reach the page,
    // or pointing at "Lock" locks the meal.
    const { target, pageClick, pageSubmit, onPicked } = setup();

    fireEvent.mouseDown(target, { clientX: 10, clientY: 10, button: 0 });
    fireEvent.mouseUp(target, { clientX: 11, clientY: 10, button: 0 });
    fireEvent.click(target, { clientX: 11, clientY: 10 });

    expect(onPicked).toHaveBeenCalledTimes(1);
    expect(onPicked.mock.calls[0][0].element).toBe(target);
    expect(pageClick).not.toHaveBeenCalled();
    expect(pageSubmit).not.toHaveBeenCalled();
  });

  it("swallows clicks and keys aimed at the page while open", () => {
    const { target, pageClick } = setup();
    const keyListener = vi.fn();
    target.addEventListener("keydown", keyListener);

    fireEvent.click(target);
    fireEvent.keyDown(target, { key: "Enter" });

    expect(pageClick).not.toHaveBeenCalled();
    expect(keyListener).not.toHaveBeenCalled();
  });

  it("keeps keys from a dialog that starts listening on window mid-pick", () => {
    // ConfirmDialog, PaywallModal and InfoHint listen on window in the capture
    // phase, which runs before anything on document (#676 review).
    const { target } = setup();
    const late = vi.fn();
    window.addEventListener("keydown", late, true);
    try {
      fireEvent.keyDown(target, { key: "Enter" });
      expect(late).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", late, true);
    }
  });

  it("turns a drag into an area", () => {
    const { target, onPicked } = setup();

    fireEvent.mouseDown(target, { clientX: 10, clientY: 20, button: 0 });
    fireEvent.mouseMove(target, { clientX: 60, clientY: 90 });
    fireEvent.mouseUp(target, { clientX: 60, clientY: 90, button: 0 });

    expect(onPicked.mock.calls[0][0].area).toEqual({ x: 10, y: 20, width: 50, height: 70 });
  });

  it("lets its own buttons work: skip and cancel", () => {
    const { onSkip, onCancel, onPicked } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Report without pointing" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onPicked).not.toHaveBeenCalled();
  });

  it("cancels on Escape", () => {
    const { onCancel } = setup();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("after the layer closes, swallows the pick's trailing click and nothing more", () => {
    // The widget unmounts the layer on pick, so the layer's own listeners are
    // gone by the time a touch browser synthesises the click.
    const page = vi.fn();
    render(<button onClick={page}>Lock</button>);
    const target = screen.getByRole("button", { name: "Lock" });
    underPointer = [target];
    const layer = render(<PickLayer onPicked={() => {}} onSkip={() => {}} onCancel={() => {}} />);

    fireEvent.mouseDown(target, { clientX: 5, clientY: 5, button: 0 });
    fireEvent.mouseUp(target, { clientX: 5, clientY: 5, button: 0 });
    layer.unmount();

    fireEvent.click(target); // the trailing one: swallowed
    expect(page).not.toHaveBeenCalled();
    fireEvent.click(target); // a real one: reaches the page
    expect(page).toHaveBeenCalledTimes(1);
  });

  it("lets go of the page after a short while even if no trailing click came", () => {
    vi.useFakeTimers();
    const page = vi.fn();
    render(<button onClick={page}>Lock</button>);
    const target = screen.getByRole("button", { name: "Lock" });
    underPointer = [target];
    const layer = render(<PickLayer onPicked={() => {}} onSkip={() => {}} onCancel={() => {}} />);

    fireEvent.mouseDown(target, { clientX: 5, clientY: 5, button: 0 });
    fireEvent.mouseUp(target, { clientX: 5, clientY: 5, button: 0 });
    layer.unmount();
    vi.advanceTimersByTime(600);

    fireEvent.click(target);
    expect(page).toHaveBeenCalledTimes(1);
  });
});
