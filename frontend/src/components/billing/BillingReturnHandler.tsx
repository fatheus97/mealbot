import { useEffect } from "react";
import { inApp } from "../../appstore/mealbotStore";
import { useAuth } from "../../contexts/AuthContext";
import { confirmCheckout } from "../../api";
import { returnToLeftScreen } from "../../navigation/view";

// Waits before each confirm attempt. The server answers an error when its check
// could not finish (Stripe or the database briefly down); a retry usually can.
const CONFIRM_RETRY_DELAYS_MS = [0, 1500, 4000];

/**
 * Handles the redirect back from Stripe Checkout/Portal. Checkout returns to
 * `/?billing=success&session_id=…`, the Customer Portal to `/?billing=managed`
 * (cancel / card update), and a canceled checkout to `/?billing=cancel`. We strip
 * the markers so a reload can't re-trigger, and on `success`/`managed` re-sync
 * the profile — twice, since the subscription webhook can land a beat after the
 * browser returns.
 *
 * On `success` the session id goes to the server first, which runs its
 * one-trial-per-card check right then. Without that, a card that already had a
 * trial would show "Free trial" until the webhook caught up; with it, the first
 * profile read already says the trial was refused. Renders nothing.
 */
export function BillingReturnHandler() {
  const { refreshProfile } = useAuth();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const billing = params.get("billing");
    if (billing !== "success" && billing !== "managed" && billing !== "cancel") return;
    const sessionId = params.get("session_id");

    // Remove the markers so a refresh/bookmark doesn't re-run this.
    params.delete("billing");
    params.delete("session_id");
    const qs = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash,
    );
    returnToLeftScreen();

    // `cancel` = the user backed out of Checkout; nothing changed, just clean up.
    // The phone app never sends anyone to Stripe, so there nobody comes back from it.
    if (billing === "cancel" || inApp()) return;
    // No userId gate: refreshProfile self-guards (it calls /users, which 401s and
    // bails if there's somehow no session), so we can't lose the refresh when the
    // localStorage userId hint is momentarily absent.
    //
    // No cleanup cancels this work, on purpose. The markers are already gone, so
    // a re-run of this effect (StrictMode in dev, a new refreshProfile) returns
    // early above; cancelling here would leave nothing to confirm or refresh.
    // This handler sits under the AuthProvider for the app's lifetime, so a late
    // refreshProfile has somewhere to land.
    const confirm = async (id: string) => {
      for (const delay of CONFIRM_RETRY_DELAYS_MS) {
        if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
        try {
          await confirmCheckout(id);
          return;
        } catch {
          // try again; after the last one the webhook still runs the same check
        }
      }
    };
    const confirmed = billing === "success" && sessionId ? confirm(sessionId) : Promise.resolve();
    void confirmed.then(() => refreshProfile());
    window.setTimeout(() => {
      void refreshProfile();
    }, 2500);
  }, [refreshProfile]);

  return null;
}
