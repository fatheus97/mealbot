import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ModalShell } from "./ModalShell";
import { setMobileViewport } from "../test/test-utils";
import { pressAndRelease } from "../test/pointer";
import { navigate, useView } from "../navigation/view";

afterEach(() => {
  // A lockBodyScroll test could leave body.overflow set if an assertion threw
  // before unmount; reset so tests stay independent. Unmount first: this hook
  // runs before RTL's own cleanup, and a modal still mounted would give its
  // saved value back after the reset. (matchMedia is reset by
  // src/test/setup.ts.)
  cleanup();
  document.body.style.overflow = "";
});

describe("ModalShell", () => {
  it("renders children inside a labelled dialog", () => {
    render(
      <ModalShell onClose={() => {}} ariaLabel="Test modal">
        <div>hello</div>
      </ModalShell>,
    );
    expect(screen.getByRole("dialog", { name: "Test modal" })).toBeInTheDocument();
    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("closes on a backdrop click but not on a child click", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <ModalShell onClose={onClose} ariaLabel="Test modal">
        <button>inside</button>
      </ModalShell>,
    );

    // Click on the child → target !== backdrop → no close.
    await user.click(screen.getByText("inside"));
    expect(onClose).not.toHaveBeenCalled();

    // Click on the backdrop itself → close.
    await user.click(screen.getByRole("dialog", { name: "Test modal" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // A drag between the panel and the backdrop clicks their common ancestor, the
  // backdrop: selecting the password by dragging out of the field closed the
  // invite sign-up and lost what was typed (owner's new-user test, 2026-12-16).
  it.each([
    ["starts and ends on the backdrop closes it", "backdrop", "backdrop", 1],
    ["starts in a field and ends on the backdrop leaves it open", "field", "backdrop", 0],
    ["starts on the backdrop and ends in a field leaves it open", "backdrop", "field", 0],
  ] as const)("a press that %s", (_, from, to, closes) => {
    const onClose = vi.fn();
    render(
      <ModalShell onClose={onClose} ariaLabel="Test modal">
        <input aria-label="field" />
      </ModalShell>,
    );
    const at = {
      backdrop: screen.getByRole("dialog", { name: "Test modal" }),
      field: screen.getByLabelText("field"),
    };
    pressAndRelease(at[from], at[to]);
    expect(onClose).toHaveBeenCalledTimes(closes);
  });

  it("closes on Escape by default, and not when closeOnEscape is false", async () => {
    const user = userEvent.setup();

    const onCloseDefault = vi.fn();
    const { unmount } = render(
      <ModalShell onClose={onCloseDefault} ariaLabel="A">
        <div>a</div>
      </ModalShell>,
    );
    await user.keyboard("{Escape}");
    expect(onCloseDefault).toHaveBeenCalledTimes(1);
    unmount();

    const onCloseOptOut = vi.fn();
    render(
      <ModalShell onClose={onCloseOptOut} ariaLabel="B" closeOnEscape={false}>
        <div>b</div>
      </ModalShell>,
    );
    await user.keyboard("{Escape}");
    expect(onCloseOptOut).not.toHaveBeenCalled();
  });

  it("ignores Escape and a backdrop click while busy, and closes again once it is not", async () => {
    // For requests that cannot be called back: closing mid-request would read
    // as a cancel of a change that still lands.
    const user = userEvent.setup();
    const onClose = vi.fn();
    const shell = (busy: boolean) => (
      <ModalShell onClose={onClose} ariaLabel="Busy" busy={busy}>
        <div>x</div>
      </ModalShell>
    );
    const { rerender } = render(shell(true));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog", { name: "Busy" }));
    expect(onClose).not.toHaveBeenCalled();

    rerender(shell(false));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog", { name: "Busy" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("locks body scroll while open and restores it on unmount (default)", () => {
    document.body.style.overflow = "auto";
    const { unmount } = render(
      <ModalShell onClose={() => {}} ariaLabel="Test">
        <div>x</div>
      </ModalShell>,
    );
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("keeps the page still until the last of two overlapping modals closes", () => {
    document.body.style.overflow = "auto";
    const first = render(
      <ModalShell onClose={() => {}} ariaLabel="First">
        <div>a</div>
      </ModalShell>,
    );
    const second = render(
      <ModalShell onClose={() => {}} ariaLabel="Second">
        <div>b</div>
      </ModalShell>,
    );
    first.unmount();
    expect(document.body.style.overflow).toBe("hidden");
    second.unmount();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("leaves body scroll untouched when lockBodyScroll is false", () => {
    document.body.style.overflow = "auto";
    render(
      <ModalShell onClose={() => {}} ariaLabel="Test" lockBodyScroll={false}>
        <div>x</div>
      </ModalShell>,
    );
    expect(document.body.style.overflow).toBe("auto");
  });

  it("is a centered card on desktop and edge-to-edge on mobile", () => {
    // Desktop (no matchMedia mock → useIsMobile is false): dimmed backdrop with
    // a 1rem gutter around the centered child.
    const { unmount } = render(
      <ModalShell onClose={() => {}} ariaLabel="Desk">
        <div>x</div>
      </ModalShell>,
    );
    const desk = screen.getByRole("dialog", { name: "Desk" });
    expect(desk.style.position).toBe("fixed");
    expect(desk.style.padding).toBe("1rem");
    unmount();

    // Mobile → full-bleed: no gutter, pinned to the top-left corner. (The
    // 100dvh height that makes it truly edge-to-edge is verified in the browser,
    // since jsdom performs no layout.)
    setMobileViewport(true);
    render(
      <ModalShell onClose={() => {}} ariaLabel="Mob">
        <div>x</div>
      </ModalShell>,
    );
    const mob = screen.getByRole("dialog", { name: "Mob" });
    expect(mob.style.position).toBe("fixed");
    expect(mob.style.padding).toBe("0px");
    expect(mob.style.top).toBe("0px");
  });

  it("lets go of the scroll lock and Escape while Back hides its screen", () => {
    // App keeps every screen mounted, so a modal open on Account survives a
    // Back to Today, invisible. It must not freeze Today's scrolling or close
    // on an Escape meant for Today; back on Account it takes both again.
    const onClose = vi.fn();
    function AccountScreen() {
      const view = useView();
      return (
        <div hidden={view !== "account"}>
          <ModalShell onClose={onClose} ariaLabel="Feedback">
            <div>form</div>
          </ModalShell>
        </div>
      );
    }
    window.history.replaceState(null, "", "/app/settings");
    render(<AccountScreen />);
    expect(document.body.style.overflow).toBe("hidden");

    act(() => navigate("today"));
    expect(document.body.style.overflow).toBe("");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    act(() => navigate("account"));
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
