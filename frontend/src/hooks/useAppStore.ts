import { useEffect, useRef, useState } from "react";
import { StoreTransactionError } from "../api";
import {
  canRetry,
  loadProducts,
  MealbotStore,
  STORE_VISITED,
  offerFor,
  settle,
  storeAvailable,
  syncTransactions,
  thisShop,
  type StoreProduct,
  type StoreTransaction,
  type Unsettled,
} from "../appstore/mealbotStore";
import { SHOP } from "../components/billing/subscriptionView";
import { useAuth } from "../contexts/AuthContext";
import { useI18n } from "../i18n";

/**
 * The subscription in our phone apps, behind AppStorePaywall: what can be bought,
 * the purchase, and putting what the store sold on the Mealbot account.
 *
 * The dialog may be closed at any moment; what is under way goes on. Nothing is
 * lost by it, because the store gives us a purchase the server has not taken
 * again, and the next launch or the next opening of the dialog posts it.
 */
export function useAppStore() {
  const { userId, isDemo, refreshProfile } = useAuth();
  const { t } = useI18n();
  const text = SHOP[thisShop()];
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** null until the store has answered. */
  const [products, setProducts] = useState<StoreProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The store has sold it, but somebody still has to approve or confirm it. */
  const [waiting, setWaiting] = useState(false);
  /** Paid for, but the server could not take it yet. */
  const [unsettled, setUnsettled] = useState<StoreTransaction[]>([]);
  /** It belongs to another Mealbot account: move it here? */
  const [question, setQuestion] = useState<{ transaction: StoreTransaction; text: string } | null>(null);

  // One thing at a time. A ref, because the second tap of a double tap comes
  // before the buttons have had a render to become disabled.
  const running = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const messageOf = ({ error: e }: Unsettled) =>
    e instanceof StoreTransactionError ? e.message : t("error.connection");

  /** Offers to post again what may still go through. Whether there was any. */
  const offerRetry = (left: Unsettled[]) => {
    const again = left.filter(canRetry);
    if (again.length === 0) return false;
    setUnsettled(again.map((u) => u.transaction));
    setError(messageOf(again[0]));
    return true;
  };

  const post = async (transactions: StoreTransaction[], move = false) => {
    const left = await settle(transactions, move);
    const profile = await refreshProfile();
    setUnsettled([]);
    setQuestion(null);
    // Access is what they came for; the dialog says they have it.
    if (profile?.is_subscribed || offerRetry(left)) return;
    if (left.length === 0) {
      setError(t(profile ? text.nothingFound : "error.connection"));
      return;
    }
    const [{ transaction, error: refusal }] = left;
    // Moving takes it off the other account. It cannot help an account that has
    // a running subscription of its own at the same store, which is also a 409.
    const own = thisShop() === "google" ? profile?.google_subscription : profile?.apple_subscription;
    const canMove =
      !move && refusal instanceof StoreTransactionError && refusal.status === 409 && (!own || own.payment_failed);
    if (canMove) setQuestion({ transaction, text: refusal.message });
    else setError(messageOf(left[0]));
  };

  const load = async () => {
    const left = storeAvailable() && !isDemo ? await syncTransactions() : [];
    const profile = await refreshProfile();
    if (!profile) setError(t("error.connection"));
    else if (!profile.is_subscribed) offerRetry(left);
    setProducts(await loadProducts(profile ? offerFor(profile).ids : []));
  };

  const askStore = async () => {
    let transactions: StoreTransaction[];
    try {
      ({ transactions } = await MealbotStore.restore());
    } catch (err) {
      // Dismissing Apple's sign-in is an answer, not a failure.
      if ((err as { code?: unknown }).code !== "CANCELLED") setError(t(text.unreachable));
      return;
    }
    await post(transactions);
  };

  const buy = (productId: string) =>
    run(async () => {
      // Read right before the sale: the token can change, and the subscription
      // may have been bought on the web or on another phone since.
      const profile = await refreshProfile();
      if (!profile) {
        setError(t("error.connection"));
        return;
      }
      const { token: appAccountToken } = offerFor(profile);
      if (!appAccountToken) {
        setProducts([]);
        return;
      }
      let result: Awaited<ReturnType<typeof MealbotStore.purchase>>;
      try {
        result = await MealbotStore.purchase({ productId, appAccountToken });
      } catch (err) {
        console.warn("Store: purchase failed", err);
        setError(t(text.purchaseFailed));
        return;
      }
      if (result.status === "pending") setWaiting(true);
      else if (result.status === "purchased") await post([result.transaction]);
    });

  // The 402 that opens the paywall, the Subscribe buttons, and Restore in Settings.
  // Re-registered on every render, so it always calls the current functions.
  useEffect(() => {
    const onPaywall = (e: Event) => {
      setOpen(true);
      // Closed and opened again while the store or the server is still at it.
      if (running.current) return;
      setProducts(null);
      setWaiting(false);
      setUnsettled([]);
      setQuestion(null);
      void run(async () => {
        await load();
        if (e instanceof CustomEvent && e.detail === "restore" && storeAvailable()) await askStore();
      });
    };
    window.addEventListener("mealbot:paywall", onPaywall);
    return () => window.removeEventListener("mealbot:paywall", onPaywall);
  });

  // At launch, and whenever the store has something new (a renewal, an approved Ask to
  // Buy, a purchase on another device) or somebody was in Apple's own sheet. The server
  // asks the store itself, so its message need not have come yet. Silent: nobody asked,
  // and what does not go through now is posted at the next launch.
  useEffect(() => {
    if (userId === null || isDemo || !storeAvailable()) return;
    const sync = () => void syncTransactions().then(refreshProfile);
    sync();
    window.addEventListener(STORE_VISITED, sync);
    const listener = MealbotStore.addListener("transactionsChanged", sync);
    return () => {
      window.removeEventListener(STORE_VISITED, sync);
      void listener.then((l) => l.remove()).catch(() => undefined);
    };
  }, [userId, isDemo, refreshProfile]);

  return {
    open,
    close: () => setOpen(false),
    busy,
    products,
    error,
    waiting,
    unsettled: unsettled.length > 0,
    question: question?.text ?? null,
    buy,
    restore: () => run(askStore),
    retry: () => run(() => post(unsettled)),
    move: () => run(async () => (question ? post([question.transaction], true) : undefined)),
    keep: () => setQuestion(null),
  };
}
