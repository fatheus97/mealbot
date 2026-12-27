/**
 * The subscription in our phone apps: the web half. The native half is the
 * MealbotStore plugin, which only the apps carry: StoreKit 2 on the iPhone, Play
 * Billing on Android. The contract both have to keep, errors and threads included,
 * is in docs/mobile-apps.md, "The MealbotStore plugin"; the types here are the same
 * thing for the compiler.
 */
import type { MouseEvent } from "react";
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { StoreTransactionError, postStoreTransaction } from "../api";
import type { AuthLoginResponse } from "../types";

export interface StoreProduct {
  /** Google has a product with base plans: both, as "product:base-plan". */
  id: string;
  /** The store's own text in the customer's currency, never ours. */
  price: string;
  period: { unit: "day" | "week" | "month" | "year"; value: number };
}

export interface StoreTransaction {
  id: string;
  /** What our server asks the store with: Apple's signed text, or Google's
   *  purchase token. Only the server reads it. */
  proof: string;
}

type PurchaseResult =
  | { status: "purchased"; transaction: StoreTransaction }
  | { status: "cancelled" }
  /** Ask to Buy, or the money is still on its way. The transaction comes later, with the event. */
  | { status: "pending" };

interface MealbotStorePlugin {
  getProducts(options: { ids: string[] }): Promise<{ products: StoreProduct[] }>;
  purchase(options: { productId: string; appAccountToken: string }): Promise<PurchaseResult>;
  currentTransactions(): Promise<{ transactions: StoreTransaction[] }>;
  /** Apple asks for the account password, so only after a tap. Code CANCELLED when it is dismissed. */
  restore(): Promise<{ transactions: StoreTransaction[] }>;
  finish(options: { transactionId: string }): Promise<void>;
  /** iPhone only. Google's page is a link that opens Google Play. */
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

/** The store of the phone this page runs on. Says nothing in a browser. */
export function thisShop(): "apple" | "google" {
  return Capacitor.getPlatform() === "android" ? "google" : "apple";
}

/** What this account may buy in the phone's store: the ids, and the token a purchase
 *  is tied to the account with. Nothing when the server gave no token. */
export function offerFor(
  profile: Pick<
    AuthLoginResponse,
    "apple_purchase_token" | "apple_product_ids" | "google_account_token" | "google_product_id" | "google_base_plan_ids"
  >,
): { token: string | null; ids: string[] } {
  const google = thisShop() === "google";
  const token = (google ? profile.google_account_token : profile.apple_purchase_token) ?? null;
  if (!token) return { token, ids: [] };
  return {
    token,
    ids: google
      ? (profile.google_base_plan_ids ?? []).map((plan) => `${profile.google_product_id}:${plan}`)
      : (profile.apple_product_ids ?? []),
  };
}

/** Whether a link to that store may be shown. In a browser yes. In a phone app only
 *  to its own: both stores turn an app down that leads to another way to pay. */
export function mayLinkTo(shop: "apple" | "google"): boolean {
  return !inApp() || thisShop() === shop;
}

/** Whether this version of the app can talk to its store. */
export function storeAvailable(): boolean {
  return inApp() && Capacitor.isPluginAvailable("MealbotStore");
}

/**
 * What can be offered, in the order of `ids`. Only a whole month or year: the
 * dialog says "per month" or "per year", and any other length would make that
 * wrong. Empty when the store has nothing to say.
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
    console.warn("Store: products not loaded", err);
    return [];
  }
}

/** A transaction the server did not take. The store gives it to us again. */
export interface Unsettled {
  transaction: StoreTransaction;
  error: unknown;
}

/** Posting the same transaction again may work: no answer, too many tries, the store
 *  was down, or Google still waits for the money (202). */
export function canRetry({ error }: Unsettled): boolean {
  return !(error instanceof StoreTransactionError) || [202, 429].includes(error.status) || error.status >= 500;
}

/**
 * Posts each transaction to the server, and finishes it at Apple only once the
 * server has it: an unfinished one is what StoreKit hands back at the next
 * launch. (At Google the server does that itself.) Returns the ones the server did
 * not take; never throws.
 */
export async function settle(transactions: StoreTransaction[], move = false): Promise<Unsettled[]> {
  const left: Unsettled[] = [];
  for (const transaction of transactions) {
    try {
      await postStoreTransaction(thisShop(), transaction.proof, move);
    } catch (error) {
      left.push({ transaction, error });
      continue;
    }
    // Not finished only means it comes back and is posted once more.
    await MealbotStore.finish({ transactionId: transaction.id }).catch(() => undefined);
  }
  return left;
}

/** What the store has for this phone, to the server: at launch and on the plugin's event. */
export async function syncTransactions(): Promise<Unsettled[]> {
  try {
    return await settle((await MealbotStore.currentTransactions()).transactions);
  } catch (err) {
    console.warn("Store: transactions not read", err);
    return [];
  }
}

/** On the window: somebody was in Apple's sheet, so what the store has may have changed. */
export const STORE_VISITED = "mealbot:store-visited";

/**
 * On a link to Apple's subscription page: in the app, Apple's own sheet opens
 * over the page instead. Everywhere else, and if the sheet fails, it is the link.
 *
 * Nothing tells the page that the sheet is closed: it never leaves the screen, a
 * cancellation is no transaction, and Apple does not say whether the call ends as
 * the sheet opens or closes. So the store is read a few times, or Settings would
 * still say "renews" to somebody who has just cancelled.
 */
export function manageAtApple(e: MouseEvent<HTMLAnchorElement>): void {
  if (!storeAvailable()) return;
  e.preventDefault();
  const { href } = e.currentTarget;
  MealbotStore.manageSubscriptions().then(
    () => {
      for (const seconds of [0, 5, 20, 60]) {
        window.setTimeout(() => window.dispatchEvent(new Event(STORE_VISITED)), seconds * 1000);
      }
    },
    () => window.location.assign(href),
  );
}
