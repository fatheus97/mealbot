import { useEffect, useId, useRef, useState } from "react";
import { useBilling } from "../../hooks/useBilling";
import { useAuth } from "../../contexts/AuthContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useBackdropDismiss } from "../../hooks/useBackdropDismiss";
import { useI18n, type TranslationKey } from "../../i18n";
import { Trans } from "../../i18n/Trans";
import { formatDate, legalHref } from "../../i18n/localeFormat";
import { InfoHint } from "../InfoHint";
import { DialogError } from "../DialogError";
import { SCRIM } from "../../theme/tokens";
import ui from "../../theme/ui.module.css";
import styles from "./PaywallModal.module.css";
import type { BillingPlan } from "../../types";
import { SHOP, storeSubscriptions, subscriptionView, trialRunsOut } from "./subscriptionView";

// Marketing copy for the plan toggle. The authoritative amount is shown on Stripe's
// hosted checkout page; these are the sticker figures the pricing was set at (EUR,
// tax-inclusive). Annual = €35.88/yr = €2.99/mo, ~40% off monthly.
//
// The PRICE is a translation key like everything else, because its decimal
// separator is language-specific: "€4.99" in English is "4,99 €" in Czech.
const PLAN_OPTIONS: {
  plan: BillingPlan;
  label: TranslationKey;
  price: TranslationKey;
  sub: TranslationKey;
  badge?: TranslationKey;
}[] = [
  {
    plan: "monthly",
    label: "billing.paywall.monthly",
    price: "billing.paywall.monthlyPrice",
    sub: "billing.paywall.monthlySub",
  },
  {
    plan: "annual",
    label: "billing.paywall.annual",
    price: "billing.paywall.annualPrice",
    sub: "billing.paywall.annualSub",
    badge: "billing.paywall.annualBadge",
  },
];

const PERKS: TranslationKey[] = [
  "billing.paywall.perk.plan",
  "billing.paywall.perk.recipe",
  "billing.paywall.perk.scan",
  "billing.paywall.perk.repeat",
];
/** Last, and only while households are on. */
const HOUSEHOLD_PERK: TranslationKey = "billing.paywall.perk.household";

/** What the dialog offers: the trial (without a card, and that it has started, or
 *  on Checkout), a plan to follow it, a plan without one, the way to settle an
 *  unpaid subscription, or to the one they turned out to have. One from a store
 *  (SHOP) is settled and managed there, never on our Checkout or Portal. Covered
 *  by their household, there is nothing to do (null). */
const OFFER: Record<
  "covered" | "freeTrial" | "started" | "follow" | "trial" | "plan" | "unpaid" | "subscribed",
  { title: TranslationKey; body: TranslationKey; action: TranslationKey | null }
> = {
  covered: { title: "billing.paywall.titleCovered", body: "settings.subscription.household", action: null },
  freeTrial: {
    title: "billing.paywall.titleFreeTrial",
    body: "billing.paywall.bodyFreeTrial",
    action: "billing.paywall.start",
  },
  started: { title: "billing.paywall.titleStarted", body: "billing.paywall.bodyStarted", action: null },
  follow: { title: "billing.paywall.titleFollow", body: "billing.paywall.bodyFollow", action: "billing.paywall.subscribe" },
  trial: { title: "billing.paywall.titleTrial", body: "billing.paywall.body", action: "billing.paywall.start" },
  // Never promise a trial the checkout page will not show.
  plan: { title: "billing.paywall.title", body: "billing.paywall.bodyNoTrial", action: "billing.paywall.subscribe" },
  unpaid: {
    title: "settings.subscription.summary.pastDue",
    body: "billing.paywall.bodyUnpaid",
    action: "billing.banner.updatePayment",
  },
  subscribed: {
    title: "billing.paywall.titleSubscribed",
    body: "billing.paywall.bodySubscribed",
    action: "billing.banner.manage",
  },
};

/**
 * Global paywall. Opens whenever a gated (generation) call returns 402 — signaled
 * by the `mealbot:paywall` window event that authFetch dispatches — so no call
 * site has to wire it up. Mounted once at the app root.
 *
 * The shared dialog panel (token surface, so it follows light and dark), the
 * whole screen on a phone.
 */
export function PaywallModal() {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const { startTrial, startCheckout, openPortal, checkoutPending, portalPending, error, alreadySubscribed, reset } = useBilling();
  const auth = useAuth();
  const { annualBillingAvailable, trialAvailable, trialWithoutCard, householdAccessEmail, householdsEnabled } = auth;
  // An unpaid subscription still exists at Stripe: the way on is its card and
  // open invoice on the Portal, and a plan sold here would be a second one.
  const unpaid = subscriptionView(auth, false)?.variant === "unpaid";
  const bought = storeSubscriptions(auth);
  const failed = bought.find((one) => one.payment_failed);
  // Another member subscribed, or they joined, while this page was open.
  const kind = started
    ? "started"
    : householdAccessEmail
      ? "covered"
      : unpaid
        ? "unpaid"
        : // A 402 over a subscription the store is still trying to collect for.
          failed
          ? "storeFailed"
          : // Before the next one: a tap whose answer was lost finds its trial running.
            trialRunsOut(auth)
            ? "follow"
            : alreadySubscribed
              ? bought.length > 0
                ? "store"
                : "subscribed"
              : trialAvailable
                ? trialWithoutCard
                  ? "freeTrial"
                  : "trial"
                : "plan";
  const shop = SHOP[(failed ?? bought[0])?.shop ?? "apple"];
  const offer: (typeof OFFER)[keyof typeof OFFER] =
    kind === "storeFailed"
      ? { title: shop.summaryFailed, body: shop.paused, action: shop.fixPayment }
      : kind === "store"
        ? { title: "billing.paywall.titleSubscribed", body: shop.alreadyThere, action: shop.manage }
        : OFFER[kind];
  const toPortal = kind === "unpaid" || kind === "subscribed";
  const toStore = kind === "store" || kind === "storeFailed";
  const free = kind === "freeTrial";
  const selling = free || kind === "trial" || kind === "follow" || kind === "plan";
  const pending = checkoutPending || portalPending;
  const { t, locale } = useI18n();
  const isMobile = useIsMobile();
  const [plan, setPlan] = useState<BillingPlan>("monthly");
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const laterRef = useRef<HTMLButtonElement | null>(null);
  const backdrop = useBackdropDismiss(() => {
    if (!pending) setOpen(false);
  });

  useEffect(() => {
    // Clear any stale error from a previous attempt on (re)open — the modal is
    // mounted for the whole session, so useBilling's error would otherwise linger.
    const onPaywall = () => {
      reset();
      setStarted(false);
      setOpen(true);
    };
    window.addEventListener("mealbot:paywall", onPaywall);
    return () => window.removeEventListener("mealbot:paywall", onPaywall);
  }, [reset]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || pending) return;
      // An open InfoHint in the card owns this Escape. Both listeners sit in the
      // window CAPTURE phase and this one registered first, so it runs first:
      // without this check one Escape closed the whole paywall instead of the
      // hint the user was reading, and the hint never saw the key.
      if (dialogRef.current?.querySelector('[role="tooltip"]')) return;
      e.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, pending]);

  // Move focus into the dialog on open (the non-committal "Maybe later", matching
  // ConfirmDialog's focus-the-safe-choice convention) so keyboard/AT users land
  // inside the modal rather than on the now-obscured trigger behind the backdrop.
  // While a redirect is pending both buttons are disabled (a disabled control
  // reverts focus to <body>), so pin focus to the dialog container instead.
  useEffect(() => {
    if (!open) return;
    if (pending) dialogRef.current?.focus();
    else laterRef.current?.focus();
  }, [open, pending]);

  // Focus trap: wrap Tab / Shift+Tab within the dialog's focusable controls, so focus
  // never lands on the page behind the backdrop. Generalised over *all* enabled
  // controls (the plan toggle adds more than the old two), so it stays correct as the
  // control set changes. While checkout is in flight every control is disabled → no
  // focusables → pin focus to the dialog container.
  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables || focusables.length === 0) {
      e.preventDefault();
      dialogRef.current?.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  const later = (
    <button
      ref={laterRef}
      type="button"
      onClick={() => setOpen(false)}
      disabled={pending}
      className={kind === "started" ? ui.primary : ui.secondary}
    >
      {t(kind === "started" ? "billing.paywall.go" : offer.action ? "billing.paywall.later" : "restock.close")}
    </button>
  );

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={handleDialogKeyDown}
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: SCRIM,
        outline: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1200,
        // The phone sheet fills the screen, so no gap around it there.
        padding: isMobile ? 0 : "1rem",
        boxSizing: "border-box",
      }}
      {...backdrop}
    >
      <div className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}>
        {/* The hint sits BESIDE the h3, not in it: the h3 names the dialog
            (aria-labelledby), and the hint's label would join that name. Outside
            the annual-only plan group, so both layouts show it. */}
        <div className={styles.titleRow}>
          <h3 id={titleId} className={ui.dialogTitle}>
            {t(offer.title)}
          </h3>
          <InfoHint label={t("billing.paywall.allowanceHintLabel")} text={t("billing.paywall.allowanceHint")} />
        </div>
        <p className={styles.text}>
          {t(offer.body, { email: householdAccessEmail ?? "", date: formatDate(auth.currentPeriodEnd, locale) })}
        </p>

        {selling && (
          <div className={styles.perks}>
            <p>{t(free ? "billing.paywall.perksTrial" : "billing.paywall.perks")}</p>
            <ul>
              {(householdsEnabled ? [...PERKS, HOUSEHOLD_PERK] : PERKS).map((perk) => (
                <li key={perk}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                  {t(perk)}
                </li>
              ))}
            </ul>
          </div>
        )}

        {annualBillingAvailable && selling && !free && (
          <div role="group" aria-label={t("billing.paywall.planGroup")} className={styles.plans}>
            {PLAN_OPTIONS.map((opt) => (
              <button
                key={opt.plan}
                type="button"
                aria-pressed={plan === opt.plan}
                onClick={() => setPlan(opt.plan)}
                disabled={pending}
                className={styles.plan}
              >
                <span className={styles.planHead}>
                  <span className={styles.planName}>{t(opt.label)}</span>
                  {opt.badge && <span className={ui.tag}>{t(opt.badge)}</span>}
                </span>
                <span className={styles.price}>{t(opt.price)}</span>
                <span className={styles.planSub}>{t(opt.sub)}</span>
              </button>
            ))}
          </div>
        )}

        {/* On a phone the offer comes first and takes the row (board P-Paywall). */}
        <div className={`${ui.dialogActions} ${styles.actions}${isMobile ? ` ${styles.stacked}` : ""}`}>
          {!isMobile && later}
          {!offer.action ? null : toStore ? (
            <a
              href={failed ? shop.paymentUrl : shop.subscriptionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={ui.primary}
            >
              {t(offer.action)}
            </a>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (toPortal) void openPortal();
                else if (free) void startTrial().then(setStarted);
                else void startCheckout(plan);
              }}
              disabled={pending}
              className={ui.primary}
            >
              {t(pending ? "billing.paywall.starting" : offer.action)}
            </button>
          )}
          {selling && kind !== "follow" && (
            <InfoHint
              label={t("billing.paywall.trialHintLabel")}
              text={t(trialWithoutCard ? "billing.paywall.freeTrialHint" : "billing.paywall.trialHint")}
            />
          )}
          {isMobile && later}
        </div>

        {/* Under the buttons, as in every dialog: a failed checkout start
            moves nothing the user is about to click again. */}
        <DialogError message={kind === "covered" ? null : error} />

        {/* The paywall is where money starts changing hands, and it linked to
            neither legal document. Both open in a new tab so reading them does
            not abandon a checkout mid-flow.

            The hrefs are locale-derived (`legalHref`), not "/terms": the Czech
            editions are EQUALLY AUTHORITATIVE (#396), so sending a Czech user
            one click from paying to the English contract pointed them at the
            wrong binding document.

            One key with two holes rather than a prefix/label/suffix split —
            Czech puts both document names in the instrumental after
            "souhlasíte s", which no concatenation can express. */}
        {selling && (
          <p className={styles.legal}>
            <Trans
              k={free ? "billing.paywall.legalTrial" : "billing.paywall.legal"}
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
    </div>
  );
}
