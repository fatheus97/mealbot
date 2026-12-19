import { useAuth } from "../../contexts/AuthContext";
import { useBilling } from "../../hooks/useBilling";
import { useI18n, type TranslationKey } from "../../i18n";
import { formatDate } from "../../i18n/localeFormat";
import type { BillingPlan } from "../../types";
import { InfoHint } from "../InfoHint";
import ui from "../../theme/ui.module.css";
import styles from "./SubscriptionSettings.module.css";
import { noAction, subscriptionView, type NoAction, type SubscriptionView } from "./subscriptionView";

const TONE: Record<SubscriptionView["tone"], string> = {
  good: styles.good,
  warn: styles.warn,
  plain: styles.plain,
};

const NO_ACTION: Record<NoAction, TranslationKey> = {
  demo: "settings.subscription.demo",
  comped: "settings.subscription.comped",
  notNeeded: "settings.subscription.notNeeded",
};

const PLAN: Record<BillingPlan, TranslationKey> = {
  monthly: "billing.paywall.monthly",
  annual: "billing.paywall.annual",
};

/**
 * Settings' Subscription section. The same state, sentence and button as the
 * banner (subscriptionView.ts), through the same useBilling actions: the
 * Customer Portal, or the paywall dialog with both plans. No price: what this
 * person pays (an older Price, a feedback credit) is on the Portal, not in the app.
 * Demo, comped and billing-off accounts read their state with no button, since
 * Checkout refuses a demo account and the Portal needs a Stripe customer. The
 * exception is a comped account Stripe still bills: it gets the Portal, to cancel.
 * Once a subscription has ended, its invoices stay one click away, on the Portal.
 */
export function SubscriptionSettings({ plan }: { plan: BillingPlan | null | undefined }) {
  const auth = useAuth();
  const { openPortal, openPaywall, portalPending, error } = useBilling();
  const { t, locale } = useI18n();

  const periodDate = formatDate(auth.currentPeriodEnd, locale);
  const view = subscriptionView(auth, Boolean(periodDate));

  // A refused trial is canceled too, but it never charged anything.
  const invoices = auth.hasStripeCustomer && auth.subscriptionStatus === "canceled" && !auth.trialRefused && (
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

  if (!view) {
    return (
      <div className={styles.stack}>
        <div className={`${styles.box} ${styles.good}`}>
          <p className={styles.message}>{t(NO_ACTION[noAction(auth)])}</p>
        </div>
        {invoices}
        {invoices && status}
      </div>
    );
  }

  const isManage = view.action === "portal";
  // Checkout refuses an unconfirmed address, as in the banner.
  const confirmFirst = !isManage && !auth.emailVerified;
  return (
    <div className={styles.stack}>
      <div className={`${styles.box} ${TONE[view.tone]}`}>
        <p className={styles.message}>
          {t(view.messageKey, { date: periodDate })}
          {/* As in the banner: "renews" on a trial is the FIRST charge. */}
          {view.variant === "trialing" && !view.canceling && (
            <>
              {" "}
              <InfoHint label={t("billing.banner.trialHintLabel")} text={t("billing.banner.trialHint")} />
            </>
          )}
        </p>
        {isManage && plan && <p className={styles.plan}>{t(PLAN[plan])}</p>}
      </div>
      {isManage && <p className={styles.note}>{t("settings.subscription.portalNote")}</p>}
      {confirmFirst ? (
        <p className={styles.note}>{t("settings.subscription.confirmFirst")}</p>
      ) : (
        <div>
          <button
            type="button"
            onClick={isManage ? openPortal : openPaywall}
            disabled={portalPending}
            className={view.primary ? ui.primary : ui.secondary}
          >
            {isManage && portalPending ? "…" : t(view.labelKey)}
          </button>
        </div>
      )}
      {invoices}
      {status}
    </div>
  );
}
