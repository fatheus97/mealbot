import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isActive, navigate, pathFor, useView, viewFromPath, type View } from "./view";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("screen paths", () => {
  it("maps every screen to a path and back", () => {
    const views: View[] = ["today", "recipe", "plans", "calendar", "cookbook", "new", "fridge", "fridgeItem", "scan", "shopping", "account"];
    for (const view of views) expect(viewFromPath(pathFor(view))).toBe(view);
    expect(pathFor("today")).toBe("/app");
    expect(pathFor("calendar")).toBe("/app/plans/calendar");
    expect(pathFor("recipe")).toBe("/app/recipe");
    expect(pathFor("fridgeItem")).toBe("/app/fridge/item");
    expect(pathFor("scan")).toBe("/app/fridge/scan");
  });

  it("opens Today for the app's own entry points and any unknown path", () => {
    for (const path of ["/", "/app", "/app/", "/app.html", "/app/nope", "/app/plans/x"]) {
      expect(viewFromPath(path)).toBe("today");
    }
    expect(viewFromPath("/app/fridge/")).toBe("fridge");
  });
});

describe("isActive", () => {
  it("lights Fridge for an item of it", () => {
    expect(isActive("fridge", "fridgeItem")).toBe(true);
    expect(isActive("today", "fridgeItem")).toBe(false);
    expect(isActive("fridge", "scan")).toBe(true);
  });
});

describe("useView", () => {
  it("listens to popstate once for all screens, so one Back renders them all in one commit", () => {
    // A browser runs microtasks between event listeners: one listener per
    // screen re-rendered each in a commit of its own (jsdom cannot show the
    // timing itself, so the single listener is what is pinned here).
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const popstate = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === "popstate").length;
    const a = renderHook(() => useView());
    const b = renderHook(() => useView());
    expect(popstate(add)).toBe(1);

    act(() => {
      window.history.replaceState(null, "", "/app/plans");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(a.result.current).toBe("plans");
    expect(b.result.current).toBe("plans");

    a.unmount();
    expect(popstate(remove)).toBe(0);
    b.unmount();
    expect(popstate(remove)).toBe(1);
    add.mockRestore();
    remove.mockRestore();
  });

  it("follows navigate, then the back button", () => {
    window.history.replaceState(null, "", "/app");
    const { result } = renderHook(() => useView());
    expect(result.current).toBe("today");

    act(() => navigate("fridge"));
    expect(result.current).toBe("fridge");
    expect(window.location.pathname).toBe("/app/fridge");

    act(() => {
      window.history.replaceState(null, "", "/app/plans");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(result.current).toBe("plans");
  });

  it("adds a history entry per screen, and none when replacing or staying", () => {
    window.history.replaceState(null, "", "/app");
    const before = window.history.length;
    navigate("plans");
    expect(window.history.length).toBe(before + 1);
    navigate("plans");
    navigate("new", { replace: true });
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe("/app/new");
  });

  it("drops a one-shot query string when it moves", () => {
    window.history.replaceState(null, "", "/app?billing=success");
    navigate("shopping");
    expect(window.location.search).toBe("");
  });

  it("opens every screen at the top, the calendar and the cookbook too", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    window.history.replaceState(null, "", "/app/plans");
    navigate("calendar");
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockClear();
    navigate("cookbook");
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockRestore();
  });
});
