import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useBilling } from "./useBilling";
import * as api from "../api";

const { refreshProfile } = vi.hoisted(() => ({ refreshProfile: vi.fn() }));
vi.mock("../contexts/AuthContext", () => ({ useAuth: () => ({ refreshProfile }) }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  refreshProfile.mockReset();
  window.location.hash = "";
});

/** The browser shows this page again, from memory (Back) or freshly loaded. */
const pageShow = (persisted: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  });

describe("coming back from Stripe with the browser's Back button", () => {
  it.each(["checkoutPending", "portalPending"] as const)("%s ends, so the buttons work again", async (pending) => {
    // Back restores the page exactly as it was left: waiting for a redirect
    // that had already happened, with every button of the paywall disabled.
    vi.spyOn(api, "createCheckoutSession").mockResolvedValue("#stripe");
    vi.spyOn(api, "createPortalSession").mockResolvedValue("#stripe");
    const { result } = renderHook(() => useBilling());
    await act(() => (pending === "checkoutPending" ? result.current.startCheckout("monthly") : result.current.openPortal()));
    await waitFor(() => expect(window.location.hash).toBe("#stripe"));
    // Still leaving: the button must not take a second click.
    expect(result.current[pending]).toBe(true);
    pageShow(false);
    expect(result.current[pending]).toBe(true);

    pageShow(true);
    expect(result.current[pending]).toBe(false);
  });
});

describe("a checkout the server refuses", () => {
  const answer = (status: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status, json: () => Promise.resolve({ detail: "No." }) }),
    );

  it("409: reads the profile again before it says they already subscribe", async () => {
    answer(409);
    let profileRead: () => void = () => {};
    refreshProfile.mockReturnValue(new Promise<void>((resolve) => (profileRead = resolve)));
    const { result } = renderHook(() => useBilling());
    act(() => void result.current.startCheckout("annual"));
    await waitFor(() => expect(refreshProfile).toHaveBeenCalledTimes(1));
    // Until the true state is here, the dialog must not offer anything.
    expect(result.current.checkoutPending).toBe(true);

    await act(async () => profileRead());
    expect(result.current).toMatchObject({ alreadySubscribed: true, checkoutPending: false, error: null });

    act(() => result.current.reset());
    expect(result.current.alreadySubscribed).toBe(false);
  });

  it("403: shows why, and reads the profile, which knows more than this page", async () => {
    answer(403);
    const { result } = renderHook(() => useBilling());
    await act(() => result.current.startCheckout("monthly"));
    expect(result.current).toMatchObject({ alreadySubscribed: false, checkoutPending: false, error: "No." });
    expect(refreshProfile).toHaveBeenCalledTimes(1);
  });

  it("502: shows why, and can be tried again", async () => {
    answer(502);
    const { result } = renderHook(() => useBilling());
    await act(() => result.current.startCheckout("monthly"));
    expect(result.current).toMatchObject({ alreadySubscribed: false, checkoutPending: false, error: "No." });
    expect(refreshProfile).not.toHaveBeenCalled();
  });
});
