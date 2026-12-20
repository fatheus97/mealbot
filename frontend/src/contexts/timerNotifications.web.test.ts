import { afterEach, describe, expect, it } from "vitest";
import { Capacitor } from "@capacitor/core";
import { canNotify } from "./timerNotifications";

// No mock here: the real core and the real package have to say where the
// notifications are, or an upgrade of either could make every browser ask its
// visitors for permission.

/** What the iPhone app gives the page: the bridge, and the names of its plugins. */
function inApp(plugins: string[]) {
  Object.assign(globalThis, { webkit: { messageHandlers: { bridge: {} } } });
  Object.assign(Capacitor, { PluginHeaders: plugins.map((name) => ({ name, methods: [] })) });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "webkit");
  Reflect.deleteProperty(Capacitor, "PluginHeaders");
});

describe("canNotify with the real Capacitor", () => {
  it("is off in a browser, although the package offers notifications there", () => {
    expect(Capacitor.isPluginAvailable("LocalNotifications")).toBe(true);
    expect(canNotify()).toBe(false);
  });

  it("is off in an app built before it had the plugin", () => {
    inApp(["MealHealth"]);
    expect(Capacitor.isNativePlatform()).toBe(true);
    expect(canNotify()).toBe(false);
  });

  it("is on in an app with the plugin", () => {
    inApp(["MealHealth", "LocalNotifications"]);
    expect(canNotify()).toBe(true);
  });
});
