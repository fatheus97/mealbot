import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { useAuth } from "../../contexts/AuthContext";
import * as api from "../../api";
import { AccountDeletedToast } from "./AccountDeletedToast";
import { DeleteAccountModal } from "./DeleteAccountModal";

// The real AuthProvider: the toast has to outlive the session it reports on.
function Screen() {
  const { userId, login } = useAuth();
  return (
    <>
      {userId === null
        ? <button type="button" onClick={() => void login("b@example.com", "Secret123")}>SIGN_IN</button>
        : <DeleteAccountModal onClose={() => {}} />}
      <AccountDeletedToast />
    </>
  );
}

const profile = { id: 1, email: "a@example.com", onboarding_completed: true, email_verified: true };

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  localStorage.setItem("mealbot_user_id", "1");
  vi.spyOn(api, "authFetch").mockImplementation((url) =>
    Promise.resolve(Response.json(url === "/auth/login" ? { ...profile, id: 2 } : url === "/users" ? profile : {})));
});

async function deleteIt() {
  const user = userEvent.setup();
  renderWithProviders(<Screen />);
  await user.type(await screen.findByLabelText(/current password/i), "Secret123");
  await user.click(screen.getByRole("button", { name: /delete my account/i }));
  return user;
}

describe("AccountDeletedToast", () => {
  it("says the account is gone on the screen that follows, until closed", async () => {
    vi.spyOn(api, "deleteAccount").mockResolvedValue(undefined);
    const user = await deleteIt();
    expect(await screen.findByRole("status")).toHaveTextContent("Your account has been deleted.");
    expect(screen.getByRole("button", { name: "SIGN_IN" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is not there for the next person to sign in", async () => {
    vi.spyOn(api, "deleteAccount").mockResolvedValue(undefined);
    const user = await deleteIt();
    await screen.findByRole("status");
    await user.click(screen.getByRole("button", { name: "SIGN_IN" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "SIGN_IN" })).toBeNull());
    expect(screen.queryByText("Your account has been deleted.")).toBeNull();
  });

  it("says nothing when the deletion failed", async () => {
    vi.spyOn(api, "deleteAccount").mockRejectedValue(new Error("Wrong password"));
    await deleteIt();
    expect(await screen.findByText("Wrong password")).toBeInTheDocument();
    expect(screen.queryByText("Your account has been deleted.")).toBeNull();
  });
});
