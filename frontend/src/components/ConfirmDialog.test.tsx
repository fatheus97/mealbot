import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "./ConfirmDialog";
import ui from "../theme/ui.module.css";
import styles from "./ConfirmDialog.module.css";
import { pressAndRelease } from "../test/pointer";

describe("ConfirmDialog", () => {
  it("hands the focus back to what opened it when it closes", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Remove
          </button>
          {open && <ConfirmDialog title="Remove?" message="Sure?" onConfirm={vi.fn()} onCancel={() => setOpen(false)} />}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Remove" })).toHaveFocus();
  });

  // Screens stay mounted under `hidden`, and the dialog is drawn on <body>:
  // Back to another screen must not leave it up over that one.
  it("hides with the screen it was opened on, Escape and all, and comes back with it", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      // The screen is not the dialog's parent: what hides is usually further
      // up (App's screen wrapper over a component's own section).
      return (
        <div data-testid="screen">
          <section>
            <button type="button" onClick={() => setOpen(true)}>
              Remove
            </button>
            {open && <ConfirmDialog title="Remove?" message="Sure?" onConfirm={vi.fn()} onCancel={() => setOpen(false)} />}
          </section>
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("dialog")).toBeVisible();

    // Only the attribute, nothing re-rendered: a panel tab or a window
    // crossing the breakpoint hides a screen with the view unchanged.
    const host = screen.getByTestId("screen");
    await act(async () => {
      host.hidden = true;
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("dialog", { hidden: true })).not.toBeVisible();
    // Its own attribute, not only display: code that asks whether focus was
    // left on a hidden element reads closest("[hidden]").
    expect(screen.getByRole("dialog", { hidden: true })).toHaveAttribute("hidden");
    // The browser takes focus off a hidden Cancel, a moment later (jsdom on a
    // timer, as Chrome does): wait for it, so the check after the dialog comes
    // back proves the dialog puts it back.
    await waitFor(() => expect(document.body).toHaveFocus());
    await user.keyboard("{Escape}");

    await act(async () => {
      host.hidden = false;
    });
    // Still open: Escape did not reach it while hidden.
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    // Closed, the focus goes to what opened it, not to where it was while
    // the dialog was away.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Remove" })).toHaveFocus();
  });

  // Hidden, not unmounted: Back and Forward must not reset what the
  // caller put inside (the expired-food list's scroll, a future field).
  it("keeps what is inside it while its screen is hidden", async () => {
    function Host() {
      return (
        <div data-testid="screen">
          <ConfirmDialog title="Note?" message="Sure?" onConfirm={vi.fn()} onCancel={vi.fn()}>
            <input aria-label="Note" />
          </ConfirmDialog>
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.type(screen.getByRole("textbox", { name: "Note" }), "half a jar");

    const host = screen.getByTestId("screen");
    await act(async () => {
      host.hidden = true;
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // What the browser paints: toBeVisible and the role queries trust the
    // hidden attribute, but an inline display on the backdrop beats it.
    expect(getComputedStyle(screen.getByRole("dialog", { hidden: true })).display).toBe("none");
    await act(async () => {
      host.hidden = false;
    });
    expect(screen.getByRole("textbox", { name: "Note" })).toHaveValue("half a jar");
  });

  // Back during a removal, and the request fails while the dialog is away.
  it("brings an error that came while hidden into view, and anew, as it shows", async () => {
    function Host({ error }: { error: string | null }) {
      return (
        <div data-testid="screen">
          <ConfirmDialog title="Remove?" message="Sure?" onConfirm={vi.fn()} onCancel={vi.fn()} error={error} />
        </div>
      );
    }
    const { rerender } = render(<Host error={null} />);
    const host = screen.getByTestId("screen");
    await act(async () => {
      host.hidden = true;
    });
    const visibleAtScroll: boolean[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      visibleAtScroll.push(this.closest("[hidden]") === null);
    });
    rerender(<Host error="Could not remove it." />);
    const whileHidden = screen.getByRole("alert", { hidden: true });

    await act(async () => {
      host.hidden = false;
    });
    expect(visibleAtScroll).toContain(true);
    // A new element, inserted while shown: a live region filled while hidden
    // is never read out.
    expect(screen.getByRole("alert")).not.toBe(whileHidden);
  });

  it("opened on a hidden screen, takes its opener as it first shows", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <div data-testid="fridge">
            {/* Stands in for what opens it from an effect while the user is
                elsewhere (MealPlanner's expired-food review). */}
            <button type="button" onClick={() => setOpen(true)}>
              Fridge row
            </button>
          </div>
          <button type="button">Today tab</button>
          <div data-testid="planner" hidden>
            {open && <ConfirmDialog title="Review?" message="Sure?" onConfirm={vi.fn()} onCancel={() => setOpen(false)} />}
          </div>
        </>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    await user.click(screen.getByRole("button", { name: "Fridge row" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("dialog", { hidden: true })).not.toBeVisible();

    // The user goes to the dialog's screen by the tab bar.
    screen.getByRole("button", { name: "Today tab" }).focus();
    await act(async () => {
      screen.getByTestId("fridge").hidden = true;
      screen.getByTestId("planner").hidden = false;
    });
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Today tab" })).toHaveFocus();
  });

  it("renders title, message, and default labels", () => {
    render(
      <ConfirmDialog
        title="Delete recipe?"
        message="This will remove Pasta from your cookbook."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText("Delete recipe?")).toBeInTheDocument();
    expect(screen.getByText("This will remove Pasta from your cookbook.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("calls onConfirm when the confirm button is clicked", async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel when the cancel button is clicked", async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel on Escape", async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );

    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel on backdrop click", async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );

    await user.click(screen.getByRole("dialog"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  // A drag between the panel and the backdrop clicks their common ancestor, the
  // backdrop. Closing on mousedown instead closed it on a press that only
  // STARTED on the backdrop.
  it.each([
    ["starts and ends on the backdrop cancels", "backdrop", "backdrop", 1],
    ["starts in a field and ends on the backdrop does not cancel", "field", "backdrop", 0],
    ["starts on the backdrop and ends in a field does not cancel", "backdrop", "field", 0],
  ] as const)("a press that %s", async (_, from, to, cancels) => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog title="Delete?" message="Sure?" onConfirm={vi.fn()} onCancel={onCancel}>
        <input aria-label="field" />
      </ConfirmDialog>,
    );
    // findBy: the dialog's visibility observer settles after the render.
    const at = { backdrop: await screen.findByRole("dialog"), field: screen.getByLabelText("field") };
    pressAndRelease(at[from], at[to]);
    expect(onCancel).toHaveBeenCalledTimes(cancels);
  });

  it("disables both buttons and swaps confirm label while loading", () => {
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        loading
        loadingLabel="Removing…"
      />,
    );

    expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("ignores Escape and a backdrop click while loading", async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
        loading
      />,
    );

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog"));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("renders the error message when provided", () => {
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        error="Server unreachable"
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Server unreachable");
  });

  it("cycles focus between Cancel and Confirm on Tab / Shift+Tab", async () => {
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    // Cancel is focused on mount.
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    // Tab → Confirm.
    await user.tab();
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();

    // Tab again → wraps back to Cancel (trap).
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    // Shift+Tab → wraps to Confirm.
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
  });

  it("renders children between the message and the buttons", () => {
    render(
      <ConfirmDialog
        title="Remove?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <p>Where did it go?</p>
      </ConfirmDialog>,
    );

    const child = screen.getByText("Where did it go?");
    const after = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(after(screen.getByText("Sure?"), child)).toBe(true);
    expect(after(child, screen.getByRole("button", { name: "Cancel" }))).toBe(true);
  });

  it("keeps the focus trap closed when children add focusable controls", async () => {
    // Regression: the trap used to cycle the Cancel/Confirm refs and was
    // documented as exhaustive because the dialog only ever had two tabbable
    // controls. Once `children` could contribute focusable elements, Shift+Tab
    // off the FIRST one matched none of its cases and fell through to the
    // browser default — leaving the dialog entirely, silently.
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Remove?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <input aria-label="Note" />
      </ConfirmDialog>,
    );

    const note = screen.getByLabelText("Note");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const confirm = screen.getByRole("button", { name: "Delete" });

    expect(cancel).toHaveFocus();

    // Backwards past the first control must wrap to the last, not escape.
    await user.tab({ shift: true });
    expect(note).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();

    // Forwards off the last control still wraps to the first — which is now
    // the child, not Cancel.
    await user.tab();
    expect(note).toHaveFocus();
  });

  it("skips disabled controls when wrapping", async () => {
    // `loading` disables both buttons; without the filter the trap would try to
    // focus one and the wrap would land nowhere.
    const user = userEvent.setup();
    render(
      <ConfirmDialog
        title="Remove?"
        message="Sure?"
        loading
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      >
        <input aria-label="Note" />
      </ConfirmDialog>,
    );

    const note = screen.getByLabelText("Note");
    note.focus();
    expect(note).toHaveFocus();

    // The note is the only enabled control, so it is both first and last.
    await user.tab();
    expect(note).toHaveFocus();
    await user.tab({ shift: true });
    expect(note).toHaveFocus();
  });

  it("stops Escape from propagating to ancestor window listeners", async () => {
    // Regression: when ConfirmDialog is mounted inside another window-level
    // Escape handler (e.g. ModalShell), the ancestor used to also fire
    // and close itself.
    const ancestorEsc = vi.fn();
    const onCancel = vi.fn();
    const user = userEvent.setup();
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") ancestorEsc();
    });
    render(
      <ConfirmDialog
        title="Delete?"
        message="Sure?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );

    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(ancestorEsc).not.toHaveBeenCalled();
  });

  it("respects custom confirm and cancel labels", () => {
    render(
      <ConfirmDialog
        title="Sign out?"
        message="You'll be returned to the login page."
        confirmLabel="Sign out"
        cancelLabel="Stay"
        destructive={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stay" })).toBeInTheDocument();
  });

  it("draws the shared panel, with the accent outline for a destructive confirm", () => {
    const { rerender } = render(
      <ConfirmDialog title="Delete?" message="Sure?" onConfirm={vi.fn()} onCancel={vi.fn()} />,
    );
    // The column (styles.panel) is what lets a caller's scrolling list shrink
    // and keep the buttons on screen; jsdom has no layout, the browser pass
    // measures it.
    expect(screen.getByRole("dialog").firstElementChild).toHaveClass(ui.dialog, styles.panel);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveClass(ui.secondary);
    expect(screen.getByRole("button", { name: "Delete" })).toHaveClass(ui.danger);

    rerender(
      <ConfirmDialog title="Apply?" message="Sure?" confirmLabel="Apply" destructive={false} onConfirm={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Apply" })).toHaveClass(ui.primary);
  });

  it("puts the error under the buttons, where it moves none of them", () => {
    render(
      <ConfirmDialog title="Delete?" message="Sure?" onConfirm={vi.fn()} onCancel={vi.fn()} error="Server unreachable" />,
    );
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm.compareDocumentPosition(screen.getByRole("alert")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("leaves no empty error slot under the buttons when nothing failed", () => {
    render(<ConfirmDialog title="Delete?" message="Sure?" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const panel = screen.getByRole("dialog").firstElementChild as HTMLElement;
    expect(panel.lastElementChild).toHaveClass(ui.dialogActions);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
