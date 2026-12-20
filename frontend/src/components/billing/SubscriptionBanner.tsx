import { useAuth } from "../../contexts/AuthContext";
import { useBilling } from "../../hooks/useBilling";
import { useI18n } from "../../i18n";
import { formatDate } from "../../i18n/localeFormat";
import { InfoHint } from "../InfoHint";
import ui from "../../theme/ui.module.css";
import styles from "./SubscriptionBanner.module.css";
import { isManaged, subscriptionView, type SubscriptionView } from "./subscriptionView";

// Token surfaces, so every variant follows light and dark: the paid states on
// primarySoft, the ones that need the user (a failed card, a canceled
// subscription) on accentSoft, and the plain nudge to subscribe on the surface.
const SURFACE: Record<SubscriptionView["tone"], string> = {
  good: ui.bannerGood,
  warn: ui.bannerWarn,
  plain: ui.bannerPlain,
};

export function SubscriptionBanner() {
  const auth = useAuth();
  const { openPortal, openPaywall, portalPending, error } = useBilling();
  const { t, locale } = useI18n();

  const periodDate = formatDate(auth.currentPeriodEnd, locale);
  // The state, its sentence and its button, shared with Settings' Subscription
  // section (subscriptionView.ts). null: demo, comped with nothing still
  // billing, billing off or bypass.
  const view = subscriptionView(auth, Boolean(periodDate));
  if (!view) return null;
  // Checkout refuses an unconfirmed address, and EmailVerificationBanner is
  // already asking for that step: one thing at a time.
  if (!auth.emailVerified && !isManaged(view)) return null;
  // In the iPhone app with nothing to sell: a banner on every screen would only
  // nag. Settings and the dialog say it.
  if (!isManaged(view) && view.action !== "paywall") return null;

  const message = t(view.messageKey, { date: periodDate });

  return (
    <div role="status" className={`${ui.banner} ${SURFACE[view.tone]}`}>
      <span>
        {message}
        {/* "Renews" on a trial is the FIRST charge, which the label does not
            say. aria-live="off": this banner is a polite live region, and the
            hint's bubble mounting inside it would be announced as a status. */}
        {view.variant === "trialing" && !view.canceling && view.action && (
          <>
            {" "}
            <span aria-live="off">
              <InfoHint label={t("billing.banner.trialHintLabel")} text={t("billing.banner.trialHint")} />
            </span>
          </>
        )}
        {error && (
          <span role="alert" className={styles.error}>
            {error}
          </span>
        )}
      </span>
      {view.action && (
        <button
          type="button"
          onClick={view.action === "portal" ? openPortal : openPaywall}
          disabled={portalPending}
          className={`${view.primary ? ui.primary : ui.secondary} ${ui.bannerAction}`}
        >
          {portalPending ? "…" : t(view.labelKey)}
        </button>
      )}
    </div>
  );
}
