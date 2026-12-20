import { afterEach, describe, expect, it } from "vitest";
import { inApp, storeAvailable } from "./mealbotStore";

// The real @capacitor/core, loaded as in a browser: no plugin list yet. What each
// page answers is then only what the native half put on its window.
const win = window as unknown as { webkit?: object; Capacitor: { PluginHeaders?: { name: string; methods: object[] }[] } };
const bridge = { messageHandlers: { bridge: {} } };

afterEach(() => {
  delete win.webkit;
  delete win.Capacitor.PluginHeaders;
});

describe("where this page runs", () => {
  it("is not the app in a browser", () => {
    expect([inApp(), storeAvailable()]).toEqual([false, false]);
  });

  it("is not the app in another app's browser that happens to have a handler named bridge", () => {
    // Our ads open in those. Taken for the app, they would lose the Stripe paywall.
    win.webkit = bridge;
    expect([inApp(), storeAvailable()]).toEqual([false, false]);
  });

  it("is the app in a version from before the store plugin", () => {
    win.webkit = bridge;
    win.Capacitor.PluginHeaders = [{ name: "MealHealth", methods: [] }];
    expect([inApp(), storeAvailable()]).toEqual([true, false]);
  });

  it("is the app with the store plugin", () => {
    win.webkit = bridge;
    win.Capacitor.PluginHeaders = [{ name: "MealbotStore", methods: [] }];
    expect([inApp(), storeAvailable()]).toEqual([true, true]);
  });
});
