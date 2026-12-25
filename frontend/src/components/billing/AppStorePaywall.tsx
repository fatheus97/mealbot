import { useEffect, useRef, useState, type ReactNode } from "react";
import { manageAtApple, storeAvailable, thisShop } from "../../appstore/mealbotStore";
import { useAuth } from "../../contexts/AuthContext";
import { useAppStore } from "../../hooks/useAppStore";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useI18n } from "../../i18n";
import { Trans } from "../../i18n/Trans";
import { legalHref } from "../../i18n/localeFormat";
import ui from "../../theme/ui.module.css";
import { trapTab } from "../../utils/focusTrap";
import { DialogError } from "../DialogError";
import { ModalShell } from "../ModalShell";
import styles from "./PaywallModal.module.css";
import { SHOP, hasLiveSubscription, storeSubscriptions } from "./subscriptionView";

/**
 * The paywall inside our phone apps, in place of PaywallModal (App.tsx picks).
 * The subscription is the store's here: its products, its prices, its sheet. Nothing
 * on it may lead to paying anywhere else (App Review Guidelines 3.1.1 and 3.1.3, and
 * Google Play's payments policy), so a subscription from the web or from the other
 * store is told about in words, without a link.
 *
 * Keyed by the account, so a question or an error never outlives a sign-out.
 */
export function AppStorePaywall() {
  const { userId } = useAuth();
  return <AppStoreDialog key={userId ?? "anon"} />;
}

function AppStoreDialog() {
  const store = useAppStore();
  const { open, busy, products, error, question } = store;
  const auth = useAuth();
  const { t, locale } = useI18n();
  const isMobile = useIsMobile();
  const [chosen, setChosen] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const shop = thisShop();
  const text = SHOP[shop];
  const bought = storeSubscriptions(auth);
  const own = bought.find((s) => s.shop === shop);
  // Access they have only through somebody else in their household.
  const coveredBy = bought.length > 0 || hasLiveSubscription(auth) ? null : auth.householdAccessEmail;
  const kind =
    question !== null
      ? "question"
      : auth.isSubscribed
        ? "active"
        : own?.payment_failed
          ? "storeFailed"
          : auth.subscriptionStatus === "unpaid"
            ? "webFailed"
            : store.waiting
              ? "waiting"
              : store.unsettled
                ? "unsettled"
                : products === null
                  ? "loading"
                  : products.length > 0
                    ? "selling"
                    : "unavailable";

  // The button that commits to nothing. It is in every state, so a state that
  // replaces the button in focus does not drop the focus out of the dialog.
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open, kind]);

  if (!open) return null;

  const product = products?.find((p) => p.id === chosen) ?? products?.[0];
  const canRestore = storeAvailable() && (kind === "selling" || kind === "unavailable");

  const TITLE: Record<typeof kind, string> = {
    question: t("billing.app.moveTitle"),
    active: t(coveredBy ? "billing.paywall.titleCovered" : "billing.app.activeTitle"),
    storeFailed: t(text.summaryFailed),
    webFailed: t("settings.subscription.summary.pastDue"),
    waiting: t("billing.app.waitingTitle"),
    unsettled: t("billing.app.title"),
    loading: t("billing.app.title"),
    selling: t("billing.app.title"),
    unavailable: t("billing.app.title"),
  };
  const BODY: Record<typeof kind, string> = {
    question: question ?? "",
    active:
      bought.length > 0
        ? t(SHOP[(own ?? bought[0]).shop].note)
        : hasLiveSubscription(auth)
          ? t("billing.app.webManaged")
          : coveredBy
            ? t("settings.subscription.household", { email: coveredBy })
            : t("settings.subscription.notNeeded"),
    storeFailed: t(text.paused),
    webFailed: t("billing.app.webManaged"),
    waiting: t("billing.app.waitingBody"),
    unsettled: t(text.unsettled),
    loading: t("settings.loading"),
    selling: t("billing.app.body"),
    unavailable: t("billing.app.unavailable"),
  };

  let primary: ReactNode = null;
  if (kind === "question") {
    primary = (
      <button type="button" onClick={() => void store.move()} disabled={busy} className={ui.primary}>
        {t(busy ? "billing.paywall.starting" : "billing.app.move")}
      </button>
    );
  } else if (kind === "unsettled") {
    primary = (
      <button type="button" onClick={() => void store.retry()} disabled={busy} className={ui.primary}>
        {t(busy ? "billing.paywall.starting" : "plans.retry")}
      </button>
    );
  } else if (kind === "selling" && product) {
    primary = (
      <button type="button" onClick={() => void store.buy(product.id)} disabled={busy} className={ui.primary}>
        {t(busy ? "billing.paywall.starting" : "billing.paywall.subscribe")}
      </button>
    );
  } else if (kind === "active" && own) {
    primary = (
      <a
        href={text.subscriptionsUrl}
        onClick={shop === "apple" ? manageAtApple : undefined}
        target="_blank"
        rel="noopener noreferrer"
        className={ui.secondary}
      >
        {t(text.manage)}
      </a>
    );
  } else if (kind === "storeFailed") {
    primary = (
      <a href={text.paymentUrl} target="_blank" rel="noopener noreferrer" className={ui.primary}>
        {t(text.fixPayment)}
      </a>
    );
  }

  return (
    <ModalShell onClose={store.close} ariaLabel={TITLE[kind]} zIndex={1200}>
      <div className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog} onKeyDown={trapTab}>
        <h3 className={ui.dialogTitle}>{TITLE[kind]}</h3>
        <p aria-live="polite" className={styles.text}>
          {BODY[kind]}
        </p>

        {kind === "selling" && products && (
          <>
            <div role="group" aria-label={t("billing.paywall.planGroup")} className={styles.plans}>
              {products.map((p) => {
                const monthly = p.period.unit === "month";
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={p === product}
                    onClick={() => setChosen(p.id)}
                    disabled={busy}
                    className={styles.plan}
                  >
                    <span className={styles.planName}>
                      {t(monthly ? "billing.paywall.monthly" : "billing.paywall.annual")}
                    </span>
                    <span className={styles.price}>{p.price}</span>
                    <span className={styles.planSub}>
                      {t(monthly ? "billing.paywall.monthlySub" : "billing.app.perYear")}
                    </span>
                  </button>
                );
              })}
            </div>
            {/* Said before the purchase, not behind a hint (App Review Guideline 3.1.2(c)). */}
            <p className={styles.planSub}>{t("billing.app.allowance")}</p>
            <p className={styles.planSub}>{t(text.terms)}</p>
          </>
        )}

        {/* On a phone the main button comes first and takes the row, as on the website. */}
        <div className={`${ui.dialogActions} ${styles.actions}${isMobile ? ` ${styles.mainFirst}` : ""}`}>
          {isMobile && primary}
          {canRestore && (
            <button type="button" onClick={() => void store.restore()} disabled={busy} className={ui.secondary}>
              {t("billing.app.restore")}
            </button>
          )}
          {kind === "question" ? (
            <button ref={closeRef} type="button" onClick={store.keep} disabled={busy} className={ui.secondary}>
              {t("confirm.cancel")}
            </button>
          ) : (
            // Never disabled: what is under way finishes without the dialog.
            <button ref={closeRef} type="button" onClick={store.close} className={ui.secondary}>
              {t(kind === "selling" ? "billing.paywall.later" : "restock.close")}
            </button>
          )}
          {!isMobile && primary}
        </div>

        <DialogError message={error} />

        {kind === "selling" && (
          <p className={styles.legal}>
            <Trans
              k="billing.paywall.legal"
              nodes={{
                terms: (
                  <a href={legalHref(locale, "terms")} target="_blank" rel="noopener noreferrer">
                    {t("auth.acceptTerms.termsLink")}
                  </a>
                ),
                privacy: (
                  <a href={legalHref(locale, "privacy")} target="_blank" rel="noopener noreferrer">
                    {t("auth.acceptTerms.privacyLink")}
                  </a>
                ),
              }}
            />
          </p>
        )}
      </div>
    </ModalShell>
  );
}
