import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Whether the page runs in the app, where the timers are in localStorage.
let app = false;
vi.mock("../appstore/mealbotStore", () => ({ inApp: () => app }));

import { CookTimerProvider, useOptionalCookTimerActions, useReopenTarget } from "./CookTimerContext";
import { FloatingTimers } from "../components/recipe/FloatingTimers";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";

const KEY = "mealbot_timers";
const SOUP = "cookmode:1:0:0";
const reopened = vi.fn();

function Recipe() {
  const timers = useOptionalCookTimerActions();
  useReopenTarget(SOUP, reopened);
  return (
    <>
      <button onClick={() => timers?.start(600, "Soup", SOUP)}>Start soup</button>
      <button onClick={() => timers?.start(1200, "Bread")}>Start bread</button>
    </>
  );
}
const page = (owner: number | null) => (
  <CookTimerProvider owner={owner}>
    <Recipe />
    <FloatingTimers />
  </CookTimerProvider>
);
/** The page goes, some time passes, and it is loaded again. */
const reload = (awayMs = 0, owner: number | null = 1) => {
  cleanup();
  vi.setSystemTime(Date.now() + awayMs);
  return render(page(owner));
};
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const bubble = (label: string) => screen.queryByRole("group", { name: `Timer for ${label}` });
const left = (clock: string) => screen.queryByLabelText(`Timer ${clock} remaining`);
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// The page's own alarm: one oscillator a beep, and a browser that keeps a page
// silent until somebody clicks in it.
const beep = vi.fn();
let audioState = "running";
class FakeAudio {
  currentTime = 0;
  destination = {};
  get state() {
    return audioState;
  }
  async resume() {
    if (clicked) audioState = "running";
  }
  createOscillator() {
    beep();
    return { frequency: {}, connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
  async close() {}
}
let clicked = false;

// Every browser notification the page sends.
const announced = vi.fn();
class FakeNotification {
  static permission = "granted";
  constructor(title: string, { body }: { body: string }) {
    announced(title, body);
  }
}

beforeEach(() => {
  app = false;
  audioState = "running";
  clicked = false;
  beep.mockClear();
  announced.mockClear();
  reopened.mockClear();
  vi.stubGlobal("AudioContext", FakeAudio);
  vi.stubGlobal("Notification", FakeNotification);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T17:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, "Notification");
  Reflect.deleteProperty(globalThis, "AudioContext");
});

describe("a timer after a reload", () => {
  it("runs on, with the right time left and the way back to its recipe", () => {
    render(page(1));
    click("Start soup");
    tick(5000);
    reload(3 * MINUTE);
    expect(left("6:55")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to cooking Soup" }));
    expect(reopened).toHaveBeenCalledTimes(1);
    // And it counts on from there.
    tick(5000);
    expect(left("6:50")).toBeInTheDocument();
  });

  it("stays paused, and can be resumed", () => {
    render(page(1));
    click("Start soup");
    tick(MINUTE);
    click("Pause");
    reload(HOUR);
    expect(left("9:00")).toBeInTheDocument();
    click("Resume");
    tick(MINUTE);
    expect(left("8:00")).toBeInTheDocument();
  });

  it("rings when it ended while the page was gone, and is announced once", () => {
    render(page(1));
    click("Start soup");
    reload(30 * MINUTE);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).toHaveBeenCalled();
    expect(announced).toHaveBeenCalledTimes(1);
    reload(MINUTE);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it("is announced in the person's language", () => {
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    onTestFinished(() => void useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }));
    render(page(1));
    click("Start soup");
    tick(10 * MINUTE);
    expect(announced).toHaveBeenCalledWith(expect.stringMatching(/^Časovač na 10\smin doběhl$/), "Soup");
  });

  it("does not come back once it was dismissed", () => {
    render(page(1));
    click("Start soup");
    click("Cancel the timer for Soup");
    expect(sessionStorage.length).toBe(0);
    reload();
    expect(bubble("Soup")).toBeNull();
  });

  it("is not mistaken for a new one", () => {
    render(page(1));
    click("Start soup");
    reload();
    click("Start bread");
    click("Cancel the timer for Soup");
    expect(bubble("Soup")).toBeNull();
    expect(bubble("Bread")).toBeInTheDocument();
  });

  it.each([
    ["ended 59 minutes ago", () => {}, 10 * MINUTE + 59 * MINUTE, true],
    ["ended 61 minutes ago", () => {}, 10 * MINUTE + 61 * MINUTE, false],
    ["was already done, 61 minutes ago", () => tick(10 * MINUTE), 61 * MINUTE, false],
    ["was paused 11 hours ago", () => click("Pause"), 11 * HOUR, true],
    ["was paused 13 hours ago", () => click("Pause"), 13 * HOUR, false],
  ])("that %s", (_, then, away, back) => {
    render(page(1));
    click("Start soup");
    then();
    beep.mockClear();
    reload(away);
    expect(bubble("Soup") !== null).toBe(back);
    if (back) return;
    // Dropped for good, and without a sound.
    expect(sessionStorage.length).toBe(0);
    expect(beep).not.toHaveBeenCalled();
  });

  it.each([
    ["pause", () => click("Pause"), 11 * HOUR, 2 * HOUR],
    ["end", () => {}, 50 * MINUTE, 30 * MINUTE],
  ])("is as old as its %s, however often the page is loaded", (_, then, away, again) => {
    render(page(1));
    click("Start soup");
    then();
    reload(away);
    expect(bubble("Soup")).toBeInTheDocument();
    reload(again);
    expect(bubble("Soup")).toBeNull();
  });

  it("is heard again after the first click, in a browser that mutes a page until then", async () => {
    render(page(1));
    click("Start soup");
    audioState = "suspended";
    reload(9 * MINUTE);
    tick(2 * MINUTE);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    // Beeps started on a suspended context would all sound at once later.
    expect(beep).not.toHaveBeenCalled();
    clicked = true;
    fireEvent.click(document.body);
    tick(900);
    expect(beep).toHaveBeenCalledTimes(1);
  });
});

describe("where the timers are kept", () => {
  it.each([
    ["the tab, in a browser", false],
    ["the phone, in the app, which iOS can end whole", true],
  ])("%s", (_, inApp) => {
    app = inApp;
    render(page(1));
    click("Start soup");
    expect([sessionStorage.length, localStorage.length]).toEqual(inApp ? [0, 1] : [1, 0]);
    reload(MINUTE);
    expect(left("9:00")).toBeInTheDocument();
  });

  it("is written when something changes, not on every tick", () => {
    render(page(1));
    click("Start soup");
    const write = vi.spyOn(sessionStorage, "setItem");
    tick(MINUTE);
    expect(left("9:00")).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    click("Pause");
    expect(write).toHaveBeenCalledTimes(1);
  });

  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  it("may refuse every call, and the timer still runs", () => {
    for (const call of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(sessionStorage, call).mockImplementation(blocked);
    }
    render(page(1));
    click("Start soup");
    tick(MINUTE);
    expect(left("9:00")).toBeInTheDocument();
    click("Cancel the timer for Soup");
    expect(bubble("Soup")).toBeNull();
  });

  it("may be switched off as a whole, and the timer still runs", () => {
    const off = vi.spyOn(window, "sessionStorage", "get").mockImplementation(blocked);
    render(page(1));
    click("Start soup");
    tick(MINUTE);
    expect(left("9:00")).toBeInTheDocument();
    // Before the cleanup of every test, which reads it.
    off.mockRestore();
  });

  it("keeps nothing rather than something old when it is full", () => {
    render(page(1));
    click("Start soup");
    vi.spyOn(sessionStorage, "setItem").mockImplementation(blocked);
    click("Pause");
    reload(HOUR);
    // The running timer stored before the pause would ring now.
    expect(bubble("Soup")).toBeNull();
  });
});

describe("whose the timers are", () => {
  it("only the account's that started them, on the next page too", () => {
    render(page(1));
    click("Start soup");
    reload(MINUTE, 2);
    expect(bubble("Soup")).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it.each([["signed out", null], ["another account", 2]])("they end with the session: %s", (_, next) => {
    const { rerender } = render(page(1));
    click("Start soup");
    tick(10 * MINUTE);
    expect(beep).toHaveBeenCalled();
    rerender(page(next));
    expect(bubble("Soup")).toBeNull();
    expect(sessionStorage.length).toBe(0);
    beep.mockClear();
    tick(5000);
    expect(beep).not.toHaveBeenCalled();
    reload(0, 1);
    expect(bubble("Soup")).toBeNull();
  });
});

describe("what is read back", () => {
  const now = new Date("2026-12-20T17:00:00Z").getTime();
  const running = { id: 1, label: "Soup", total: 600, endsAt: now + 5 * MINUTE };
  const paused = { id: 2, label: "Bread", total: 600, remaining: 300, endsAt: null, stoppedAt: now };
  const put = (value: unknown) =>
    sessionStorage.setItem(KEY, typeof value === "string" ? value : JSON.stringify(value));

  it("is taken when it is right", () => {
    put({ owner: 1, timers: [running, paused] });
    render(page(1));
    expect(bubble("Soup")).toBeInTheDocument();
    expect(bubble("Bread")).toBeInTheDocument();
  });

  // One bad timer drops them all: whatever wrote it is not this code.
  const beside = (bad: object) => ({ owner: 1, timers: [running, { ...paused, ...bad }] });
  it.each<[string, unknown]>([
    ["no JSON", "{"],
    ["null", "null"],
    ["a list", []],
    ["no timers", { owner: 1 }],
    ["timers that are no list", { owner: 1, timers: { length: 1 } }],
    ["no owner", { timers: [running] }],
    ["an owner of another type", { owner: "1", timers: [running] }],
    ["a timer that is null", { owner: 1, timers: [running, null] }],
    ["the same id twice", beside({ id: 1 })],
    ["an id that is no number", beside({ id: "2" })],
    ["an id that is no whole number", beside({ id: 2.5 })],
    ["an id too long for a notification", beside({ id: 2 ** 31 })],
    ["an id below nothing", beside({ id: -2 })],
    ["a label that is no text", beside({ label: { toString: 1 } })],
    ["a way back that is no text", beside({ reopenKey: 1 })],
    ["no length", beside({ total: 0, remaining: 0 })],
    ["a length over the limit", beside({ total: 6 * 3600 + 1 })],
    ["a length that is no number", beside({ total: "600" })],
    ["more left than its length", beside({ remaining: 601 })],
    ["less than nothing left", beside({ remaining: -1 })],
    ["a pause of no date", beside({ stoppedAt: undefined })],
    ["a pause in the far future", beside({ stoppedAt: now + 7 * HOUR })],
    ["an end in the far future", beside({ endsAt: now + 7 * HOUR })],
    ["an end that is no number", beside({ endsAt: "soon" })],
    ["an endless end", JSON.stringify(beside({ endsAt: 1 })).replace('"endsAt":1,', '"endsAt":1e999,')],
  ])("is dropped when it is not: %s", (_, value) => {
    put(value);
    render(page(1));
    expect(screen.queryAllByRole("group")).toEqual([]);
    expect(sessionStorage.length).toBe(0);
    // And a timer works as ever.
    click("Start soup");
    expect(left("10:00")).toBeInTheDocument();
  });
});
