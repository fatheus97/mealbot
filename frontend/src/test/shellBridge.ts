/**
 * Our phone apps' side of Capacitor, for tests with the real @capacitor/core:
 * what the native half puts on the window before the page's first script (the
 * "bridge" message handler or Android's own object, the plugin list, nativePromise
 * and nativeCallback).
 * Import it FIRST: a plugin takes its method list when its module loads.
 */
import { vi } from "vitest";

const METHODS = ["getProducts", "purchase", "currentTransactions", "restore", "finish", "manageSubscriptions"];
const STORE = {
  name: "MealbotStore",
  methods: [
    ...METHODS.map((name) => ({ name, rtype: "promise" })),
    { name: "addListener", rtype: "callback" },
    { name: "removeListener", rtype: "callback" },
  ],
};
/** In every version of the app, with or without our own plugins. */
const CORE = { name: "CapacitorCookies", methods: [] };

/** What StoreKit or Play Billing would do. A test gives a method its answer with mockImplementation. */
export const store = {
  getProducts: vi.fn(),
  purchase: vi.fn(),
  currentTransactions: vi.fn(),
  restore: vi.fn(),
  finish: vi.fn(),
  manageSubscriptions: vi.fn(),
};

const listeners = new Map<string, () => void>();
let calls = 0;

const native = {
  nativePromise: (plugin: string, method: keyof typeof store, options: unknown): Promise<unknown> =>
    plugin === "MealbotStore" ? Promise.resolve(store[method](options)) : Promise.resolve(),
  nativeCallback: (
    _plugin: string,
    method: string,
    options: { callbackId?: string },
    callback: () => void,
  ): string => {
    const id = `cb${++calls}`;
    if (method === "removeListener") listeners.delete(options.callbackId ?? "");
    else listeners.set(id, callback);
    return id;
  },
};

const win = window as unknown as {
  webkit?: object;
  androidBridge?: object;
  Capacitor: Record<string, unknown>;
};
win.Capacitor = { ...native };

export const PRODUCTS = [
  { id: "m", price: "129 Kč", period: { unit: "month", value: 1 } },
  { id: "y", price: "999 Kč", period: { unit: "year", value: 1 } },
];

/** What Google Play sells: one product, a base plan per length. */
export const GOOGLE_PRODUCTS = [
  { ...PRODUCTS[0], id: "mealbot:monthly" },
  { ...PRODUCTS[1], id: "mealbot:yearly" },
];

/** "app" is the iPhone's and carries the store plugin, as "android" does; "old app"
 *  is a version without it, "web" is a browser. */
export function runAs(shell: "app" | "android" | "old app" | "web"): void {
  delete win.webkit;
  delete win.androidBridge;
  if (shell === "web") {
    delete win.Capacitor.PluginHeaders;
  } else {
    if (shell === "android") win.androidBridge = {};
    else win.webkit = { messageHandlers: { bridge: {} } };
    const headers = shell === "old app" ? [CORE] : [CORE, STORE];
    win.Capacitor.PluginHeaders = headers;
    // The core remembers a plugin it has once seen, and a test file loads it
    // once. A page in the old app never saw it, so it would answer this.
    win.Capacitor.isPluginAvailable = (name: string) => headers.some((h) => h.name === name);
  }
  listeners.clear();
  for (const method of Object.values(store)) method.mockReset();
  store.getProducts.mockResolvedValue({ products: shell === "android" ? GOOGLE_PRODUCTS : PRODUCTS });
  store.currentTransactions.mockResolvedValue({ transactions: [] });
  store.restore.mockResolvedValue({ transactions: [] });
  store.finish.mockResolvedValue(undefined);
  store.manageSubscriptions.mockResolvedValue(undefined);
  store.purchase.mockResolvedValue({ status: "cancelled" });
}

/** The plugin's transactionsChanged event. */
export const transactionsChanged = () => listeners.forEach((listener) => listener());

runAs("app");
