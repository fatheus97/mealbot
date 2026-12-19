import { useCallback, useEffect, useState } from "react";
import { AlreadySubscribedError, createCheckoutSession, createPortalSession } from "../api";
import { useAuth } from "../contexts/AuthContext";
import { getI18n } from "../i18n";
import type { BillingPlan } from "../types";

/** Opens the paywall dialog (PaywallModal listens), as a 402 does in authFetch. */
const openPaywall = () => {
  window.dispatchEvent(new Event("mealbot:paywall"));
};

/**
 * Billing actions: start a Stripe Checkout or open the Customer Portal. Both
 * redirect the whole tab to Stripe on success (so `pending` is intentionally NOT
 * reset on success — the page is navigating away — only on failure, where the
 * button must become usable again).
 */
export function useBilling() {
  const { refreshProfile } = useAuth();
  const [checkoutPending, setCheckoutPending] = useState(false);
  const [portalPending, setPortalPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alreadySubscribed, setAlreadySubscribed] = useState(false);

  // Back from Stripe can restore this page from the browser's memory, exactly as
  // it was left: waiting for a redirect that has already happened, with every
  // button of the paywall disabled.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      setCheckoutPending(false);
      setPortalPending(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const startCheckout = useCallback(async (plan: BillingPlan) => {
    setError(null);
    setCheckoutPending(true);
    try {
      const url = await createCheckoutSession(plan);
      window.location.href = url;
    } catch (e) {
      if (e instanceof AlreadySubscribedError) {
        // This page is behind: the server has just caught up with Stripe.
        await refreshProfile();
        setAlreadySubscribed(true);
      } else {
        setError(e instanceof Error ? e.message : getI18n().t("error.checkout"));
      }
      setCheckoutPending(false);
    }
  }, [refreshProfile]);

  const openPortal = useCallback(async () => {
    setError(null);
    setPortalPending(true);
    try {
      const url = await createPortalSession();
      window.location.href = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : getI18n().t("error.billingPortal"));
      setPortalPending(false);
    }
  }, []);

  // Clear a stale outcome. The paywall modal is mounted for the whole session
  // (only toggles open), so a prior failed checkout's error would otherwise
  // still be showing the next time the modal reopens — reset() on open avoids it.
  const reset = useCallback(() => {
    setError(null);
    setAlreadySubscribed(false);
  }, []);

  return { startCheckout, openPortal, openPaywall, checkoutPending, portalPending, error, alreadySubscribed, reset };
}
