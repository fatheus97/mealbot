import { PRODUCTS, runAs, store, transactionsChanged } from "../../test/shellBridge";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCALE, useLocaleStore } from "../../store/useLocaleStore";
import { untranslatedEnglishIn } from "../../test/i18nAssertions";
import { renderWithProviders } from "../../test/test-utils";
import { AppStorePaywall } from "./AppStorePaywall";

// Everything of ours is real, down to fetch and the plugin call. Only Apple and
// the server are played here.
const TOKEN = "00000000-0000-4000-8000-000000000001";
const SOLD = { id: "2000000123", jws: "signed.by.apple" };
const APPLE = { plan: "monthly", expires_at: "2027-01-19T10:00:00Z", will_renew: true, payment_failed: false };
const OTHER_ACCOUNT = "This App Store subscription belongs to another Mealbot account.";

let profile: Record<string, unknown> | null;
/** What the server answers to the next transactions; after the last one, 204. */
let answers: (() => Response | Promise<Response>)[];
let posted: { signed_transaction: string; move: boolean }[];
/** Posts and finishes in the order they came. */
let order: string[];

const refuse = (status: number, detail: string) => () => Response.json({ detail }, { status });
const accept = () => {
  profile = { ...profile, is_subscribed: true, apple_subscription: APPLE, apple_purchase_token: null, apple_product_ids: [] };
  return new Response(null, { status: 204 });
};

beforeEach(() => {
  runAs("app");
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
      if (url.endsWith("/billing/apple/transaction")) {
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
    expect(dialog).toHaveTextContent(/plans your meals.*renews by itself.*until you cancel it/);
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    expect(button("Maybe later")).toHaveFocus();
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
    expect(posted).toEqual([{ signed_transaction: SOLD.jws, move: false }]);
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
    store.currentTransactions.mockResolvedValue({ transactions: [SOLD, { id: "2", jws: "two" }] });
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
