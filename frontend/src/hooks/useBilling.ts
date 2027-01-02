import { useCallback, useEffect, useState } from "react";
import { AlreadySubscribedError, CheckoutRefusedError, createCheckoutSession, createPortalSession, startFreeTrial } from "../api";
import { inApp } from "../appstore/mealbotStore";
import { useAuth } from "../contexts/AuthContext";
import { getI18n } from "../i18n";
import { rememberScreen } from "../navigation/view";
import type { BillingPlan } from "../types";

/** Opens the paywall dialog (PaywallModal listens), as a 402 does in authFetch. */
const openPaywall = () => {
  window.dispatchEvent(new Event("mealbot:paywall"));
};

/** In the iPhone app: the same dialog, asking Apple for earlier purchases at once. */
const openRestore = () => {
  window.dispatchEvent(new CustomEvent("mealbot:paywall", { detail: "restore" }));
};

/**
 * Billing actions: start the free trial, a Stripe Checkout or open the Customer
 * Portal. The last two redirect the whole tab to Stripe on success (so `pending` is intentionally NOT
 * reset on success — the page is navigating away — only on failure, where the
 * button must become usable again).
 *
 * In the phone app both do nothing: App Review turns an app down for showing
 * another way to pay (3.1.1). The screens do not offer them there either; this
 * is for the button somebody adds later.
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

  const refused = useCallback(async (e: unknown) => {
    if (e instanceof AlreadySubscribedError) {
      // This page is behind: the server has just caught up with Stripe.
      await refreshProfile();
      setAlreadySubscribed(true);
    } else {
      if (e instanceof CheckoutRefusedError) await refreshProfile();
      setError(e instanceof Error ? e.message : getI18n().t("error.checkout"));
    }
    setCheckoutPending(false);
  }, [refreshProfile]);

  const startCheckout = useCallback(async (plan: BillingPlan) => {
    if (inApp()) return;
    setError(null);
    setCheckoutPending(true);
    try {
      const url = await createCheckoutSession(plan);
      rememberScreen();
      window.location.href = url;
    } catch (e) {
      await refused(e);
    }
  }, [refused]);

  /** Nothing to pay, so nobody leaves the page. True once it runs. */
  const startTrial = useCallback(async (): Promise<boolean> => {
    if (inApp()) return false;
    setError(null);
    setCheckoutPending(true);
    try {
      await startFreeTrial();
    } catch (e) {
      await refused(e);
      return false;
    }
    await refreshProfile();
    setCheckoutPending(false);
    return true;
  }, [refused, refreshProfile]);

  const openPortal = useCallback(async () => {
    if (inApp()) return;
    setError(null);
    setPortalPending(true);
    try {
      const url = await createPortalSession();
      rememberScreen();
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

  return { startTrial, startCheckout, openPortal, openPaywall, openRestore, checkoutPending, portalPending, error, alreadySubscribed, reset };
}
