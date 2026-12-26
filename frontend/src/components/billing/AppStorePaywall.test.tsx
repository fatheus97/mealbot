import { PRODUCTS, runAs, store, transactionsChanged } from "../../test/shellBridge";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCALE, useLocaleStore } from "../../store/useLocaleStore";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { renderWithProviders } from "../../test/test-utils";
import { AppStorePaywall } from "./AppStorePaywall";
import { SubscriptionSettings } from "./SubscriptionSettings";

// Everything of ours is real, down to fetch and the plugin call. Only the store and
// the server are played here.
const TOKEN = "00000000-0000-4000-8000-000000000001";
const SOLD = { id: "2000000123", proof: "signed.by.apple" };
const APPLE = { plan: "monthly", expires_at: "2027-01-19T10:00:00Z", will_renew: true, payment_failed: false };
const OTHER_ACCOUNT = "This App Store subscription belongs to another Mealbot account.";

let shop: "apple" | "google";
let profile: Record<string, unknown> | null;
/** What the server answers to the next transactions; after the last one, 204. */
let answers: (() => Response | Promise<Response>)[];
let posted: { signed_transaction?: string; purchase_token?: string; move: boolean }[];
/** Posts and finishes in the order they came. */
let order: string[];

const refuse = (status: number, detail: string) => () => Response.json({ detail }, { status });
const accept = () => {
  profile = { ...profile, is_subscribed: true, apple_subscription: APPLE, apple_purchase_token: null, apple_product_ids: [] };
  return new Response(null, { status: 204 });
};

beforeEach(() => {
  runAs("app");
  shop = "apple";
  answers = [];
  posted = [];
  order = [];
  profile = {
    id: 1,
    email: "cook@example.com",
    onboarding_completed: true,
    subscription_status: "none",
    is_subscribed: false,
    apple_subscription: null,
    apple_purchase_token: TOKEN,
    apple_product_ids: ["m", "y"],
  };
  store.finish.mockImplementation(async ({ transactionId }) => void order.push(`finish ${transactionId}`));
  localStorage.setItem("mealbot_user_id", "1");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/users")) {
        if (!profile) throw new TypeError("Failed to fetch");
        return Response.json(profile);
      }
      if (url.endsWith(shop === "google" ? "/billing/google/purchase" : "/billing/apple/transaction")) {
        posted.push(JSON.parse(String(init?.body)));
        const answer = await (answers.shift() ?? accept)();
        order.push(`post ${answer.status}`);
        return answer;
      }
      return Response.json({});
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE }));
});

const paywall = (detail?: string) =>
  act(() => void window.dispatchEvent(new CustomEvent("mealbot:paywall", { detail })));
const button = (name: string) => screen.getByRole("button", { name });
const settled = () => act(async () => {});

/** The dialog with both plans, after the launch has been and gone. */
async function openDialog() {
  const user = userEvent.setup();
  renderWithProviders(<AppStorePaywall />);
  await settled();
  store.currentTransactions.mockClear();
  paywall();
  await screen.findByRole("button", { name: "Subscribe" });
  return user;
}

describe("the offer", () => {
  it("shows Apple's own prices, the length, what it is, and the terms", async () => {
    await openDialog();
    expect(store.getProducts).toHaveBeenCalledWith({ ids: ["m", "y"] });
    const plans = within(screen.getByRole("group", { name: "Billing plan" })).getAllByRole("button");
    expect(plans.map((p) => p.textContent)).toEqual(["Monthly129 Kčper month", "Annual999 Kčper year"]);
    const dialog = screen.getByRole("dialog", { name: "Mealbot subscription" });
    expect(dialog).toHaveTextContent(
      /plans your meals.*work without a subscription too.*shares one AI allowance per calendar month.*renews by itself.*until you cancel it/,
    );
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    expect(button("Maybe later")).toHaveFocus();
  });

  it("puts the main button first on a phone", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    await openDialog();
    const actions = button("Maybe later").parentElement!;
    expect(within(actions).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Subscribe",
      "Restore purchases",
      "Maybe later",
    ]);
  });

  it("is all in Czech", async () => {
    useLocaleStore.setState({ locale: "cs" });
    renderWithProviders(<AppStorePaywall />);
    paywall();
    await screen.findByRole("button", { name: "Aktivovat předplatné" });
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
    expect(document.querySelector('a[href="/cs/terms"]')).not.toBeNull();
  });

  it("keeps our order, and leaves out what it could not name rightly", async () => {
    // StoreKit answers in any order. "per month" over a price for three would be a lie.
    store.getProducts.mockResolvedValue({
      products: [PRODUCTS[1], { ...PRODUCTS[0], period: { unit: "month", value: 3 } }, { ...PRODUCTS[0], id: "other" }],
    });
    await openDialog();
    const plans = within(screen.getByRole("group")).getAllByRole("button");
    expect(plans.map((p) => p.textContent)).toEqual(["Annual999 Kčper year"]);
  });

  it.each([
    ["without a token", () => (profile = { ...profile, apple_purchase_token: null, apple_product_ids: [] })],
    ["when the App Store knows none of the products", () => store.getProducts.mockResolvedValue({ products: [] })],
    ["when the App Store does not answer", () => store.getProducts.mockRejectedValue(new Error("offline"))],
  ])("says it cannot be bought now, and still restores, %s", async (_when, given) => {
    given();
    renderWithProviders(<AppStorePaywall />);
    paywall();
    expect(await screen.findByText("The subscription can't be bought in the app right now.")).toBeInTheDocument();
    expect(button("Restore purchases")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Subscribe" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says the same in a version of the app without the store, which it leaves alone", async () => {
    runAs("old app");
    renderWithProviders(<AppStorePaywall />);
    paywall();
    expect(await screen.findByText("The subscription can't be bought in the app right now.")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
    for (const method of Object.values(store)) expect(method).not.toHaveBeenCalled();
  });

  it.each([
    ["active", true, "Your subscription is active"],
    ["unpaid", false, "Payment failed, update your card"],
  ])("tells a web subscriber (%s) where it is managed, in words only", async (status, entitled, title) => {
    profile = {
      ...profile,
      subscription_status: status,
      is_subscribed: entitled,
      has_stripe_customer: true,
      apple_purchase_token: null,
      apple_product_ids: [],
    };
    renderWithProviders(<AppStorePaywall />);
    await settled();
    paywall();
    const dialog = await screen.findByRole("dialog", { name: title });
    expect(dialog).toHaveTextContent("You subscribed on the Mealbot website.");
    expect(within(dialog).queryByRole("link")).toBeNull();
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
  });
});

describe("buying", () => {
  it("buys the chosen plan with the token read just then, and finishes it once the server has it", async () => {
    const user = await openDialog();
    store.purchase.mockResolvedValue({ status: "purchased", transaction: SOLD });
    // A subscription moved elsewhere gives the account a new token.
    profile = { ...profile, apple_purchase_token: "a-new-token" };
    await user.click(button("Annual999 Kčper year"));
    await user.click(button("Subscribe"));

    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(store.purchase.mock.calls).toEqual([[{ productId: "y", appAccountToken: "a-new-token" }]]);
    expect(posted).toEqual([{ signed_transaction: SOLD.proof, move: false }]);
    expect(order).toEqual(["post 204", `finish ${SOLD.id}`]);
  });

  it("takes a double tap as one", async () => {
    await openDialog();
    let answer: (result: unknown) => void = () => {};
    store.purchase.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const subscribe = button("Subscribe");
    act(() => {
      // Both before React has had a render to disable it in.
      subscribe.click();
      subscribe.click();
    });
    await waitFor(() => expect(store.purchase).toHaveBeenCalledTimes(1));
    await act(async () => answer({ status: "cancelled" }));
    expect(store.purchase).toHaveBeenCalledTimes(1);
  });

  it("a cancelled sheet changes nothing", async () => {
    const user = await openDialog();
    await user.click(button("Subscribe"));
    await waitFor(() => expect(button("Subscribe")).toBeEnabled());
    expect(posted).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says when Apple did not complete it", async () => {
    const user = await openDialog();
    store.purchase.mockRejectedValue(new Error("StoreKitError"));
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Apple did not complete the purchase.");
    expect(button("Subscribe")).toBeEnabled();
  });

  it("does not sell a second one to somebody who has subscribed elsewhere meanwhile", async () => {
    const user = await openDialog();
    profile = { ...profile, is_subscribed: true, apple_purchase_token: null, apple_product_ids: [] };
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(store.purchase).not.toHaveBeenCalled();
  });

  it("does not sell one to somebody whose household is covered since", async () => {
    const user = await openDialog();
    profile = {
      ...profile,
      is_subscribed: true,
      household_access_email: "partner@example.com",
      apple_purchase_token: null,
      apple_product_ids: [],
    };
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("dialog", { name: "You already have access" })).toHaveTextContent(
      "partner@example.com has access for your whole household",
    );
    expect(store.purchase).not.toHaveBeenCalled();
  });

  it("does not sell when the account cannot be read", async () => {
    const user = await openDialog();
    profile = null;
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach Mealbot.");
    expect(store.purchase).not.toHaveBeenCalled();
  });

  it("waits for an approval, and starts by itself when it comes", async () => {
    const user = await openDialog();
    store.purchase.mockResolvedValue({ status: "pending" });
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("dialog", { name: "Waiting for approval" })).toBeInTheDocument();
    expect(posted).toEqual([]);

    store.currentTransactions.mockResolvedValue({ transactions: [SOLD] });
    act(transactionsChanged);
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(order).toEqual(["post 204", `finish ${SOLD.id}`]);
  });

  it.each([
    ["Apple was down", refuse(502, "We could not check your purchase with Apple just now.")],
    ["too many tries", refuse(429, "Rate limit exceeded")],
    ["no network", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("leaves it unfinished and offers to try again: %s", async (_why, answer) => {
    const user = await openDialog();
    store.purchase.mockResolvedValue({ status: "purchased", transaction: SOLD });
    answers = [answer];
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("You won't lose it.");
    expect(store.finish).not.toHaveBeenCalled();
    // It is paid for: the button posts it again and sells nothing.
    expect(screen.queryByRole("button", { name: "Subscribe" })).toBeNull();

    await user.click(button("Try again"));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(store.purchase).toHaveBeenCalledTimes(1);
    expect(order.at(-1)).toBe(`finish ${SOLD.id}`);
  });

  it("offers the same the next time the dialog opens", async () => {
    store.currentTransactions.mockResolvedValue({ transactions: [SOLD] });
    answers = [refuse(502, "later"), refuse(502, "later")]; // at launch, on opening
    const user = userEvent.setup();
    renderWithProviders(<AppStorePaywall />);
    await waitFor(() => expect(posted).toHaveLength(1));
    paywall();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(store.purchase).not.toHaveBeenCalled();
  });

  it("shows a refusal that trying again cannot change, and does not finish it", async () => {
    const user = await openDialog();
    store.purchase.mockResolvedValue({ status: "purchased", transaction: SOLD });
    answers = [refuse(400, "The App Store did not confirm this purchase.")];
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("alert")).toHaveTextContent("The App Store did not confirm this purchase.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(store.finish).not.toHaveBeenCalled();
  });

  it("goes on when the dialog is closed in the middle", async () => {
    const user = await openDialog();
    let sold: (result: unknown) => void = () => {};
    store.purchase.mockReturnValue(new Promise((resolve) => (sold = resolve)));
    await user.click(button("Subscribe"));
    await user.click(button("Maybe later"));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Opened again while Apple's sheet is still up: no second one.
    paywall();
    expect(button("Starting…")).toBeDisabled();
    await user.keyboard("{Escape}");
    await act(async () => sold({ status: "purchased", transaction: SOLD }));
    await waitFor(() => expect(order).toEqual(["post 204", `finish ${SOLD.id}`]));
    expect(screen.queryByRole("dialog")).toBeNull();
    paywall();
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
  });
});

describe("a subscription that is on another Mealbot account", () => {
  async function restoreElsewhere(...next: (() => Response)[]) {
    const user = await openDialog();
    store.restore.mockResolvedValue({ transactions: [SOLD] });
    answers = [refuse(409, OTHER_ACCOUNT), ...next];
    await user.click(button("Restore purchases"));
    await screen.findByRole("dialog", { name: "Move the subscription to this account?" });
    expect(screen.getByRole("dialog")).toHaveTextContent(OTHER_ACCOUNT);
    expect(store.finish).not.toHaveBeenCalled();
    return user;
  }

  it("moves only after the question", async () => {
    const user = await restoreElsewhere();
    await user.click(button("Move it here"));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(posted.map((p) => p.move)).toEqual([false, true]);
    expect(order).toEqual(["post 409", "post 204", `finish ${SOLD.id}`]);
  });

  it("stays where it is after a no", async () => {
    const user = await restoreElsewhere();
    await user.click(button("Cancel"));
    expect(button("Subscribe")).toBeEnabled();
    expect(posted).toHaveLength(1);
  });

  it("stops at a second refusal and shows its words", async () => {
    const user = await restoreElsewhere(refuse(409, "This account already has another App Store subscription."));
    await user.click(button("Move it here"));
    expect(await screen.findByRole("alert")).toHaveTextContent("This account already has another App Store subscription.");
    expect(screen.queryByRole("button", { name: "Move it here" })).toBeNull();
    expect(posted).toHaveLength(2);
    expect(store.finish).not.toHaveBeenCalled();
  });

  it("does not ask when the account has one of its own, which moving cannot change", async () => {
    const user = await openDialog();
    profile = { ...profile, apple_subscription: APPLE };
    store.restore.mockResolvedValue({ transactions: [SOLD] });
    answers = [refuse(409, "This account already has another App Store subscription.")];
    await user.click(button("Restore purchases"));
    expect(await screen.findByRole("alert")).toHaveTextContent("already has another App Store subscription");
    expect(screen.queryByRole("button", { name: "Move it here" })).toBeNull();
  });
});

describe("managing one from the App Store", () => {
  async function manageLink() {
    profile = { ...profile, is_subscribed: true, apple_subscription: APPLE, apple_purchase_token: null };
    renderWithProviders(<AppStorePaywall />);
    await settled();
    paywall();
    const link = await screen.findByRole("link", { name: "Open my Apple account" });
    expect(link).toHaveAttribute("href", "https://apps.apple.com/account/subscriptions");
    return link;
  }

  it("opens Apple's sheet over the app, and the page when that fails", async () => {
    const link = await manageLink();
    expect(fireEvent.click(link)).toBe(false); // the link itself is not followed
    await waitFor(() => expect(store.manageSubscriptions).toHaveBeenCalledTimes(1));

    store.manageSubscriptions.mockRejectedValue(new Error("no window"));
    link.setAttribute("href", "#page"); // jsdom goes nowhere else
    fireEvent.click(link);
    await waitFor(() => expect(window.location.hash).toBe("#page"));
    window.location.hash = "";
  });

  it("reads the store again after Apple's sheet, also when the call ends as it opens", async () => {
    store.currentTransactions.mockResolvedValue({ transactions: [SOLD] });
    renderWithProviders(<><AppStorePaywall /><SubscriptionSettings plan={null} /></>);
    await settled();
    const settings = screen.getByText(/Your App Store subscription renews/);
    const link = screen.getByRole("link", { name: "Open my Apple account" });
    const before = posted.length;
    vi.useFakeTimers();
    try {
      fireEvent.click(link);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(posted).toHaveLength(before + 1);
      // Cancelled only now, with the sheet still over the page.
      answers = [accept, accept, () => {
        profile = { ...profile, apple_subscription: { ...APPLE, will_renew: false } };
        return new Response(null, { status: 204 });
      }];
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(posted).toHaveLength(before + 4);
      expect(posted.every((p) => !p.move)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(settings).toHaveTextContent("Your App Store subscription is canceled and ends");
  });

  it("is the plain link without the store plugin", async () => {
    runAs("old app");
    expect(fireEvent.click(await manageLink())).toBe(true);
    expect(store.manageSubscriptions).not.toHaveBeenCalled();
  });
});

describe("restoring", () => {
  it("says when Apple has nothing", async () => {
    const user = await openDialog();
    await user.click(button("Restore purchases"));
    expect(await screen.findByRole("alert")).toHaveTextContent("We found no active Mealbot subscription");
  });

  it("says nothing when the sign-in was dismissed, and says when Apple did not answer", async () => {
    const user = await openDialog();
    store.restore.mockRejectedValueOnce(Object.assign(new Error("cancelled"), { code: "CANCELLED" }));
    await user.click(button("Restore purchases"));
    await waitFor(() => expect(button("Restore purchases")).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();

    store.restore.mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "FAILED" }));
    await user.click(button("Restore purchases"));
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach the App Store.");
  });

  it("starts at once from the button in Settings, and only from there", async () => {
    renderWithProviders(<AppStorePaywall />);
    paywall();
    await screen.findByRole("button", { name: "Subscribe" });
    expect(store.restore).not.toHaveBeenCalled();

    store.restore.mockResolvedValue({ transactions: [SOLD] });
    paywall("restore");
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(store.restore).toHaveBeenCalledTimes(1);
  });
});

describe("at launch and when Apple has something new", () => {
  it("posts what Apple has without a word, and never moves it", async () => {
    store.currentTransactions.mockResolvedValue({ transactions: [SOLD, { id: "2", proof: "two" }] });
    answers = [refuse(409, OTHER_ACCOUNT)];
    renderWithProviders(<AppStorePaywall />);
    await waitFor(() => expect(order).toEqual(["post 409", "post 204", "finish 2"]));
    expect(posted.map((p) => p.move)).toEqual([false, false]);
    expect(screen.queryByRole("dialog")).toBeNull();

    act(transactionsChanged);
    await waitFor(() => expect(posted).toHaveLength(4));
    expect(store.restore).not.toHaveBeenCalled();
  });

  it.each([
    ["a signed-out visitor", () => localStorage.removeItem("mealbot_user_id")],
    ["a demo account", () => localStorage.setItem("mealbot_is_demo", "true")],
  ])("leaves %s alone", async (_who, given) => {
    given();
    if (profile) profile.is_demo = true;
    renderWithProviders(<AppStorePaywall />);
    await settled();
    expect(store.currentTransactions).not.toHaveBeenCalled();
  });

  it("stops listening when the account signs out", async () => {
    renderWithProviders(<AppStorePaywall />);
    await waitFor(() => expect(store.currentTransactions).toHaveBeenCalledTimes(1));
    await act(async () => void window.dispatchEvent(new Event("mealbot:logout")));
    act(transactionsChanged);
    await settled();
    expect(store.currentTransactions).toHaveBeenCalledTimes(1);
  });
});

describe("in the Android app", () => {
  const PAID = { id: "a-purchase-token", proof: "a-purchase-token" };
  const GOOGLE = APPLE;
  const nothingToBuy = { google_account_token: null, google_product_id: null, google_base_plan_ids: [] };
  const settle = () => {
    profile = { ...profile, is_subscribed: true, google_subscription: GOOGLE, ...nothingToBuy };
    return new Response(null, { status: 204 });
  };

  beforeEach(() => {
    runAs("android");
    shop = "google";
    // The Android plugin has no such method.
    store.manageSubscriptions.mockRejectedValue(new Error("not implemented"));
    profile = {
      ...profile,
      google_subscription: null,
      google_account_token: TOKEN,
      google_product_id: "mealbot",
      google_base_plan_ids: ["monthly", "yearly"],
      // What only the iPhone app may read.
      apple_purchase_token: "for-apple",
      apple_product_ids: ["m", "y"],
    };
  });

  it("sells Google's plans through Google, and names nobody else", async () => {
    const user = await openDialog();
    expect(store.getProducts).toHaveBeenCalledWith({ ids: ["mealbot:monthly", "mealbot:yearly"] });
    expect(screen.getByRole("dialog")).toHaveTextContent("until you cancel it in Google Play.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/Apple|App Store/);

    store.purchase.mockResolvedValue({ status: "purchased", transaction: PAID });
    answers = [settle];
    await user.click(button("Annual999 Kčper year"));
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toHaveTextContent(
      "Google charges you for this subscription.",
    );
    expect(store.purchase.mock.calls).toEqual([[{ productId: "mealbot:yearly", appAccountToken: TOKEN }]]);
    expect(posted).toEqual([{ purchase_token: "a-purchase-token", move: false }]);
    // Google Play itself, which the link opens. Nothing of the plugin's is asked.
    const link = screen.getByRole("link", { name: "Open Google Play" });
    expect(link).toHaveAttribute("href", "https://play.google.com/store/account/subscriptions");
    expect(fireEvent.click(link)).toBe(true);
    expect(store.manageSubscriptions).not.toHaveBeenCalled();
  });

  it("offers nothing without Google's token, whatever Apple's half says", async () => {
    profile = { ...profile, ...nothingToBuy };
    renderWithProviders(<AppStorePaywall />);
    paywall();
    expect(await screen.findByText("The subscription can't be bought in the app right now.")).toBeInTheDocument();
    expect(store.getProducts).not.toHaveBeenCalled();
  });

  it("says that Google still waits for the money, and tries again", async () => {
    const user = await openDialog();
    store.purchase.mockResolvedValue({ status: "purchased", transaction: PAID });
    answers = [() => new Response(null, { status: 202 }), settle];
    await user.click(button("Subscribe"));
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't put the purchase on your account just now.");
    expect(screen.getByRole("dialog")).toHaveTextContent("within three days, Google refunds you");
    await user.click(button("Try again"));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(store.purchase).toHaveBeenCalledTimes(1);
  });

  it("moves one from another account after the question, unless this one has its own", async () => {
    const elsewhere = "This Google Play subscription belongs to another Mealbot account.";
    const user = await openDialog();
    store.restore.mockResolvedValue({ transactions: [PAID] });
    answers = [refuse(409, elsewhere), settle];
    await user.click(button("Restore purchases"));
    expect(await screen.findByRole("dialog", { name: /Move the subscription/ })).toHaveTextContent(elsewhere);
    await user.click(button("Cancel"));

    profile = { ...profile, google_subscription: GOOGLE };
    answers = [refuse(409, "This account already has another Google Play subscription.")];
    await user.click(button("Restore purchases"));
    expect(await screen.findByRole("alert")).toHaveTextContent("already has another Google Play subscription");

    // One at Apple does not stand in the way.
    profile = { ...profile, google_subscription: null, apple_subscription: { ...APPLE, payment_failed: true } };
    answers = [refuse(409, elsewhere), settle];
    await user.click(button("Restore purchases"));
    await user.click(await screen.findByRole("button", { name: "Move it here" }));
    expect(await screen.findByRole("dialog", { name: "Your subscription is active" })).toBeInTheDocument();
    expect(posted.map((p) => p.move)).toEqual([false, false, false, true]);
  });

  it("names Google when something does not work, in both languages", async () => {
    const user = await openDialog();
    const says = async (name: string, words: string) => {
      await user.click(button(name));
      expect(await screen.findByRole("alert")).toHaveTextContent(words);
    };
    await says("Restore purchases", "no active Mealbot subscription on your Google account");
    store.restore.mockRejectedValue(new Error("offline"));
    await says("Restore purchases", "We couldn't reach Google Play.");
    store.purchase.mockRejectedValue(new Error("refused"));
    await says("Subscribe", "Google Play did not complete the purchase.");

    act(() => useLocaleStore.setState({ locale: "cs" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/dokud ho v.Google Play nezrušíte/);
    await says("Obnovit nákupy", "Nepodařilo se spojit");
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/Apple|App Store/);
  });

  it.each([
    ["one from the App Store", { apple_subscription: APPLE, is_subscribed: true }, "Your subscription is active", []],
    [
      "a failed payment",
      { google_subscription: { ...GOOGLE, payment_failed: true } },
      "Google Play payment failed",
      ["https://play.google.com/store/account/subscriptions"],
    ],
  ])("shows %s, and links only to Google", async (_what, state, title, links) => {
    profile = { ...profile, ...nothingToBuy, ...state };
    renderWithProviders(<AppStorePaywall />);
    await settled();
    paywall();
    const dialog = await screen.findByRole("dialog", { name: title });
    expect(within(dialog).queryAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(links);
  });
});
