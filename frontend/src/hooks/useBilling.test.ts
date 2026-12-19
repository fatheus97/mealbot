import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useBilling } from "./useBilling";
import * as api from "../api";

afterEach(() => {
  vi.restoreAllMocks();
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
    await act(() => (pending === "checkoutPending" ? result.current.startCheckout() : result.current.openPortal()));
    await waitFor(() => expect(window.location.hash).toBe("#stripe"));
    // Still leaving: the button must not take a second click.
    expect(result.current[pending]).toBe(true);
    pageShow(false);
    expect(result.current[pending]).toBe(true);

    pageShow(true);
    expect(result.current[pending]).toBe(false);
  });
});
