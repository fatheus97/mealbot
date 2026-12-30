import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { CancelOptions, LocalNotificationSchema, ScheduleOptions } from "@capacitor/local-notifications";
import type { PlannedMeal } from "../types";

// The phone's side: what is waiting, what was shown, and what it may show.
const phone = vi.hoisted(() => ({
  display: "granted" as "granted" | "denied" | "prompt" | "prompt-with-rationale",
  answer: "granted" as "granted" | "denied",
  pending: [] as LocalNotificationSchema[],
  delivered: [] as { id: number }[],
  scheduled: [] as LocalNotificationSchema[],
  asked: 0,
  // What the plugin remembers of each notification (its `silent`), until the
  // app is closed. The phone keeps the notification itself.
  known: [] as number[],
  // A tap waits for the page to listen, as in the plugin.
  tapped: null as { id: number } | null,
  tap: (() => {}) as (id: number) => void,
  inApp: true,
  platform: "ios" as "ios" | "android",
  exact: "granted" as "granted" | "denied",
  broken: false,
  channels: [] as { id: string; name: string; sound?: string }[],
  // iOS 26 and later: what it answered when asked for alarms. An older app has
  // no such thing, and an older iPhone has the plugin but no alarms.
  alarmsAllowed: null as boolean | "too old" | null,
  alarms: [] as { id: number; at: number; title: string; stop: string; open: string }[],
  // Android: the timers whose alarm is an alarm clock. An older app has no such thing.
  clocks: null as { id: number; at: number }[] | null,
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => phone.inApp, isPluginAvailable: (name: string) => phone.inApp && (name !== "MealTimer" || phone.alarmsAllowed !== null) && (name !== "TimerAlarm" || phone.clocks !== null), getPlatform: () => phone.platform, PluginHeaders: [] },
  registerPlugin: () => ({
    // As TimerAlarm.java: only for a timer the notifications plugin has set.
    ringOnTime: async ({ id, at }: { id: number; at: number }) => {
      if (!phone.pending.some((p) => p.id === id)) throw new Error("No such timer");
      phone.clocks!.push({ id, at });
    },
    // As MealTimerPlugin.swift: what is neither wanted nor kept goes.
    setAlarms: async ({ timers, keep }: { timers: typeof phone.alarms; keep: number[] }) => {
      if (phone.broken) throw new Error("the phone said no");
      const kept = phone.alarms.filter((a) => keep.includes(a.id));
      const allowed = phone.alarmsAllowed === true;
      phone.alarms = allowed ? [...kept, ...timers] : kept;
      return phone.alarmsAllowed === false ? { allowed, refused: true } : { allowed };
    },
  }),
}));
vi.mock("@capacitor/local-notifications", () => ({
  LocalNotifications: {
    checkPermissions: async () => ({ display: phone.display }),
    requestPermissions: async () => {
      phone.asked += 1;
      phone.display = phone.answer;
      return { display: phone.display };
    },
    checkExactNotificationSetting: async () => ({ exact_alarm: phone.exact }),
    changeExactNotificationSetting: async () => ({ exact_alarm: (phone.exact = "granted") }),
    createChannel: async (channel: { id: string; name: string; sound?: string }) => {
      phone.channels = phone.channels.filter((c) => c.id !== channel.id).concat(channel);
    },
    getDeliveredNotifications: async () => ({ notifications: [...phone.delivered] }),
    getPending: async () => ({ notifications: [...phone.pending] }),
    schedule: async ({ notifications }: ScheduleOptions) => {
      if (phone.broken) throw new Error("the phone said no");
      phone.scheduled.push(...notifications);
      phone.known.push(...notifications.map((n) => n.id));
      // One with the same id takes the place of the one that waits.
      phone.pending = phone.pending.filter((p) => !notifications.some((n) => n.id === p.id)).concat(notifications);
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
      if (phone.tapped) heard({ notification: phone.tapped });
      phone.tapped = null;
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
/** `ready`: the recipe is there. After a cold start it loads first. */
function Kitchen({ cooking = true, ready = true }: { cooking?: boolean; ready?: boolean }) {
  const [open, setOpen] = useState(cooking);
  useReopenTarget(KEY, () => {
    reopened();
    setOpen(true);
  }, ready);
  return open ? <CookMode meal={MEAL} storageKey={KEY} onDone={() => {}} onClose={() => setOpen(false)} /> : null;
}

/** Lets the calls to the phone finish; `ms` also moves the clock. */
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const page = (kitchen: { cooking?: boolean; ready?: boolean } = {}, owner = 1) => (
  <CookTimerProvider owner={owner}>
    <Kitchen {...kitchen} />
    <FloatingTimers />
  </CookTimerProvider>
);
const open = async () => {
  render(page());
  await settle();
};
/** iOS ends the app while it is in the background. */
const endApp = async () => {
  await setHidden(true);
  cleanup();
  phone.known = [];
  hidden = false;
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
/** Ringing, it is swiped away on the lock screen. */
const swipeAway = () => {
  phone.delivered = [];
};
/** The app starts with a tap on `n`, and the recipe is still loading. */
const startFromTap = async (n: LocalNotificationSchema) => {
  phone.tapped = { id: n.id };
  const { rerender } = render(page({ cooking: false, ready: false }));
  await settle();
  return () => {
    rerender(page({ cooking: false }));
    return settle();
  };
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
  Object.assign(phone, { display: "granted", answer: "granted", pending: [], delivered: [], scheduled: [], known: [], tapped: null, asked: 0, inApp: true, platform: "ios", exact: "granted", broken: false, channels: [], alarmsAllowed: null, alarms: [], clocks: null });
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
      schedule: { at: new Date("2026-12-20T17:10:00Z"), allowWhileIdle: true },
      sound: "timer.wav",
      silent: true,
      interruptionLevel: "timeSensitive",
      channelId: "timers",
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

  it("has each timer once, and is left alone while they tick", async () => {
    await open();
    await click("10 minutes");
    const calls = phone.scheduled.length;
    await settle(30_000);
    expect(phone.scheduled).toHaveLength(calls);
    await click("1 hour 30 minutes");
    await settle(30_000);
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

  it("hands over the next timer though the phone does not say what it has rung for", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    await open();
    await click("10 minutes");
    await settle(600_000);
    vi.spyOn(LocalNotifications, "getDeliveredNotifications").mockRejectedValue(new Error("no list"));
    await click("1 hour 30 minutes");
    expect(phone.pending).toHaveLength(1);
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

  it.each(["is still there", "was swiped away"])("opened without a tap, does not ring again: the notification %s", async (what) => {
    await open();
    await click("10 minutes");
    await setHidden(true);
    ringOnLockedPhone(phone.pending[0]);
    if (what === "was swiped away") swipeAway();
    await setHidden(false);
    await settle(3000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).not.toHaveBeenCalled();
    // Seen in the page now, so it leaves the phone's list of notifications.
    expect(phone.delivered).toEqual([]);
  });

  it("rings for a timer that ends in front after another one has rung on the phone", async () => {
    await open();
    await click("10 minutes");
    await click(/1 hour 30 minutes/);
    await setHidden(true);
    ringOnLockedPhone(phone.pending[0]);
    await setHidden(false);
    await settle(3000);
    expect(beep).not.toHaveBeenCalled();
    await settle(80 * 60_000);
    expect(beep).toHaveBeenCalled();
  });

  it("goes on ringing in front for a timer that ended there before the phone was locked", async () => {
    await open();
    await click("10 minutes");
    await settle(600_000);
    await setHidden(true);
    beep.mockClear();
    await setHidden(false);
    await settle(1000);
    expect(beep).toHaveBeenCalled();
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

describe("after iOS has ended the app", () => {
  it("a timer that still runs has one notification, the one that was there", async () => {
    await open();
    await click("10 minutes");
    const [before] = phone.pending;
    await endApp();
    vi.setSystemTime(new Date("2026-12-20T17:04:00Z"));
    render(page({ cooking: false }));
    await settle();
    expect(screen.getByLabelText("Timer 6:00 remaining")).toBeInTheDocument();
    expect(phone.pending).toEqual([before]);
    // Handed over again: the plugin has forgotten that it is silent in front,
    // and the page and the phone would both ring.
    expect(phone.known).toEqual([before.id]);
  });

  it("a new timer gets a notification of its own beside it", async () => {
    await open();
    await click("10 minutes");
    await endApp();
    await open();
    await click("1 hour 30 minutes");
    expect(new Set(phone.pending.map((n) => n.id)).size).toBe(2);
  });

  it("a tap on the notification is the answer to it and leads to the recipe, once it has loaded", async () => {
    await open();
    await click("10 minutes");
    const [rung] = phone.pending;
    await endApp();
    ringOnLockedPhone(rung);
    const recipeLoads = await startFromTap(rung);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    beep.mockClear();
    await settle(3000);
    expect(beep).not.toHaveBeenCalled();
    expect(reopened).not.toHaveBeenCalled();
    await recipeLoads();
    expect(screen.getByRole("dialog", { name: "Minestrone" })).toBeInTheDocument();
    // Still the answer after the next start.
    await endApp();
    render(page({ cooking: false }));
    await settle(3000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).not.toHaveBeenCalled();
  });

  it("a recipe that comes long after the tap stays closed", async () => {
    await open();
    await click("10 minutes");
    const [rung] = phone.pending;
    await endApp();
    ringOnLockedPhone(rung);
    const recipeLoads = await startFromTap(rung);
    await settle(11_000);
    await recipeLoads();
    expect(reopened).not.toHaveBeenCalled();
  });

  it("does not ring again when the app is opened without a tap", async () => {
    await open();
    await click("10 minutes");
    const [rung] = phone.pending;
    await endApp();
    ringOnLockedPhone(rung);
    render(page({ cooking: false }));
    await settle();
    await settle(3000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).not.toHaveBeenCalled();
    expect(phone.delivered).toEqual([]);
  });

  it("a tap on a notification that is hours old opens nothing", async () => {
    await open();
    await click("10 minutes");
    const [rung] = phone.pending;
    await endApp();
    ringOnLockedPhone(rung);
    vi.setSystemTime(new Date("2026-12-20T20:00:00Z"));
    const recipeLoads = await startFromTap(rung);
    await recipeLoads();
    expect(reopened).not.toHaveBeenCalled();
    expect(screen.queryByText(/time's up/i)).toBeNull();
  });
});

it("another account takes the notifications of the one before off the phone", async () => {
  const { rerender } = render(page());
  await settle();
  await click("10 minutes");
  expect(phone.pending).toHaveLength(1);
  rerender(page({}, 2));
  await settle();
  expect(phone.pending).toEqual([]);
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

// Android rings with the app in front as well, and lets a hidden page run on.
it("hidden on an iPhone, the page stays quiet for as long as it still runs", async () => {
  await open();
  await click("10 minutes");
  await setHidden(true);
  await settle(660_000);
  expect(beep).not.toHaveBeenCalled();
});

describe("as alarms, on iOS 26 and later", () => {
  beforeEach(() => {
    phone.alarmsAllowed = true;
  });

  it("the phone gets an alarm, no notification, and is asked one question only", async () => {
    phone.display = "prompt";
    await open();
    await click("10 minutes");
    expect(phone.alarms).toEqual([
      { id: expect.any(Number), at: Date.parse("2026-12-20T17:10:00Z"), title: "10 min: Minestrone", stop: "Stop", open: "Open" },
    ]);
    expect(phone.scheduled).toEqual([]);
    expect(phone.asked).toBe(0);
    expect(screen.queryByText(/will not ring/)).toBeNull();
  });

  it("speaks Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    await open();
    await click("10 minutes");
    expect(phone.alarms).toEqual([
      expect.objectContaining({ title: "10 min: Minestrone", stop: "Zastavit", open: "Otevřít" }),
    ]);
  });

  it("the page is quiet, and leaves the alarm alone until the timer is dismissed", async () => {
    await open();
    await click("10 minutes");
    await settle(600_000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(phone.alarms).toHaveLength(1);
    expect(beep).not.toHaveBeenCalled();
    await click(/^Dismiss/);
    expect(phone.alarms).toEqual([]);
  });

  it("a paused timer has no alarm, and gets a later one when it goes on", async () => {
    await open();
    await click("10 minutes");
    await settle(60_000);
    await click(/^Pause/);
    expect(phone.alarms).toEqual([]);
    await settle(60_000);
    await click(/^Resume/);
    expect(phone.alarms.map((a) => a.at)).toEqual([Date.parse("2026-12-20T17:11:00Z")]);
  });

  it("stopped on the locked phone, it does not ring again when the app starts", async () => {
    await open();
    await click("10 minutes");
    await endApp();
    vi.setSystemTime(new Date("2026-12-20T17:12:00Z"));
    phone.alarms = [];
    render(page({ cooking: false }));
    await settle(2000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).not.toHaveBeenCalled();
  });

  it("alarms switched off in Settings while a timer runs: the page rings for it again", async () => {
    await open();
    await click("10 minutes");
    await setHidden(true);
    Object.assign(phone, { alarmsAllowed: false, alarms: [] });
    await setHidden(false);
    await settle(600_000);
    expect(beep).toHaveBeenCalled();
  });

  it.each([
    ["the person said no", () => void (phone.alarmsAllowed = false)],
    ["the alarm failed", () => void vi.spyOn(console, "warn").mockImplementation(() => {})],
  ])("%s: a notification as before, and the page rings in front", async (why, prepare) => {
    prepare();
    phone.broken = why === "the alarm failed";
    await open();
    await click("10 minutes");
    expect(phone.alarms).toEqual([]);
    if (!phone.broken) expect(phone.pending).toHaveLength(1);
    await settle(600_000);
    expect(beep).toHaveBeenCalled();
  });
});

describe("no alarms, but notifications", () => {
  const QUIET = /On silent or in a Focus mode, timers may not ring/;

  it("refused: says that a timer may stay quiet, until alarms are allowed", async () => {
    phone.alarmsAllowed = false;
    await open();
    expect(screen.queryByText(QUIET)).toBeNull();
    await click("10 minutes");
    expect(phone.pending).toHaveLength(1);
    expect(screen.getByText(QUIET)).toBeInTheDocument();
    // To the phone's Settings and back.
    await setHidden(true);
    phone.alarmsAllowed = true;
    await setHidden(false);
    expect(phone.alarms).toHaveLength(1);
    expect(screen.queryByText(QUIET)).toBeNull();
  });

  it("refused both: the missing notifications come first", async () => {
    Object.assign(phone, { alarmsAllowed: false, display: "denied" });
    await open();
    await click("10 minutes");
    expect(screen.getByText(/will not ring on a locked phone/)).toBeInTheDocument();
    expect(screen.queryByText(QUIET)).toBeNull();
  });

  it("an iPhone too old for alarms: nothing to allow, so nothing is said", async () => {
    phone.alarmsAllowed = "too old";
    await open();
    await click("10 minutes");
    expect(phone.pending).toHaveLength(1);
    expect(screen.queryByText(QUIET)).toBeNull();
  });
});

describe("on Android", () => {
  const LATE = /can ring up to an hour late/;
  beforeEach(() => {
    phone.platform = "android";
  });

  it("the phone has the timers only while nobody sees the page", async () => {
    await open();
    await click("10 minutes");
    expect(phone.pending).toEqual([]);
    await setHidden(true);
    expect(phone.pending).toEqual([
      expect.objectContaining({
        title: "10 min timer is done",
        schedule: { at: new Date("2026-12-20T17:10:00Z"), allowWhileIdle: true },
        channelId: "timers",
        isExactNotification: true,
      }),
    ]);
    expect(phone.channels).toEqual([expect.objectContaining({ id: "timers", name: "Cooking timers", sound: "timer.wav" })]);
    phone.delivered = [{ id: 6 }];
    await setHidden(false);
    expect(phone.pending).toEqual([]);
    expect(phone.delivered).toEqual([]);
  });

  it("makes the phone's alarm an alarm clock, in an app that can", async () => {
    phone.clocks = [];
    await open();
    await click("10 minutes");
    await click(/1 hour 30 minutes/);
    expect(phone.clocks).toEqual([]);
    await setHidden(true);
    expect(phone.clocks).toEqual([
      { id: 1, at: Date.parse("2026-12-20T17:10:00Z") },
      { id: 2, at: Date.parse("2026-12-20T18:30:00Z") },
    ]);
  });

  it("leaves the alarm as it is while the phone allows no exact ones", async () => {
    phone.clocks = [];
    phone.exact = "denied";
    await open();
    await click("10 minutes");
    await setHidden(true);
    expect(phone.pending).toHaveLength(1);
    expect(phone.clocks).toEqual([]);
  });

  it.each(["is still there", "was swiped away"])("once the phone has rung, the page does not start again: the notification %s", async (what) => {
    await open();
    await click("10 minutes");
    await setHidden(true);
    ringOnLockedPhone(phone.pending[0]);
    if (what === "was swiped away") swipeAway();
    await setHidden(false);
    await settle(3000);
    expect(screen.getByText(/time's up/i)).toBeInTheDocument();
    expect(beep).not.toHaveBeenCalled();
  });

  it("in front, the page rings", async () => {
    await open();
    await click("10 minutes");
    await settle(600_000);
    expect(beep).toHaveBeenCalled();
    expect(phone.scheduled).toEqual([]);
  });

  it("hidden, the page leaves it to the phone, and rings when it is seen before a late phone has", async () => {
    await open();
    await click("10 minutes");
    await setHidden(true);
    await settle(660_000);
    // The page saw the end first and must not take the notification back.
    expect(phone.pending).toHaveLength(1);
    expect(beep).not.toHaveBeenCalled();
    await setHidden(false);
    await settle(1000);
    expect(beep).toHaveBeenCalled();
  });

  it("hidden, the page rings itself when the phone may not", async () => {
    phone.display = "denied";
    await open();
    await click("10 minutes");
    await setHidden(true);
    await settle(660_000);
    expect(phone.scheduled).toEqual([]);
    expect(beep).toHaveBeenCalled();
  });

  it.each(["the handover failed", "the phone may be late"])("hidden, the page rings too when %s", async (why) => {
    if (why === "the phone may be late") phone.exact = "denied";
    else phone.broken = true;
    await open();
    await click("10 minutes");
    await setHidden(true);
    await settle(660_000);
    expect(phone.pending).toHaveLength(phone.broken ? 0 : 1);
    expect(beep).toHaveBeenCalled();
  });

  it("hidden, the page rings when a later handover fails", async () => {
    await open();
    await click("10 minutes");
    await click(/1 hour 30 minutes/);
    await setHidden(true);
    expect(phone.pending).toHaveLength(2);
    // The first timer ends, and the other one is handed over again.
    phone.broken = true;
    await settle(600_000);
    await settle(2000);
    expect(beep).toHaveBeenCalled();
  });

  it("asks once more after the first refusal", async () => {
    phone.display = "prompt-with-rationale";
    await open();
    await click("10 minutes");
    expect(phone.asked).toBe(1);
    await setHidden(true);
    expect(phone.pending).toHaveLength(1);
  });

  it("without exact alarms says so, and never lets the plugin open the settings by itself", async () => {
    phone.exact = "denied";
    await open();
    await click("10 minutes");
    expect(screen.getByText(LATE)).toBeInTheDocument();
    await setHidden(true);
    expect(phone.pending).toEqual([expect.objectContaining({ isExactNotification: false })]);
    await setHidden(false);
    await click("Allow");
    // The settings cover the page, and closing them brings it back.
    await setHidden(true);
    await setHidden(false);
    expect(screen.queryByText(LATE)).toBeNull();
  });

  it("says that in Czech too", async () => {
    phone.exact = "denied";
    useLocaleStore.setState({ locale: "cs", explicit: true });
    await open();
    await click("10 minutes");
    expect(screen.getByText(/až o hodinu později/)).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
    await setHidden(true);
    expect(phone.channels.map((c) => c.name)).toEqual(["Časovače při vaření"]);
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
