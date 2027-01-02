import { useAuth } from "../../contexts/AuthContext";
import { useI18n, type TranslationKey } from "../../i18n";
import { formatDate } from "../../i18n/localeFormat";
import { useTodayISO } from "../../hooks/useTodayISO";
import { inApp, storeAvailable } from "../../appstore/mealbotStore";
import type { BillingPlan, StoreSubscription } from "../../types";
import { parseISODateLocal, toISODate } from "../../utils/planDates";

/**
 * What the subscription banner and Settings' Subscription section both show,
 * worked out ONCE from the profile's billing fields. Both screens offer the
 * same button for the same state, so which billing endpoint a state calls
 * lives here and nowhere else.
 */

/** "comped": free access, but a subscription of theirs still bills. */
export type Variant = "trialing" | "active" | "past_due" | "unpaid" | "subscribe" | "trialRefused" | "comped";

/** The profile's billing fields, as AuthContext mirrors them. */
export interface BillingFields {
  isComped: boolean;
  trialRefused: boolean;
  /** Checkout would start the free trial for this account (the server's word). */
  trialAvailable: boolean;
  /** It starts with one tap and without a card. */
  trialWithoutCard: boolean;
  subscriptionStatus: string;
  isSubscribed: boolean;
  cancelAtPeriodEnd: boolean;
  hasStripeCustomer: boolean;
  appleSubscription: StoreSubscription | null;
  googleSubscription: StoreSubscription | null;
  /** What this account may buy in the phone's store. Only our apps read it. */
  storeProductIds?: string[];
  /** Another member of the household whose access covers this account too. */
  householdAccessEmail: string | null;
  /** Such access goes on past the current period, so one's own is not needed. */
  householdAccessLasts: boolean;
}

export type Shop = "apple" | "google";

/** Where the customer manages what a store charges them for, since we cannot, and
 *  the texts that name it. */
export const SHOP = {
  apple: {
    subscriptionsUrl: "https://apps.apple.com/account/subscriptions",
    paymentUrl: "https://apps.apple.com/account/billing",
    renews: "settings.subscription.apple.renews",
    ends: "settings.subscription.apple.ends",
    failed: "settings.subscription.apple.failed",
    comped: "settings.subscription.apple.comped",
    note: "settings.subscription.apple.note",
    manage: "settings.subscription.apple.manage",
    fixPayment: "settings.subscription.apple.fixPayment",
    summaryRenews: "settings.subscription.summary.appleRenews",
    summaryEnds: "settings.subscription.summary.appleEnds",
    summaryFailed: "settings.subscription.summary.appleFailed",
    alreadyThere: "billing.paywall.bodyApple",
    paused: "billing.paywall.bodyAppleFailed",
    // In the store's own app.
    terms: "billing.app.apple.renewal",
    nothingFound: "billing.app.apple.nothingFound",
    purchaseFailed: "billing.app.apple.purchaseFailed",
    unreachable: "billing.app.apple.storeUnreachable",
    unsettled: "billing.app.apple.unsettledBody",
  },
  google: {
    subscriptionsUrl: "https://play.google.com/store/account/subscriptions",
    // Google has the way to fix a payment on the same page.
    paymentUrl: "https://play.google.com/store/account/subscriptions",
    renews: "settings.subscription.google.renews",
    ends: "settings.subscription.google.ends",
    failed: "settings.subscription.google.failed",
    comped: "settings.subscription.google.comped",
    note: "settings.subscription.google.note",
    manage: "settings.subscription.google.manage",
    fixPayment: "settings.subscription.google.fixPayment",
    summaryRenews: "settings.subscription.summary.googleRenews",
    summaryEnds: "settings.subscription.summary.googleEnds",
    summaryFailed: "settings.subscription.summary.googleFailed",
    alreadyThere: "billing.paywall.bodyGoogle",
    paused: "billing.paywall.bodyGoogleFailed",
    terms: "billing.app.google.renewal",
    nothingFound: "billing.app.google.nothingFound",
    purchaseFailed: "billing.app.google.purchaseFailed",
    unreachable: "billing.app.google.storeUnreachable",
    unsettled: "billing.app.google.unsettledBody",
  },
} as const satisfies Record<Shop, Record<string, string>>;

/** What the stores charge this account for. Two when somebody bought it twice. */
export function storeSubscriptions(
  f: Pick<BillingFields, "appleSubscription" | "googleSubscription">,
): (StoreSubscription & { shop: Shop })[] {
  return [
    ...(f.appleSubscription ? [{ ...f.appleSubscription, shop: "apple" as const }] : []),
    ...(f.googleSubscription ? [{ ...f.googleSubscription, shop: "google" as const }] : []),
  ];
}

/** Statuses Stripe still charges on: a renewal, a trial's first payment, or
 *  the retries of a failed card. */
const BILLING_STATUSES = new Set(["trialing", "active", "past_due"]);

/** A subscription of theirs still exists at Stripe, whether or not it gives
 *  access: deleting the account cancels it. Free access and admins are entitled
 *  without one. */
export function hasLiveSubscription(
  f: Pick<BillingFields, "hasStripeCustomer" | "trialRefused" | "subscriptionStatus">,
): boolean {
  return (
    f.hasStripeCustomer &&
    !f.trialRefused &&
    (BILLING_STATUSES.has(f.subscriptionStatus) || f.subscriptionStatus === "unpaid")
  );
}

/** In a free trial that ends by itself: started without a card, or cancelled.
 *  A subscription can follow it, and charges only once it is over. */
export const trialRunsOut = (
  f: Pick<BillingFields, "subscriptionStatus" | "cancelAtPeriodEnd" | "trialRefused">,
): boolean => f.subscriptionStatus === "trialing" && f.cancelAtPeriodEnd && !f.trialRefused;

/** Why an account gets no subscription action (subscriptionView returned
 *  null). The Settings section and its summary row both read this, so the
 *  two cannot disagree on which sentence an account sees. A comped account
 *  only gets here with nothing left to charge (see subscriptionView), so its
 *  "nothing to pay" holds. */
export type NoAction = "comped" | "household" | "notNeeded";
export function noAction(f: Pick<BillingFields, "isComped" | "householdAccessEmail">): NoAction {
  return f.isComped ? "comped" : f.householdAccessEmail ? "household" : "notNeeded";
}

const NO_ACTION_SUMMARY: Record<NoAction, TranslationKey> = {
  comped: "settings.subscription.summary.comped",
  household: "settings.subscription.summary.household",
  notNeeded: "settings.subscription.summary.notNeeded",
};

export interface SubscriptionView {
  variant: Variant;
  /** Canceled but running until the period ends: that date ENDS access. */
  canceling: boolean;
  /** The whole sentence for this state; `{date}` is the period end, `{email}`
   *  the household member whose access covers them. */
  messageKey: TranslationKey;
  /** It renews although another member's access covers them and goes on: say that
   *  one subscription is enough ("billing.household.both"). */
  both: boolean;
  /** The button: the Stripe Customer Portal, or the paywall dialog, which offers
   *  both plans (and explains the trial) before Checkout. In our phone apps never
   *  the Portal: the dialog, the same one asking the store for earlier purchases,
   *  or no button (null). */
  action: "portal" | "paywall" | "restore" | null;
  labelKey: TranslationKey;
  /** The button needs the user (subscribe, fix a card): primary look. */
  primary: boolean;
  /** good: paid states; warn: needs the user; plain: the nudge to subscribe. */
  tone: "good" | "warn" | "plain";
}

const TONE: Record<Variant, SubscriptionView["tone"]> = {
  trialing: "good",
  active: "good",
  past_due: "warn",
  unpaid: "warn",
  subscribe: "plain",
  trialRefused: "warn",
  comped: "warn",
};

/** A subscription of theirs is on Stripe, or nothing is: then the button sells. */
export const isManaged = (view: SubscriptionView) =>
  view.variant !== "subscribe" && view.variant !== "trialRefused";

export function subscriptionView(f: BillingFields, hasDate: boolean): SubscriptionView | null {
  const view = webView(f, hasDate);
  return view && inApp() ? appView(view, f) : view;
}

/**
 * The same state inside our phone apps, where nothing may lead to Stripe (App
 * Review Guidelines 3.1.1). What is managed on the web keeps its sentence and
 * loses its button; a new subscription is the store's, or cannot be had right now.
 */
function appView(view: SubscriptionView, f: BillingFields): SubscriptionView {
  if (isManaged(view)) {
    const failed = !view.canceling && (view.variant === "past_due" || view.variant === "unpaid");
    return {
      ...view,
      action: null,
      messageKey:
        view.variant === "comped"
          ? "billing.app.compedBilled"
          : failed
            ? "billing.app.webFailed"
            : view.messageKey,
    };
  }
  const sellable = storeAvailable() && Boolean(f.storeProductIds?.length);
  return {
    ...view,
    // Not "trialRefused": the app has no trial to refuse.
    variant: "subscribe",
    messageKey: sellable ? "billing.banner.subscribe" : "billing.app.unavailable",
    action: sellable ? "paywall" : storeAvailable() ? "restore" : null,
    labelKey: sellable ? "billing.banner.subscribeAction" : "billing.app.restore",
    primary: sellable,
    tone: TONE.subscribe,
  };
}

/**
 * null when there is no subscription to show: comped ("friendlist")
 * accounts get their access without one, one from a store is the store's,
 * and an entitled user with status "none" is covered by their household, or it is
 * billing-off or an admin bypass.
 * `hasDate`: the period end is known.
 */
function webView(f: BillingFields, hasDate: boolean): SubscriptionView | null {
  // Checkout would start a second subscription beside the store's, and the Portal
  // knows nothing of it. One that Stripe still has keeps its button.
  if (storeSubscriptions(f).length > 0 && !hasLiveSubscription(f)) return null;
  if (f.isComped) {
    // Granting free access stops the renewal (admin.py), so this is for one that
    // bills all the same: granted before that, or restarted on Stripe's page since.
    // The Portal is the only way to cancel it, so that one state gets a button. It
    // is not the paying user's past_due "update your card"
    // warning (false here, access is free): one sentence for every billing
    // status. Anything else stays hidden: already canceling (nothing more to
    // charge), a refused trial (canceled server-side), or a status with no
    // Stripe customer behind it, which nothing can charge and the Portal
    // would refuse.
    const billed =
      f.hasStripeCustomer && !f.trialRefused && !f.cancelAtPeriodEnd && BILLING_STATUSES.has(f.subscriptionStatus);
    return billed
      ? {
          variant: "comped",
          canceling: false,
          messageKey: "billing.banner.compedBilled",
          both: false,
          action: "portal",
          labelKey: "billing.banner.manage",
          primary: true,
          tone: TONE.comped,
        }
      : null;
  }

  let variant: Variant | null = null;
  // First, whatever the status says: the server only sets it while the refused
  // subscription is the current one, and a "trialing" read a moment before the
  // refusal must not be what this person is left looking at.
  if (f.trialRefused) variant = "trialRefused";
  else if (f.subscriptionStatus === "past_due") variant = "past_due";
  else if (f.subscriptionStatus === "trialing") variant = "trialing";
  else if (f.subscriptionStatus === "active") variant = "active";
  // Stripe has stopped retrying the card: access is paused, but the subscription
  // waits for its open invoice. Checkout would start a second one beside it.
  else if (f.subscriptionStatus === "unpaid") variant = "unpaid";
  else if (!f.isSubscribed) variant = "subscribe"; // canceled / none / incomplete while billing is ON
  // isSubscribed === true && status "none" → the household's, billing off or
  // admin bypass.
  if (!variant) return null;
  const covered = Boolean(f.householdAccessEmail);
  // Nothing to sell to them, so the refusal is no news either.
  if (covered && variant === "trialRefused") return null;

  // When canceled-but-still-active (cancel_at_period_end), the period end is when
  // access ENDS, not when it renews. A subscription can be past_due AND canceled
  // at once (card fails, then the user cancels), in which case "update your card
  // to keep access" is wrong — access ends anyway.
  const canceling =
    f.cancelAtPeriodEnd && (variant === "trialing" || variant === "active" || variant === "past_due");

  // A WHOLE sentence per state, interpolated once: Czech joins the clause with a
  // comma rather than a dash, and "obnovuje se" / "končí" govern the date
  // differently, so no shared suffix is correct for both. An absent date is a
  // different key, not an empty suffix, for the same reason.
  let messageKey: TranslationKey;
  if (variant === "subscribe") {
    messageKey = !f.trialAvailable
      ? "billing.banner.subscribe"
      : f.trialWithoutCard
        ? "billing.banner.tryFreeNoCard"
        : "billing.banner.tryFree";
  } else if (variant === "trialRefused") {
    messageKey = "billing.banner.trialRefused";
  } else if (canceling) {
    messageKey =
      variant === "trialing"
        ? hasDate
          ? "billing.banner.trialRunsOutOn"
          : "billing.banner.trialRunsOut"
        : hasDate
          ? "billing.banner.canceledEnds"
          : "billing.banner.canceled";
  } else if (covered && (variant === "past_due" || variant === "unpaid")) {
    // Neither "to keep access" nor "paused" is true of them.
    messageKey = "billing.banner.failedCovered";
  } else if (variant === "past_due") {
    messageKey = "billing.banner.pastDue";
  } else if (variant === "unpaid") {
    messageKey = "billing.banner.unpaid";
  } else if (variant === "trialing") {
    messageKey = hasDate ? "billing.banner.trialRenews" : "billing.banner.trial";
  } else {
    messageKey = hasDate ? "billing.banner.activeRenews" : "billing.banner.active";
  }

  // past_due and unpaid go to the Portal to fix the card; the rest either subscribe
  // (through the paywall dialog, where the plan is chosen) or manage an existing
  // subscription.
  const isFixCard = variant === "past_due" || variant === "unpaid";
  const isManage = variant === "active" || variant === "trialing" || isFixCard;
  // Someone who never had the trial is a newcomer, not a lapsed customer:
  // "subscribe to keep generating" hid from them that the first days are free.
  const offersTrial = variant === "subscribe" && f.trialAvailable;
  // The way on is a subscription. Nothing else of it is on Stripe's pages, except
  // for somebody who cancelled a trial with a card: they subscribe here as well.
  if (canceling && variant === "trialing") {
    return {
      variant,
      canceling,
      messageKey,
      both: false,
      action: covered ? null : "paywall",
      labelKey: "billing.paywall.subscribe",
      primary: true,
      tone: "plain",
    };
  }
  return {
    variant,
    canceling,
    messageKey,
    both: f.householdAccessLasts && !canceling && !isFixCard,
    action: isManage ? "portal" : "paywall",
    labelKey: isManage
      ? !canceling && isFixCard && !covered
        ? "billing.banner.updatePayment"
        : "billing.banner.manage"
      : offersTrial
        ? "billing.paywall.start"
        : "billing.banner.subscribeAction",
    primary: !canceling && !covered && (variant === "subscribe" || isFixCard || variant === "trialRefused"),
    // A "canceled, ends {date}" message takes the cautionary surface, so the
    // colour matches the copy.
    tone: canceling ? "warn" : TONE[variant],
  };
}

// Read when the app loads: BillingReturnHandler strips the marker right after.
const returned = /[?&]billing=(success|managed)(&|$)/.test(window.location.search);

/** This visit came back from Stripe, where something was bought or changed. */
export const backFromStripe = (): boolean => returned;

const DAY_MS = 86_400_000;

/** Calendar days from `todayISO` to the day `endIso` falls on, both local.
 *  Rounded, so a DST change in between cannot shift it by one. */
export function daysUntil(endIso: string, todayISO: string): number {
  const end = parseISODateLocal(toISODate(new Date(endIso)));
  return Math.round((end.getTime() - parseISODateLocal(todayISO).getTime()) / DAY_MS);
}

/**
 * The state in one line, for Settings' index row: the same state as
 * `subscriptionView`, in short. `plan` is the server's (UserRead.subscription_plan).
 */
export function useSubscriptionSummary(plan: BillingPlan | null | undefined): string {
  const auth = useAuth();
  const { t, tn, locale } = useI18n();
  const today = useTodayISO();
  const date = formatDate(auth.currentPeriodEnd, locale);
  const view = subscriptionView(auth, Boolean(date));
  const [bought] = storeSubscriptions(auth);
  if (!view && bought) {
    const text = SHOP[bought.shop];
    if (bought.payment_failed) return t(text.summaryFailed);
    return t(bought.will_renew ? text.summaryRenews : text.summaryEnds, {
      date: formatDate(bought.expires_at, locale),
    });
  }
  if (!view) return t(NO_ACTION_SUMMARY[noAction(auth)]);
  if (view.canceling && view.variant !== "trialing") {
    return date ? t("settings.subscription.summary.endsOn", { date }) : t("settings.subscription.summary.canceled");
  }
  switch (view.variant) {
    case "subscribe":
      return t("settings.subscription.summary.none");
    case "trialRefused":
      return t("settings.subscription.summary.trialRefused");
    case "past_due":
    case "unpaid":
      return t("settings.subscription.summary.pastDue");
    case "comped":
      return t("settings.subscription.summary.compedBilled");
    case "trialing": {
      // Calendar days: a trial ending tomorrow has 1 day left, one ending
      // today (or already past, on a stale profile) just says "Free trial".
      const left = date && auth.currentPeriodEnd ? daysUntil(auth.currentPeriodEnd, today) : 0;
      return left > 0 ? tn("settings.subscription.summary.trialDaysLeft", left) : t("settings.subscription.summary.trial");
    }
    case "active":
      if (!date) return t("settings.subscription.summary.active");
      return t(
        plan === "annual"
          ? "settings.subscription.summary.annualRenews"
          : plan === "monthly"
            ? "settings.subscription.summary.monthlyRenews"
            : "settings.subscription.summary.activeRenews",
        { date },
      );
  }
}
