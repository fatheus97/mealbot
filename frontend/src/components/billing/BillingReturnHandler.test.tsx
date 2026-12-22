import { describe, it, expect, vi, beforeEach } from "vitest";
import { StrictMode } from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useBilling } from "../../hooks/useBilling";
import { BillingReturnHandler } from "./BillingReturnHandler";

const { refreshProfile, confirmCheckout } = vi.hoisted(() => ({
  refreshProfile: vi.fn().mockResolvedValue(undefined),
  confirmCheckout: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../api", () => ({
  confirmCheckout,
  createCheckoutSession: vi.fn().mockResolvedValue("#stripe"),
  createPortalSession: vi.fn().mockResolvedValue("#stripe"),
}));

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

  it("retries a failed confirm, then reads the profile it decided", async () => {
    // The server says 502 while Stripe is briefly down; giving up there would
    // leave a refused trial showing as "Free trial" until a reload.
    vi.useFakeTimers();
    try {
      confirmCheckout
        .mockRejectedValueOnce(new Error("Could not confirm checkout"))
        .mockResolvedValueOnce(undefined);
      window.history.replaceState({}, "", "/?billing=success&session_id=cs_test_abc");
      render(<BillingReturnHandler />);
      await vi.advanceTimersByTimeAsync(2000); // past the first retry's wait
      expect(confirmCheckout).toHaveBeenCalledTimes(2);
      expect(refreshProfile).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("confirms once and still refreshes under StrictMode's effect re-run", async () => {
    // Dev StrictMode runs the effect, its cleanup, then the effect again. The
    // second run finds the markers gone, so a cleanup that cancelled the first
    // run's work would leave no confirm and no refresh at all.
    window.history.replaceState({}, "", "/?billing=success&session_id=cs_test_abc");
    render(
      <StrictMode>
        <BillingReturnHandler />
      </StrictMode>,
    );
    await waitFor(() => expect(refreshProfile).toHaveBeenCalled());
    expect(confirmCheckout).toHaveBeenCalledTimes(1);
    expect(confirmCheckout).toHaveBeenCalledWith("cs_test_abc");
  });

  it("still refreshes when every confirm fails (the webhook runs the same check)", async () => {
    vi.useFakeTimers();
    try {
      confirmCheckout.mockRejectedValue(new Error("Could not confirm checkout"));
      window.history.replaceState({}, "", "/?billing=success&session_id=cs_test_abc");
      render(<BillingReturnHandler />);
      await vi.advanceTimersByTimeAsync(10_000); // past every retry
      expect(confirmCheckout).toHaveBeenCalledTimes(3);
      expect(refreshProfile).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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

  it.each([
    ["success", "startCheckout", "/app/fridge/scan"],
    ["cancel", "startCheckout", "/app/new"],
    ["managed", "openPortal", "/app/settings"],
  ] as const)("%s: comes back to the screen they left, once", async (billing, leave, left) => {
    window.history.replaceState({}, "", left);
    const { result } = renderHook(() => useBilling());
    await act(() => result.current[leave]("monthly"));
    window.history.replaceState({}, "", `/app?billing=${billing}`);
    render(<BillingReturnHandler />).unmount();
    expect(window.location.pathname + window.location.search).toBe(left);

    window.history.replaceState({}, "", `/app?billing=${billing}`);
    render(<BillingReturnHandler />);
    expect(window.location.pathname).toBe("/app");
  });

  it("does nothing without the billing marker", () => {
    window.history.replaceState({}, "", "/");
    render(<BillingReturnHandler />);
    expect(refreshProfile).not.toHaveBeenCalled();
  });
});
