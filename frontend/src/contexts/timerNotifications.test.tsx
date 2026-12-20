import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { CancelOptions, LocalNotificationSchema, ScheduleOptions } from "@capacitor/local-notifications";
import type { PlannedMeal } from "../types";

// The phone's side: what is waiting, what was shown, and what it may show.
const phone = vi.hoisted(() => ({
  display: "granted" as "granted" | "denied" | "prompt",
  answer: "granted" as "granted" | "denied",
  pending: [] as LocalNotificationSchema[],
  delivered: [] as { id: number }[],
  scheduled: [] as LocalNotificationSchema[],
  asked: 0,
  tap: (() => {}) as (id: number) => void,
  inApp: true,
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => phone.inApp, isPluginAvailable: () => phone.inApp },
  registerPlugin: () => ({}),
}));
vi.mock("@capacitor/local-notifications", () => ({
  LocalNotifications: {
    checkPermissions: async () => ({ display: phone.display }),
    requestPermissions: async () => {
      phone.asked += 1;
      phone.display = phone.answer;
      return { display: phone.display };
    },
    getPending: async () => ({ notifications: [...phone.pending] }),
    schedule: async ({ notifications }: ScheduleOptions) => {
      phone.scheduled.push(...notifications);
      phone.pending.push(...notifications);
      return { notifications };
    },
    cancel: async ({ notifications }: CancelOptions) => {
      phone.pending = phone.pending.filter((p) => !notifications.some((n) => n.id === p.id));
    },
    removeAllDeliveredNotifications: async () => {
      phone.delivered = [];
    },
    addListener: async (_event: string, heard: (event: { notification: { id: number } }) => void) => {
      phone.tap = (id) => heard({ notification: { id } });
      return { remove: async () => {} };
    },
  },
}));
// The cooking-temperature box fetches; CookMode.test.tsx covers it.
vi.mock("../components/recipe/CookTemperatures", () => ({ CookTemperatures: () => null }));

import { CookTimerProvider, useReopenTarget } from "./CookTimerContext";
import { CookMode } from "../components/recipe/CookMode";
import { FloatingTimers } from "../components/recipe/FloatingTimers";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";

const KEY = "cookmode:test:0:0";
const MEAL: PlannedMeal = {
  name: "Minestrone",
  meal_type: "soup",
  meal_type_label: "Broth",
  ingredients: [],
  steps: ["Simmer for 10 minutes, then bake for 1 hour 30 minutes"],
  total_time_minutes: 20,
};

const reopened = vi.fn();
function Kitchen() {
  const [open, setOpen] = useState(true);
  useReopenTarget(KEY, () => {
    reopened();
    setOpen(true);
  });
  return open ? <CookMode meal={MEAL} storageKey={KEY} onDone={() => {}} onClose={() => setOpen(false)} /> : null;
}

/** Lets the calls to the phone finish; `ms` also moves the clock. */
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const open = async () => {
  render(
    <CookTimerProvider>
      <Kitchen />
      <FloatingTimers />
    </CookTimerProvider>,
  );
  await settle();
};
let hidden = false;
const setHidden = async (value: boolean) => {
  hidden = value;
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await settle();
};
/** The phone rings on time, whatever the page's own clock is doing. */
const ringOnLockedPhone = (n: LocalNotificationSchema) => {
  vi.setSystemTime(n.schedule!.at!.getTime() + 5000);
  phone.pending = phone.pending.filter((p) => p.id !== n.id);
  phone.delivered.push({ id: n.id });
};

// The page's own alarm: one oscillator a beep.
const beep = vi.fn();
class FakeAudio {
  currentTime = 0;
  state = "running";
  destination = {};
  createOscillator() {
    beep();
    return { frequency: {}, connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
  async close() {}
}

beforeEach(() => {
  Object.assign(phone, { display: "granted", answer: "granted", pending: [], delivered: [], scheduled: [], asked: 0, inApp: true });
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  hidden = false;
  beep.mockClear();
  reopened.mockClear();
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (hidden ? "hidden" : "visible"));
  vi.stubGlobal("AudioContext", FakeAudio);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T17:00:00Z"));
});
afterEach(() => void vi.useRealTimers());

describe("cooking timers on the phone's list", () => {
  it("hands over the end of a timer, with the timer and the meal as its text", async () => {
    await open();
    await click("10 minutes");
    expect(phone.pending).toEqual([{
      id: expect.any(Number),
      title: "10 min timer is done",
      body: "Minestrone",
      schedule: { at: new Date("2026-12-20T17:10:00Z") },
      sound: "timer.wav",
      silent: true,
    }]);
    // A 32-bit integer, or Android refuses it.
    expect(phone.pending[0].id).toBe(phone.pending[0].id | 0);
  });

  it("speaks the app's language, also after a switch while the timer runs", async () => {
    await open();
    await click("1 hour 30 minutes");
    expect(phone.pending.map((n) => n.title)).toEqual(["1 hr 30 min timer is done"]);
    act(() => useLocaleStore.setState({ locale: "cs", explicit: true }));
    await settle();
    // U+00A0 between the number and its unit, as Czech typography has it.
    expect(phone.pending.map((n) => n.title.replaceAll("\u00a0", " "))).toEqual(["Časovač na 1 h 30 min doběhl"]);
  });

  it("schedules each timer once, however long it ticks", async () => {
    await open();
    await click("10 minutes");
    await settle(30_000);
    await click("1 hour 30 minutes");
    await settle(30_000);
    expect(phone.scheduled).toHaveLength(2);
    expect(phone.pending).toHaveLength(2);
  });

  it("takes a paused timer off and puts a resumed one back with its new end", async () => {
    await open();
    await click("10 minutes");
    await settle(60_000);
    await click("Pause");
    expect(phone.pending).toEqual([]);
    await settle(300_000);
    await click("Resume");
    expect(phone.pending.map((n) => n.schedule?.at)).toEqual([new Date("2026-12-20T17:15:00Z")]);
  });

  it("gets the end right when a pause and a resume come before the phone has answered", async () => {
    await open();
    await click("10 minutes");
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    act(() => vi.setSystemTime(new Date("2026-12-20T17:01:00Z")));
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await settle();
    expect(phone.pending.map((n) => n.schedule?.at)).toEqual([new Date("2026-12-20T17:11:00Z")]);
  });

  it("takes a cancelled timer off, and leaves the other one", async () => {
    await open();
    await click("10 minutes");
    await click("1 hour 30 minutes");
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    await settle();
    expect(phone.pending.map((n) => n.title)).toEqual(["1 hr 30 min timer is done"]);
  });

  it("clears what a page that is gone left, without asking for anything", async () => {
    phone.display = "prompt";
    phone.pending = [{ id: 7, title: "Old", body: "Gone" }];
    phone.delivered = [{ id: 6 }];
    await open();
    expect(phone.pending).toEqual([]);
    expect(phone.delivered).toEqual([]);
    expect(phone.asked).toBe(0);
  });

  it("keeps the timer and says why in the console when the phone refuses the call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    vi.spyOn(LocalNotifications, "schedule").mockRejectedValueOnce(new Error("OS-PLUG-LNOT-0010"));
    await open();
    await click("10 minutes");
    expect(warn).toHaveBeenCalledWith("Timer notifications failed", expect.any(Error));
    expect(screen.getByLabelText("Timer 10:00 remaining")).toBeInTheDocument();
    // And the next change tries again.
    await click("1 hour 30 minutes");
    expect(phone.pending).toHaveLength(2);
  });
});

describe("when the time is up", () => {
  it("in front, the page rings and nothing is left to ring on the phone", async () => {
    await open();
    await click("10 minutes");
    // The page rounds to the second, so it may be done just before the phone is.
    await settle(600_000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).toHaveBeenCalled();
    expect(phone.pending).toEqual([]);
  });

  it("does not take the notification back when a hidden page sees the end first", async () => {
    await open();
    await click("10 minutes");
    await setHidden(true);
    await settle(600_000);
    expect(phone.pending).toHaveLength(1);
  });

  it("after a tap on it, shows the timer in its recipe and does not ring again", async () => {
    await open();
    await click("10 minutes");
    await click("Close cooking mode");
    await setHidden(true);
    ringOnLockedPhone(phone.pending[0]);
    act(() => phone.tap(phone.scheduled[0].id));
    await setHidden(false);
    expect(screen.getByRole("dialog", { name: "Minestrone" })).toBeInTheDocument();
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).not.toHaveBeenCalled();
  });

  it("rings in the page, as before, when the app is opened without a tap on it", async () => {
    await open();
    await click("10 minutes");
    await setHidden(true);
    ringOnLockedPhone(phone.pending[0]);
    await setHidden(false);
    expect(beep).toHaveBeenCalled();
    // Seen in the page now, so it leaves the phone's list of notifications.
    expect(phone.delivered).toEqual([]);
  });

  it("stays in an open cook mode instead of opening another one over it", async () => {
    await open();
    await click("10 minutes");
    act(() => phone.tap(phone.scheduled[0].id));
    await settle();
    expect(reopened).not.toHaveBeenCalled();
  });

  it("ignores a tap on a notification of a page that is gone", async () => {
    await open();
    await click("10 minutes");
    await click("Close cooking mode");
    act(() => phone.tap(7));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("permission", () => {
  const NOTE = /will not ring on a locked phone/;

  it("is asked for with the first timer, once", async () => {
    phone.display = "prompt";
    await open();
    expect(phone.asked).toBe(0);
    await click("10 minutes");
    expect(phone.asked).toBe(1);
    expect(phone.pending).toHaveLength(1);
    await click("1 hour 30 minutes");
    expect(phone.asked).toBe(1);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("refused: the timer runs, one sentence says so, and nobody asks again", async () => {
    phone.display = "prompt";
    phone.answer = "denied";
    await open();
    await click("10 minutes");
    await settle(1000);
    expect(screen.getByLabelText("Timer 9:59 remaining")).toBeInTheDocument();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(phone.scheduled).toEqual([]);
    await click("1 hour 30 minutes");
    expect(phone.asked).toBe(1);
    // In the bubble too, where a timer started from a recipe's steps lives.
    await click("Close cooking mode");
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    await click("Dismiss");
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("the sentence can be put away in cook mode, for the next timer as well", async () => {
    phone.display = "denied";
    await open();
    await click("10 minutes");
    await click("Dismiss");
    await click("1 hour 30 minutes");
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("allowed later in the phone's Settings: the running timer rings after all", async () => {
    phone.display = "denied";
    await open();
    await click("10 minutes");
    await setHidden(true);
    phone.display = "granted";
    await setHidden(false);
    expect(phone.pending).toHaveLength(1);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("says it in Czech too", async () => {
    phone.display = "denied";
    useLocaleStore.setState({ locale: "cs", explicit: true });
    await open();
    await click("10 minutes");
    expect(screen.getByText(/Na zamčeném telefonu časovače nezazvoní/)).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
    await click("Zavřít režim vaření");
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});

it("calls nothing outside the app", async () => {
  phone.inApp = false;
  phone.display = "prompt";
  phone.pending = [{ id: 7, title: "Old", body: "Gone" }];
  await open();
  await click("10 minutes");
  await setHidden(true);
  await setHidden(false);
  expect(phone.asked).toBe(0);
  expect(phone.scheduled).toEqual([]);
  expect(phone.pending).toHaveLength(1);
});
