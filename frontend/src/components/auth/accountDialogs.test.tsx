import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "../../test/test-utils";
import { setMobileViewport } from "../../test/media";
import ui from "../../theme/ui.module.css";
import * as AuthCtx from "../../contexts/AuthContext";
import type { AuthState } from "../../types";
import { ChangeEmailModal } from "./ChangeEmailModal";
import { ChangePasswordModal } from "./ChangePasswordModal";
import { DeleteAccountModal } from "./DeleteAccountModal";

// The three account dialogs share one panel. On a phone ModalShell is the
// whole screen and asks its child to fill it; on a computer the panel floats.

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue({
    userId: 1,
    email: "me@example.com",
    isDemo: false,
    isSubscribed: false,
    householdsEnabled: false,
  } as unknown as AuthState);
});

const panel = () => screen.getByRole("dialog").firstElementChild;

describe.each([
  ["ChangeEmailModal", ChangeEmailModal],
  ["ChangePasswordModal", ChangePasswordModal],
  ["DeleteAccountModal", DeleteAccountModal],
])("%s", (_name, Dialog) => {
  it("fills a phone's screen", () => {
    setMobileViewport(true);
    renderWithProviders(<Dialog onClose={vi.fn()} />);
    expect(panel()).toHaveClass(ui.dialog, ui.dialogFull);
  });

  it("floats as a panel on a computer", () => {
    renderWithProviders(<Dialog onClose={vi.fn()} />);
    expect(panel()).toHaveClass(ui.dialog);
    expect(panel()).not.toHaveClass(ui.dialogFull);
  });
});
