/**
 * The App Store subscription in the iPhone app: the web half. The native half is
 * the MealbotStore plugin (StoreKit 2), which only the app carries. The contract
 * it has to keep, errors and threads included, is in docs/mobile-apps.md, "The
 * MealbotStore plugin"; the types here are the same thing for the compiler.
 */
import type { MouseEvent } from "react";
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { AppleTransactionError, postAppleTransaction } from "../api";

export interface StoreProduct {
  id: string;
  /** Apple's own text in the customer's currency, never ours. */
  price: string;
  period: { unit: "day" | "week" | "month" | "year"; value: number };
}

export interface StoreTransaction {
  id: string;
  /** Signed by Apple. Only the server reads it. */
  jws: string;
}

type PurchaseResult =
  | { status: "purchased"; transaction: StoreTransaction }
  | { status: "cancelled" }
  /** Ask to Buy, or the bank wants a confirmation. The transaction comes later, with the event. */
  | { status: "pending" };

interface MealbotStorePlugin {
  getProducts(options: { ids: string[] }): Promise<{ products: StoreProduct[] }>;
  purchase(options: { productId: string; appAccountToken: string }): Promise<PurchaseResult>;
  currentTransactions(): Promise<{ transactions: StoreTransaction[] }>;
  /** Asks for the Apple account password, so only after a tap. Code CANCELLED when it is dismissed. */
  restore(): Promise<{ transactions: StoreTransaction[] }>;
  finish(options: { transactionId: string }): Promise<void>;
  manageSubscriptions(): Promise<void>;
  /** No payload: something changed, read currentTransactions() again. */
  addListener(event: "transactionsChanged", listener: () => void): Promise<PluginListenerHandle>;
}

export const MealbotStore = registerPlugin<MealbotStorePlugin>("MealbotStore");

/**
 * Whether this page runs in our phone app, where Stripe must never be offered
 * (App Review Guidelines 3.1.1). True in any version of the app, also one
 * without the store plugin.
 *
 * isNativePlatform() alone only looks for a message handler named "bridge", which
 * the browser inside another app may have too, and our ads open in those. The
 * plugin list is Capacitor's own and is there before the page's first script.
 */
export function inApp(): boolean {
  return Capacitor.isNativePlatform() && "PluginHeaders" in Capacitor;
}

/** Whether a link to that store may be shown. In a browser yes. In a phone app only
 *  to its own: both stores turn an app down that leads to another way to pay. */
export function mayLinkTo(shop: "apple" | "google"): boolean {
  return !inApp() || Capacitor.getPlatform() === (shop === "apple" ? "ios" : "android");
}

/** Whether this version of the app can talk to the App Store. */
export function storeAvailable(): boolean {
  return inApp() && Capacitor.isPluginAvailable("MealbotStore");
}

/**
 * What can be offered, in the order of `ids`. Only a whole month or year: the
 * dialog says "per month" or "per year", and any other length would make that
 * wrong. Empty when the App Store has nothing to say.
 */
export async function loadProducts(ids: string[]): Promise<StoreProduct[]> {
  if (ids.length === 0 || !storeAvailable()) return [];
  try {
    const { products } = await MealbotStore.getProducts({ ids });
    return ids.flatMap((id) =>
      products.filter(
        (p) => p.id === id && p.period.value === 1 && (p.period.unit === "month" || p.period.unit === "year"),
      ),
    );
  } catch (err) {
    console.warn("App Store: products not loaded", err);
    return [];
  }
}

/** A transaction the server did not take. It stays unfinished at Apple. */
export interface Unsettled {
  transaction: StoreTransaction;
  error: unknown;
}

/** Posting the same transaction again may work: no answer, too many tries, or Apple was down. */
export function canRetry({ error }: Unsettled): boolean {
  return !(error instanceof AppleTransactionError) || error.status === 429 || error.status >= 500;
}

/**
 * Posts each transaction to the server, and finishes it at Apple only once the
 * server has it: an unfinished one is what StoreKit hands back at the next
 * launch. Returns the ones the server did not take; never throws.
 */
export async function settle(transactions: StoreTransaction[], move = false): Promise<Unsettled[]> {
  const left: Unsettled[] = [];
  for (const transaction of transactions) {
    try {
      await postAppleTransaction(transaction.jws, move);
    } catch (error) {
      left.push({ transaction, error });
      continue;
    }
    // Not finished only means it comes back and is posted once more.
    await MealbotStore.finish({ transactionId: transaction.id }).catch(() => undefined);
  }
  return left;
}

/** What Apple has for this phone, to the server: at launch and on the plugin's event. */
export async function syncTransactions(): Promise<Unsettled[]> {
  try {
    return await settle((await MealbotStore.currentTransactions()).transactions);
  } catch (err) {
    console.warn("App Store: transactions not read", err);
    return [];
  }
}

/**
 * On a link to Apple's subscription page: in the app, Apple's own sheet opens
 * over the page instead. Everywhere else, and if the sheet fails, it is the link.
 */
export function manageAtApple(e: MouseEvent<HTMLAnchorElement>): void {
  if (!storeAvailable()) return;
  e.preventDefault();
  const { href } = e.currentTarget;
  MealbotStore.manageSubscriptions().catch(() => window.location.assign(href));
}
