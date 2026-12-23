import { describe, it, expect } from "vitest";
import { hasLiveSubscription, noAction, subscriptionView, type BillingFields } from "./subscriptionView";
import type { StoreSubscription } from "../../types";

// A comped account whose Stripe subscription still bills: free access was
// granted, but Stripe keeps charging until the subscription is canceled.
const COMPED_BILLED: BillingFields = {
  isDemo: false,
  isComped: true,
  trialRefused: false,
  trialAvailable: true,
  subscriptionStatus: "active",
  isSubscribed: true,
  cancelAtPeriodEnd: false,
  hasStripeCustomer: true,
  householdAccessEmail: null,
  householdAccessLasts: false,
  appleSubscription: null,
  googleSubscription: null,
};

describe("a comped account with a subscription that still bills", () => {
  it.each(["trialing", "active", "past_due"])("%s: one Portal button on the warning surface", (status) => {
    for (const hasDate of [true, false]) {
      expect(subscriptionView({ ...COMPED_BILLED, subscriptionStatus: status }, hasDate)).toEqual({
        variant: "comped",
        canceling: false,
        messageKey: "billing.banner.compedBilled",
        both: false,
        action: "portal",
        labelKey: "billing.banner.manage",
        primary: true,
        tone: "warn",
      });
    }
  });

  it.each<[string, Partial<BillingFields>]>([
    ["already canceling", { cancelAtPeriodEnd: true }],
    ["already canceling, card failed", { subscriptionStatus: "past_due", cancelAtPeriodEnd: true }],
    ["ended", { subscriptionStatus: "canceled" }],
    ["never subscribed", { subscriptionStatus: "none" }],
    ["checkout never finished", { subscriptionStatus: "incomplete" }],
    // Stripe stopped retrying: no automatic charge is coming.
    ["unpaid", { subscriptionStatus: "unpaid" }],
    // A status with no Stripe customer behind it: nothing Stripe could charge,
    // and the Portal would refuse to open (billing_no_account).
    ["a stray failed payment with no Stripe customer", { subscriptionStatus: "past_due", hasStripeCustomer: false }],
    ["a stray active status with no Stripe customer", { hasStripeCustomer: false }],
    // A payload from before the field existed reads as no customer.
    ["an older profile without the field", { hasStripeCustomer: undefined }],
    // The refused trial was canceled server-side; a stale "trialing" must not
    // read as a live one.
    ["a refused trial", { subscriptionStatus: "trialing", trialRefused: true }],
    ["a demo account", { isDemo: true }],
  ])("%s: no subscription UI, as before", (_name, over) => {
    const fields = { ...COMPED_BILLED, ...over } as BillingFields;
    expect(subscriptionView(fields, true)).toBeNull();
    // The no-button sentence is the one for this account's kind.
    expect(noAction(fields)).toBe(fields.isDemo ? "demo" : "comped");
  });

  it("leaves a paying account that is not comped exactly as it was", () => {
    const paying = { ...COMPED_BILLED, isComped: false };
    expect(subscriptionView(paying, true)).toMatchObject({ variant: "active", tone: "good", primary: false });
    expect(subscriptionView({ ...paying, subscriptionStatus: "past_due" }, true)).toMatchObject({
      variant: "past_due",
      labelKey: "billing.banner.updatePayment",
    });
  });
});

describe("a subscription Stripe has stopped retrying", () => {
  const UNPAID: BillingFields = {
    ...COMPED_BILLED,
    isComped: false,
    trialAvailable: false,
    subscriptionStatus: "unpaid",
    isSubscribed: false,
  };

  it("leads to the card and the open invoice, never to a second Checkout", () => {
    for (const cancelAtPeriodEnd of [false, true]) {
      expect(subscriptionView({ ...UNPAID, cancelAtPeriodEnd }, true)).toEqual({
        variant: "unpaid",
        canceling: false,
        messageKey: "billing.banner.unpaid",
        both: false,
        action: "portal",
        labelKey: "billing.banner.updatePayment",
        primary: true,
        tone: "warn",
      });
    }
  });

  it("offers a plan again once that subscription is over", () => {
    expect(subscriptionView({ ...UNPAID, subscriptionStatus: "canceled" }, true)).toMatchObject({
      variant: "subscribe",
      action: "paywall",
    });
  });
});

describe.each(["appleSubscription", "googleSubscription"] as const)("a subscription from a store: %s", (field) => {
  const APPLE: StoreSubscription = { plan: "monthly", expires_at: "2027-01-03T10:00:00Z", will_renew: true, payment_failed: false };
  const NOTHING_AT_STRIPE: BillingFields = {
    ...COMPED_BILLED,
    isComped: false,
    isSubscribed: false,
    hasStripeCustomer: false,
    subscriptionStatus: "none",
  };

  it("offers no Checkout and no Portal, also while the store retries a failed payment", () => {
    // Without it, the same account is asked to subscribe.
    expect(subscriptionView(NOTHING_AT_STRIPE, false)?.action).toBe("paywall");
    for (const over of [{}, { isSubscribed: true }, { subscriptionStatus: "canceled", hasStripeCustomer: true }]) {
      const fields = { ...NOTHING_AT_STRIPE, ...over, [field]: { ...APPLE, payment_failed: true } };
      expect(subscriptionView(fields, true)).toBeNull();
    }
  });

  it.each(["active", "past_due", "unpaid"])("keeps the Portal of a Stripe one that also runs: %s", (status) => {
    const both = {
      ...NOTHING_AT_STRIPE,
      isSubscribed: true,
      hasStripeCustomer: true,
      subscriptionStatus: status,
      [field]: APPLE,
    };
    expect(subscriptionView(both, true)?.action).toBe("portal");
  });
});

describe("an account another member of the household covers", () => {
  const COVERED: BillingFields = {
    ...COMPED_BILLED,
    isComped: false,
    householdAccessEmail: "partner@example.com",
    householdAccessLasts: true,
  };

  it.each<[string, Partial<BillingFields>]>([
    ["never subscribed", { subscriptionStatus: "none", hasStripeCustomer: false }],
    ["subscribed once", { subscriptionStatus: "canceled" }],
    ["was refused a trial", { subscriptionStatus: "canceled", trialRefused: true }],
  ])("%s: is sold nothing", (_name, over) => {
    const fields = { ...COVERED, ...over };
    expect(subscriptionView(fields, true)).toBeNull();
    expect(noAction(fields)).toBe("household");
  });

  it.each(["trialing", "active"])("pays as well (%s): keeps its sentence, and hears that one is enough", (status) => {
    const view = subscriptionView({ ...COVERED, subscriptionStatus: status }, true);
    expect(view).toEqual({
      ...subscriptionView({ ...COVERED, subscriptionStatus: status, householdAccessEmail: null, householdAccessLasts: false }, true),
      both: true,
    });
    // The other one has cancelled: cancelling this one too would leave nobody covered.
    expect(subscriptionView({ ...COVERED, subscriptionStatus: status, householdAccessLasts: false }, true)?.both).toBe(false);
    // One that already ends needs no advice.
    expect(subscriptionView({ ...COVERED, subscriptionStatus: status, cancelAtPeriodEnd: true }, true)?.both).toBe(false);
  });

  it.each(["past_due", "unpaid"])("has a failed payment (%s): does not claim access is at stake", (status) => {
    expect(subscriptionView({ ...COVERED, subscriptionStatus: status }, true)).toMatchObject({
      messageKey: "billing.banner.failedCovered",
      action: "portal",
      labelKey: "billing.banner.manage",
      primary: false,
      both: false,
    });
  });
});

describe("hasLiveSubscription", () => {
  it.each<[string, Partial<BillingFields>, boolean]>([
    ["a trial", { subscriptionStatus: "trialing" }, true],
    ["a paying account", {}, true],
    ["a failed card", { subscriptionStatus: "past_due" }, true],
    ["retries given up", { subscriptionStatus: "unpaid" }, true],
    ["one set to end with the period", { cancelAtPeriodEnd: true }, true],
    ["one that has ended", { subscriptionStatus: "canceled" }, false],
    ["free access or an admin, with no subscription", { subscriptionStatus: "none" }, false],
    ["a refused trial", { subscriptionStatus: "trialing", trialRefused: true }, false],
    ["a stray status with no Stripe customer", { hasStripeCustomer: false }, false],
  ])("%s", (_name, over, live) => {
    expect(hasLiveSubscription({ ...COMPED_BILLED, ...over })).toBe(live);
  });
});
