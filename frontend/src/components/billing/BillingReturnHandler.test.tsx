import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { BillingReturnHandler } from "./BillingReturnHandler";

const { refreshProfile, confirmCheckout } = vi.hoisted(() => ({
  refreshProfile: vi.fn().mockResolvedValue(undefined),
  confirmCheckout: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../api", () => ({ confirmCheckout }));

vi.mock("../../contexts/AuthContext", () => ({ useAuth: vi.fn() }));
import { useAuth } from "../../contexts/AuthContext";
const mockedUseAuth = useAuth as unknown as ReturnType<typeof vi.fn>;

describe("BillingReturnHandler", () => {
  beforeEach(() => {
    refreshProfile.mockReset().mockResolvedValue(undefined);
    confirmCheckout.mockReset().mockResolvedValue(undefined);
    mockedUseAuth.mockReturnValue({ userId: 1, refreshProfile });
  });

  it("strips ?billing=success and refreshes the profile", async () => {
    window.history.replaceState({}, "", "/?billing=success&keep=1");
    render(<BillingReturnHandler />);
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
    // The marker is removed, unrelated params preserved.
    expect(window.location.search).toBe("?keep=1");
  });

  it("confirms the checkout BEFORE reading the profile, so a refused trial never shows as running", async () => {
    // The server runs its one-trial-per-card check on confirm; the profile read
    // after it is the final answer, whether or not the webhook has landed.
    const order: string[] = [];
    confirmCheckout.mockImplementation(async () => {
      order.push("confirm");
    });
    refreshProfile.mockImplementation(async () => {
      order.push("refresh");
    });
    window.history.replaceState({}, "", "/?billing=success&session_id=cs_test_abc&keep=1");
    render(<BillingReturnHandler />);
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
    expect(confirmCheckout).toHaveBeenCalledWith("cs_test_abc");
    expect(order).toEqual(["confirm", "refresh"]);
    // Both markers go; a reload must not re-run the confirm.
    expect(window.location.search).toBe("?keep=1");
  });

  it("still refreshes when the confirm fails (the webhook runs the same check)", async () => {
    confirmCheckout.mockRejectedValue(new Error("Could not confirm checkout"));
    window.history.replaceState({}, "", "/?billing=success&session_id=cs_test_abc");
    render(<BillingReturnHandler />);
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
  });

  it("does not confirm a portal return", async () => {
    window.history.replaceState({}, "", "/?billing=managed&session_id=cs_test_abc");
    render(<BillingReturnHandler />);
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
    expect(confirmCheckout).not.toHaveBeenCalled();
  });

  it("strips ?billing=managed (portal return) and refreshes the profile", async () => {
    window.history.replaceState({}, "", "/?billing=managed");
    render(<BillingReturnHandler />);
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
    expect(window.location.search).toBe("");
  });

  it("strips ?billing=cancel without refreshing", async () => {
    window.history.replaceState({}, "", "/?billing=cancel");
    render(<BillingReturnHandler />);
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(refreshProfile).not.toHaveBeenCalled();
  });

  it("does nothing without the billing marker", () => {
    window.history.replaceState({}, "", "/");
    render(<BillingReturnHandler />);
    expect(refreshProfile).not.toHaveBeenCalled();
  });
});
