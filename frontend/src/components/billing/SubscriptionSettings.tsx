import { inApp, manageAtApple } from "../../appstore/mealbotStore";
import { useAuth } from "../../contexts/AuthContext";
import { useBilling } from "../../hooks/useBilling";
import { useI18n, type TranslationKey } from "../../i18n";
import { formatDate } from "../../i18n/localeFormat";
import type { AppleSubscription, BillingPlan } from "../../types";
import { InfoHint } from "../InfoHint";
import ui from "../../theme/ui.module.css";
import styles from "./SubscriptionSettings.module.css";
import {
  APPLE_PAYMENT_URL,
  APPLE_SUBSCRIPTIONS_URL,
  isManaged,
  noAction,
  subscriptionView,
  type NoAction,
  type SubscriptionView,
} from "./subscriptionView";

const TONE: Record<SubscriptionView["tone"], string> = {
  good: styles.good,
  warn: styles.warn,
  plain: styles.plain,
};

const NO_ACTION: Record<NoAction, TranslationKey> = {
  demo: "settings.subscription.demo",
  comped: "settings.subscription.comped",
  household: "settings.subscription.household",
  notNeeded: "settings.subscription.notNeeded",
};

const PLAN: Record<BillingPlan, TranslationKey> = {
  monthly: "billing.paywall.monthly",
  annual: "billing.paywall.annual",
};

/** A subscription bought in the iPhone app. Only Apple can change or cancel it,
 *  so there is a link to the customer's Apple account and no button of ours. */
function AppStoreSubscription({ apple }: { apple: AppleSubscription }) {
  const { isComped, householdAccessEmail, householdAccessLasts } = useAuth();
  const { t, locale } = useI18n();
  const message: TranslationKey = apple.payment_failed
    ? "settings.subscription.apple.failed"
    : !apple.will_renew
      ? "settings.subscription.apple.ends"
      : isComped
        ? "settings.subscription.apple.comped"
        : "settings.subscription.apple.renews";
  return (
    <>
      <div className={`${styles.box} ${apple.will_renew && !apple.payment_failed && !isComped ? styles.good : styles.warn}`}>
        <p className={styles.message}>{t(message, { date: formatDate(apple.expires_at, locale) })}</p>
        {apple.plan && <p className={styles.plan}>{t(PLAN[apple.plan])}</p>}
      </div>
      {householdAccessEmail && householdAccessLasts && apple.will_renew && !isComped && (
        <p className={styles.note}>{t("billing.household.both", { email: householdAccessEmail })}</p>
      )}
      <p className={styles.note}>{t("settings.subscription.apple.note")}</p>
      <div>
        <a
          href={apple.payment_failed ? APPLE_PAYMENT_URL : APPLE_SUBSCRIPTIONS_URL}
          onClick={apple.payment_failed ? undefined : manageAtApple}
          target="_blank"
          rel="noopener noreferrer"
          className={apple.payment_failed ? ui.primary : ui.secondary}
        >
          {t(apple.payment_failed ? "settings.subscription.apple.fixPayment" : "settings.subscription.apple.manage")}
        </a>
      </div>
    </>
  );
}

/**
 * Settings' Subscription section. The same state, sentence and button as the
 * banner (subscriptionView.ts), through the same useBilling actions: the
 * Customer Portal, or the paywall dialog with both plans. No price: what this
 * person pays (an older Price, a feedback credit) is on the Portal, not in the app.
 * Demo, comped, covered (by another member of the household) and billing-off
 * accounts read their state with no button, since Checkout refuses the demo and
 * the covered ones and the Portal needs a Stripe customer. The
 * exception is a comped account Stripe still bills: it gets the Portal, to cancel.
 * Once a subscription has ended, its invoices stay one click away, on the Portal.
 * One bought through the App Store is shown on its own, also beside a Stripe one:
 * then both are charging, and the customer has to cancel one of them.
 * In the iPhone app nothing here opens Stripe: one from the web is told about in
 * words only, and the one to buy is Apple's.
 */
export function SubscriptionSettings({ plan }: { plan: BillingPlan | null | undefined }) {
  const auth = useAuth();
  const { openPortal, openPaywall, openRestore, portalPending, error } = useBilling();
  const { t, locale } = useI18n();

  const periodDate = formatDate(auth.currentPeriodEnd, locale);
  const view = subscriptionView(auth, Boolean(periodDate));

  // A refused trial is canceled too, but it never charged anything.
  const invoices = !inApp() && auth.hasStripeCustomer && auth.subscriptionStatus === "canceled" && !auth.trialRefused && (
    <div>
      <button type="button" onClick={openPortal} disabled={portalPending} className={ui.secondary}>
        {portalPending ? "…" : t("settings.subscription.invoices")}
      </button>
    </div>
  );
  const status = (
    <div className={styles.status}>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );

  const apple = auth.appleSubscription && <AppStoreSubscription apple={auth.appleSubscription} />;
  // The member whose access covers this account; only the texts that name them use it.
  const email = auth.householdAccessEmail ?? "";

  if (!view) {
    return (
      <div className={styles.stack}>
        {apple || (
          <div className={`${styles.box} ${styles.good}`}>
            <p className={styles.message}>{t(NO_ACTION[noAction(auth)], { email })}</p>
          </div>
        )}
        {invoices}
        {invoices && status}
      </div>
    );
  }

  const isManage = isManaged(view);
  // Checkout refuses an unconfirmed address, as in the banner.
  const confirmFirst = !isManage && !auth.emailVerified;
  return (
    <div className={styles.stack}>
      <div className={`${styles.box} ${TONE[view.tone]}`}>
        <p className={styles.message}>
          {t(view.messageKey, { date: periodDate, email })}
          {/* As in the banner: "renews" on a trial is the FIRST charge. */}
          {view.variant === "trialing" && !view.canceling && view.action && (
            <>
              {" "}
              <InfoHint label={t("billing.banner.trialHintLabel")} text={t("billing.banner.trialHint")} />
            </>
          )}
        </p>
        {isManage && plan && <p className={styles.plan}>{t(PLAN[plan])}</p>}
      </div>
      {view.both && <p className={styles.note}>{t("billing.household.both", { email })}</p>}
      {isManage && (
        <p className={styles.note}>{t(inApp() ? "billing.app.webManaged" : "settings.subscription.portalNote")}</p>
      )}
      {confirmFirst ? (
        <p className={styles.note}>{t("settings.subscription.confirmFirst")}</p>
      ) : view.action && (
        <div>
          <button
            type="button"
            onClick={isManage ? openPortal : view.action === "restore" ? openRestore : openPaywall}
            disabled={portalPending}
            className={view.primary ? ui.primary : ui.secondary}
          >
            {isManage && portalPending ? "…" : t(view.labelKey)}
          </button>
        </div>
      )}
      {apple}
      {invoices}
      {status}
    </div>
  );
}
