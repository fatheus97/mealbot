import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setMobileViewport } from "../test/test-utils";
import { InfoHint } from "./InfoHint";

/** Listeners registered by the Escape tests, torn down in afterEach. */
const escapeWatchers: Array<() => void> = [];

/**
 * Stand in for an enclosing modal's Escape handler.
 *
 * Bubble-phase on `window`, which is exactly how ModalShell / PaywallModal
 * register theirs — a capture-phase or document-level stub would
 * not reproduce the ordering the fix depends on.
 */
function watchEscape() {
  const spy = vi.fn();
  const handler = (e: KeyboardEvent) => {
    if (e.key === "Escape") spy();
  };
  window.addEventListener("keydown", handler);
  escapeWatchers.push(() => window.removeEventListener("keydown", handler));
  return spy;
}

afterEach(() => {
  // Without this a leaked listener outlives its test and quietly counts the
  // NEXT test's key presses — the stub-cleanup trap in
  // .claude/rules/frontend.md, one layer up.
  while (escapeWatchers.length) escapeWatchers.pop()!();
});

describe("InfoHint", () => {
  it("renders a labelled trigger with the tooltip hidden until interacted with", () => {
    render(<InfoHint text="Helpful explanation" label="More info" />);
    const trigger = screen.getByRole("button", { name: "More info" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(screen.queryByText("Helpful explanation")).not.toBeInTheDocument();
  });

  it("reveals on hover and hides on unhover, wiring aria-describedby", async () => {
    const user = userEvent.setup();
    render(<InfoHint text="Helpful explanation" />);
    const trigger = screen.getByRole("button", { name: "More information" });

    await user.hover(trigger);
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent("Helpful explanation");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-describedby", tip.id);

    await user.unhover(trigger);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("opens on click so touch taps work", async () => {
    const user = userEvent.setup();
    render(<InfoHint text="Tap explanation" />);
    await user.click(screen.getByRole("button", { name: "More information" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Tap explanation");
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    render(<InfoHint text="Esc explanation" />);
    await user.click(screen.getByRole("button", { name: "More information" }));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("CONSUMES the Escape, so an enclosing modal does not close too", async () => {
    // Regression: the hint used to let Escape through, so pressing it inside
    // ModalShell / PaywallModal dismissed the hint AND the
    // modal — taking away the very thing the hint was explaining. One Escape
    // should dismiss one layer, innermost first.
    const user = userEvent.setup();
    const modalEscape = watchEscape();

    render(<InfoHint text="Nested explanation" />);
    await user.click(screen.getByRole("button", { name: "More information" }));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(modalEscape).not.toHaveBeenCalled();
  });

  it("does NOT swallow Escape once closed — the modal gets it", async () => {
    // The other half, and the one that would make this a bug rather than a
    // fix: an idle hint must not register a global listener at all, or every
    // hint on the page would eat the modal's Escape.
    const user = userEvent.setup();
    const modalEscape = watchEscape();

    render(<InfoHint text="Idle explanation" />);
    await user.keyboard("{Escape}");
    expect(modalEscape).toHaveBeenCalledTimes(1);
  });

  it("closes on an outside pointerdown (tap-away) — the touch dismissal path", async () => {
    const user = userEvent.setup();
    render(<InfoHint text="Outside explanation" />);
    const trigger = screen.getByRole("button", { name: "More information" });

    // Open via HOVER, not click/focus, so the document pointerdown listener is the only
    // thing that can close it — otherwise onBlur masks this branch (it fires on any focus
    // loss and the assertion would pass even if outside-dismissal were broken).
    await user.hover(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  describe("bubble placement (stays on screen)", () => {
    /** Pin the trigger's measured box: an 18px circle whose left edge sits at `left`. */
    function placeTrigger(trigger: HTMLElement, left: number, top = 300) {
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
        left,
        right: left + 18,
        top,
        bottom: top + 18,
        x: left,
        y: top,
        width: 18,
        height: 18,
        toJSON: () => ({}),
      });
    }

    const openers = {
      hover: (user: ReturnType<typeof userEvent.setup>, el: HTMLElement) => user.hover(el),
      click: (user: ReturnType<typeof userEvent.setup>, el: HTMLElement) => user.click(el),
      focus: async (_user: ReturnType<typeof userEvent.setup>, el: HTMLElement) => {
        fireEvent.focus(el);
      },
    };

    it.each(Object.keys(openers) as Array<keyof typeof openers>)(
      "near the LEFT edge, opened by %s, grows rightward from the trigger",
      async (how) => {
        // Regression: the bubble was always right:0 / 240px wide, so a trigger at
        // x=8 put ~230px of it left of the viewport, cut off and unscrollable.
        const user = userEvent.setup();
        render(<InfoHint text="Left-edge explanation" />);
        const trigger = screen.getByRole("button", { name: "More information" });
        placeTrigger(trigger, 8);

        await openers[how](user, trigger);
        const tip = screen.getByRole("tooltip");
        expect(tip.style.left).toMatch(/^0(px)?$/);
        expect(tip.style.right).toBe("");
      },
    );

    it("opens above the trigger by default", async () => {
      const user = userEvent.setup();
      render(<InfoHint text="Mid-screen explanation" />);
      const trigger = screen.getByRole("button", { name: "More information" });
      placeTrigger(trigger, 900);

      await user.click(trigger);
      const tip = screen.getByRole("tooltip");
      expect(tip.style.bottom).toBe("calc(100% + 8px)");
      expect(tip.style.top).toBe("");
    });

    it("near the TOP of the screen opens below, where it can be read", async () => {
      // Regression: a hint in the fridge's ⋯ menu, near the top of the page,
      // opened upward and its first lines started above the page, out of reach.
      const user = userEvent.setup();
      render(<InfoHint text="Top-edge explanation" />);
      const trigger = screen.getByRole("button", { name: "More information" });
      placeTrigger(trigger, 900, 100);

      await user.click(trigger);
      const tip = screen.getByRole("tooltip");
      expect(tip.style.top).toBe("calc(100% + 8px)");
      expect(tip.style.bottom).toBe("");
    });

    it("far from the left edge keeps the default right anchor", async () => {
      const user = userEvent.setup();
      render(<InfoHint text="Right-side explanation" />);
      const trigger = screen.getByRole("button", { name: "More information" });
      placeTrigger(trigger, 900);

      await user.click(trigger);
      const tip = screen.getByRole("tooltip");
      expect(tip.style.right).toMatch(/^0(px)?$/);
      expect(tip.style.left).toBe("");
    });

    /** Render a hint inside a scrolling panel (ui.dialog) on the 1024x768
     *  jsdom screen. Its outer box is x 400 to 940, y 250 to 900; inside a 1px
     *  border and a 17px scrollbar its scrollport is x 401 to 922, y 251 to 899. */
    function renderInPanel() {
      render(
        <div data-testid="panel" style={{ overflowY: "auto" }}>
          <InfoHint text="Panel explanation" />
        </div>,
      );
      const panel = screen.getByTestId("panel");
      vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
        left: 400,
        right: 940,
        top: 250,
        bottom: 900,
        x: 400,
        y: 250,
        width: 540,
        height: 650,
        toJSON: () => ({}),
      });
      for (const [key, value] of Object.entries({
        clientLeft: 1,
        clientTop: 1,
        clientWidth: 521,
        clientHeight: 648,
      })) {
        Object.defineProperty(panel, key, { configurable: true, value });
      }
      return screen.getByRole("button", { name: "More information" });
    }

    it("near the TOP of a scrolling panel opens below, though the screen has room above", async () => {
      // Regression: the paywall's title hint, 30px under the panel's top edge,
      // opened upward on a tall window. The panel scrolls, so it clips, and the
      // bubble showed only its last line.
      const user = userEvent.setup();
      const trigger = renderInPanel();
      placeTrigger(trigger, 700, 280);

      await user.click(trigger);
      const tip = screen.getByRole("tooltip");
      expect(tip.style.top).toBe("calc(100% + 8px)");
      expect(tip.style.bottom).toBe("");
    });

    it("near the LEFT edge of a scrolling panel grows rightward, within the panel", async () => {
      // 57px from the panel's left edge, 458px from the screen's: measured
      // against the screen it grew leftward, out of the panel, where it was cut off.
      const user = userEvent.setup();
      const trigger = renderInPanel();
      placeTrigger(trigger, 440, 600);

      await user.click(trigger);
      const tip = screen.getByRole("tooltip");
      expect(tip.style.left).toMatch(/^0(px)?$/);
      // Up to the scrollbar, not the panel's outer edge: 922 - 440 - 8. The
      // outer box would give 940 - 440 - 8 = 492, 18px of it under the scrollbar.
      expect(tip.style.maxWidth).toBe("474px");
    });

    it("ignores overflow on the page root, which scrolls the window, not a panel", async () => {
      // ModalShell sets body overflow hidden, and a common html { overflow-x:
      // hidden } would put html in the walk. Neither is a panel: measured as one,
      // the box collapses (html's clientHeight is the window's, its rect moves
      // with the scroll; jsdom's are 0) and a hint near the top opens upward.
      document.documentElement.style.overflowX = "hidden";
      document.body.style.overflow = "hidden";
      try {
        const user = userEvent.setup();
        render(<InfoHint text="Root explanation" />);
        const trigger = screen.getByRole("button", { name: "More information" });
        placeTrigger(trigger, 900, 100);

        await user.click(trigger);
        expect(screen.getByRole("tooltip").style.top).toBe("calc(100% + 8px)");
      } finally {
        document.documentElement.style.overflowX = "";
        document.body.style.overflow = "";
      }
    });

    /** Open a hint whose trigger sits at x=`left` on a screen `width` px wide. */
    async function openAt(left: number, width: number) {
      const user = userEvent.setup();
      const saved = window.innerWidth;
      window.innerWidth = width;
      try {
        render(<InfoHint text="Narrow explanation" />);
        const trigger = screen.getByRole("button", { name: "More information" });
        placeTrigger(trigger, left);
        await user.click(trigger);
        return screen.getByRole("tooltip");
      } finally {
        window.innerWidth = saved;
      }
    }

    it("when the default doesn't fit, still keeps it if the left has more room", async () => {
      // Trigger at x=200 of 320px: 218px leftward vs 120px rightward. Flipping would
      // squeeze the bubble to 112px; staying right-anchored gives it 218-8 = 210px.
      const tip = await openAt(200, 320);
      expect(tip.style.right).toMatch(/^0(px)?$/);
      expect(tip.style.maxWidth).toBe("210px");
    });

    it("clamps maxWidth to the room left on the chosen side", async () => {
      // Trigger at x=40 of 200px: only 58px leftward, so it flips right, and must not
      // overflow the RIGHT edge either: 200-40-8 = 152px.
      const tip = await openAt(40, 200);
      expect(tip.style.left).toMatch(/^0(px)?$/);
      expect(tip.style.maxWidth).toBe("152px");
    });
  });

  it("keeps the trigger a square on mobile (defeats index.css min-height:40 → no pill)", () => {
    setMobileViewport(true);
    render(<InfoHint text="Mobile explanation" />);
    const trigger = screen.getByRole("button", { name: "More information" });
    // An explicit inline minHeight is what overrides the mobile `button { min-height:40 }`
    // rule; without it the fixed-height-only circle stretches to an 18×40 pill.
    expect(trigger.style.minHeight).toBe("24px");
    expect(trigger.style.minHeight).toBe(trigger.style.width); // stays a circle
  });
});
