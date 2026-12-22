import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { setMobileViewport } from "../test/media";
import ui from "../theme/ui.module.css";
import styles from "./auth/AccountDialog.module.css";
import { ForgotPasswordModal } from "./ForgotPasswordModal";
import { ResetPasswordModal } from "./ResetPasswordModal";

vi.mock("../api", () => ({
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
}));
vi.mock("../contexts/AuthContext", () => ({ useAuth: () => ({ login: vi.fn() }) }));

import { requestPasswordReset, resetPassword } from "../api";
const mockedRequest = requestPasswordReset as ReturnType<typeof vi.fn>;
const mockedReset = resetPassword as ReturnType<typeof vi.fn>;

// The two password dialogs reached from the login screen share the account
// dialogs' panel: the whole screen on a phone, a floating panel on a computer.

beforeEach(() => {
  mockedRequest.mockReset();
  mockedReset.mockReset();
  setMobileViewport(false);
  window.history.replaceState(null, "", "/?reset_token=tok");
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

const panel = () => screen.getByRole("dialog").firstElementChild;

describe.each<[string, () => ReactElement]>([
  ["ForgotPasswordModal", () => <ForgotPasswordModal onClose={vi.fn()} />],
  ["ResetPasswordModal", () => <ResetPasswordModal />],
])("%s", (_name, dialog) => {
  it("fills a phone's screen", () => {
    setMobileViewport(true);
    render(dialog());
    expect(panel()).toHaveClass(ui.dialog, ui.dialogFull);
  });

  it("floats as a panel on a computer", () => {
    render(dialog());
    expect(panel()).toHaveClass(ui.dialog);
    expect(panel()).not.toHaveClass(ui.dialogFull);
  });
});

/** True when `later` comes after `earlier` in the document. */
const follows = (earlier: Element, later: Element) =>
  (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("a failed request's error", () => {
  it("sits under the forgot dialog's buttons, where it moves none of them", async () => {
    mockedRequest.mockRejectedValue(new Error("Too many attempts."));
    const user = userEvent.setup();
    render(<ForgotPasswordModal onClose={vi.fn()} initialEmail="x@y.com" />);
    const send = screen.getByRole("button", { name: /send reset link/i });
    await user.click(send);
    expect(follows(send, await screen.findByRole("alert"))).toBe(true);
  });

  it("sits under the reset dialog's buttons, where it moves none of them", async () => {
    mockedReset.mockRejectedValue(new Error("This reset link is invalid or has expired."));
    const user = userEvent.setup();
    render(<ResetPasswordModal />);
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, "ValidPass123");
    await user.type(confirm, "ValidPass123");
    const submit = screen.getByRole("button", { name: /set new password/i });
    await user.click(submit);
    expect(follows(submit, await screen.findByRole("alert"))).toBe(true);
  });
});

describe("the reset dialog's rule hint", () => {
  it("has its line before anything is typed, so the hint appearing moves nothing", async () => {
    const user = userEvent.setup();
    const { container } = render(<ResetPasswordModal />);
    const line = container.ownerDocument.querySelector(`.${styles.hint}`);
    expect(line).not.toBeNull();
    expect(line).toBeEmptyDOMElement();
    expect(follows(line!, screen.getByRole("button", { name: /set new password/i }))).toBe(true);

    await user.type(screen.getAllByPlaceholderText(/password/i)[0], "short");
    // The same element, now holding the rule, and still right above the
    // buttons: nothing was inserted between them.
    expect(line).toBeInTheDocument();
    expect(line).toHaveTextContent(/at least 8 characters/i);
    expect(line!.nextElementSibling).toContainElement(
      screen.getByRole("button", { name: /set new password/i }),
    );
  });

  it("holds the mismatch in the same line, not one of its own", async () => {
    const user = userEvent.setup();
    render(<ResetPasswordModal />);
    const line = document.querySelector(`.${styles.hint}`);
    const actions = line!.nextElementSibling;
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, "ValidPass123");
    await user.type(confirm, "Different123");
    expect(line).toHaveTextContent(/don't match/i);
    expect(line!.nextElementSibling).toBe(actions);
  });

  it("shows one line at a time: the first unmet rule before the mismatch", async () => {
    const user = userEvent.setup();
    render(<ResetPasswordModal />);
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, "short");
    await user.type(confirm, "other");
    const line = document.querySelector(`.${styles.hint}`);
    expect(line).toHaveTextContent(/at least 8 characters/i);
    expect(screen.queryByText(/don't match/i)).not.toBeInTheDocument();
  });
});

describe("the reset dialog's confirm field", () => {
  it("must be filled in: a valid password alone does not enable the save", async () => {
    const user = userEvent.setup();
    render(<ResetPasswordModal />);
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, "ValidPass123");
    const submit = screen.getByRole("button", { name: /set new password/i });
    expect(submit).toBeDisabled();

    await user.type(confirm, "ValidPass123");
    expect(submit).toBeEnabled();
  });
});

describe("while a request is running", () => {
  it("the forgot dialog keeps Escape and the backdrop from closing it", async () => {
    let release: () => void = () => {};
    mockedRequest.mockReturnValue(new Promise<void>((res) => { release = res; }));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<ForgotPasswordModal onClose={onClose} initialEmail="x@y.com" />);
    await user.click(screen.getByRole("button", { name: /send reset link/i }));

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();

    release();
    expect(await screen.findByText(/if an account exists/i)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the reset dialog stays open until the answer, then shows it", async () => {
    let release: () => void = () => {};
    mockedReset.mockReturnValue(new Promise<void>((res) => { release = res; }));
    const user = userEvent.setup();
    render(<ResetPasswordModal />);
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, "ValidPass123");
    await user.type(confirm, "ValidPass123");
    await user.click(screen.getByRole("button", { name: /set new password/i }));

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    release();
    expect(await screen.findByText(/your password has been updated/i)).toBeInTheDocument();
    // Answered: Escape closes it again.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
