import { useAuth } from "../../contexts/AuthContext";
import { useBilling } from "../../hooks/useBilling";
import { useI18n, type TranslationKey } from "../../i18n";
import { formatDate } from "../../i18n/localeFormat";
import { InfoHint } from "../InfoHint";
import ui from "../../theme/ui.module.css";
import styles from "./SubscriptionBanner.module.css";

type Variant = "trialing" | "active" | "past_due" | "subscribe" | "trialRefused";

// Token surfaces, so every variant follows light and dark: the paid states on
// primarySoft, the ones that need the user (a failed card, a canceled
// subscription) on accentSoft, and the plain nudge to subscribe on the surface.
const SURFACE: Record<Variant, string> = {
  trialing: ui.bannerGood,
  active: ui.bannerGood,
  past_due: ui.bannerWarn,
  subscribe: ui.bannerPlain,
  trialRefused: ui.bannerWarn,
};

export function SubscriptionBanner() {
  const { isDemo, subscriptionStatus, currentPeriodEnd, cancelAtPeriodEnd, isSubscribed, isComped, trialRefused } =
    useAuth();
  const { startCheckout, openPortal, checkoutPending, portalPending, error } = useBilling();
  const { t, locale } = useI18n();

  // Demo and comped ("friendlist") accounts get their access without a
  // subscription, so subscription billing UI is noise (and can be misleading — a
  // comped user with a stray past_due sub would otherwise see a false "update
  // your card" warning). A billing-off / admin user is entitled with status
  // "none" → nothing to show (handled by the variant below).
  if (isDemo || isComped) return null;

  let variant: Variant | null = null;
  // First, whatever the status says: the server only sets it while the refused
  // subscription is the current one, and a "trialing" read a moment before the
  // refusal must not be what this person is left looking at.
  if (trialRefused) variant = "trialRefused";
  else if (subscriptionStatus === "past_due") variant = "past_due";
  else if (subscriptionStatus === "trialing") variant = "trialing";
  else if (subscriptionStatus === "active") variant = "active";
  else if (!isSubscribed) variant = "subscribe"; // canceled / none / incomplete while billing is ON
  // isSubscribed === true && status "none" → billing off or admin/demo bypass → no banner.

  if (!variant) return null;

  const periodDate = formatDate(currentPeriodEnd, locale);

  // When canceled-but-still-active (cancel_at_period_end), the period end is when
  // access ENDS, not when it renews — say so instead of "renews". A subscription
  // can be past_due AND canceled at once (card fails, then the user cancels), in
  // which case "update your card to keep access" is wrong — access ends anyway.
  const canceling =
    cancelAtPeriodEnd &&
    (variant === "trialing" || variant === "active" || variant === "past_due");
  // A "canceled — ends {date}" message shouldn't sit on the positive green
  // surface; it takes the cautionary one, so colour matches the copy.
  const surface = canceling ? ui.bannerWarn : SURFACE[variant];

  // A WHOLE sentence per state, picked here and interpolated once. This used to
  // build the message from a stem plus a shared " — renews {date}" suffix,
  // which is untranslatable: Czech joins the clause with a comma rather than a
  // dash, and "obnovuje se" / "končí" govern the date differently, so no single
  // suffix is correct for both. An absent date is a different key, not an empty
  // suffix, for the same reason.
  let messageKey: TranslationKey;
  if (variant === "subscribe") {
    messageKey = "billing.banner.subscribe";
  } else if (variant === "trialRefused") {
    messageKey = "billing.banner.trialRefused";
  } else if (canceling) {
    // A canceled TRIAL says "trial"; a canceled subscription (active or
    // past_due) says "subscription" — past_due + canceling means access ends
    // regardless, so "update your card" would be wrong advice.
    messageKey =
      variant === "trialing"
        ? periodDate
          ? "billing.banner.trialCanceledEnds"
          : "billing.banner.trialCanceled"
        : periodDate
          ? "billing.banner.canceledEnds"
          : "billing.banner.canceled";
  } else if (variant === "past_due") {
    messageKey = "billing.banner.pastDue";
  } else if (variant === "trialing") {
    messageKey = periodDate ? "billing.banner.trialRenews" : "billing.banner.trial";
  } else {
    messageKey = periodDate ? "billing.banner.activeRenews" : "billing.banner.active";
  }
  const message = t(messageKey, { date: periodDate });

  // past_due sends the user to the Portal to fix their card; the rest either
  // subscribe (no customer yet) or manage an existing subscription.
  const isManage = variant === "active" || variant === "trialing" || variant === "past_due";
  // Wrap startCheckout so the click event isn't passed as its `plan` arg. The banner
  // is a secondary (re)subscribe entry point and defaults to monthly; the monthly/
  // annual choice lives in the paywall modal.
  const onClick = isManage ? openPortal : () => startCheckout();
  const pending = isManage ? portalPending : checkoutPending;
  const label = isManage
    ? !canceling && variant === "past_due"
      ? t("billing.banner.updatePayment")
      : t("billing.banner.manage")
    : t("billing.banner.subscribeAction");
  const primary = !canceling && (variant === "subscribe" || variant === "past_due" || variant === "trialRefused");

  return (
    <div role="status" className={`${ui.banner} ${surface}`}>
      <span>
        {message}
        {/* "Renews" on a trial is the FIRST charge, which the label does not
            say. aria-live="off": this banner is a polite live region, and the
            hint's bubble mounting inside it would be announced as a status. */}
        {variant === "trialing" && !canceling && (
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
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className={`${primary ? ui.primary : ui.secondary} ${ui.bannerAction}`}
      >
        {pending ? "…" : label}
      </button>
    </div>
  );
}
