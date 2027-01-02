import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as api from "../api";
import { countTaps } from "./featureUse";

let sent: MockInstance<typeof api.reportFeatures>;
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  sent = vi.spyOn(api, "reportFeatures").mockResolvedValue(undefined);
  document.body.innerHTML = '<button id="swap" data-used="swap"><span id="in">Not today</span></button><button id="plain">Close</button><label id="label" for="box">Opened</label><input id="box" type="checkbox" data-used="opened">';
  stop = countTaps();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const tap = (id: string) => document.getElementById(id)?.click();
const hide = (state: DocumentVisibilityState) => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("countTaps", () => {
  it("sends the names of the buttons tapped, together and once", () => {
    tap("swap");
    tap("in");
    tap("plain");
    expect(sent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(sent.mock.calls).toEqual([[["swap", "swap"]]]);
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("counts a switch once, by its label too", () => {
    tap("label");
    tap("box");
    vi.advanceTimersByTime(5_000);
    expect(sent.mock.calls).toEqual([[["opened", "opened"]]]);
  });

  it("counts a button that stops its click", () => {
    document.getElementById("swap")?.addEventListener("click", (event) => event.stopPropagation());
    tap("swap");
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends at once when the app is left, and nothing when nothing was tapped", () => {
    hide("hidden");
    expect(sent).not.toHaveBeenCalled();
    tap("swap");
    hide("visible");
    expect(sent).not.toHaveBeenCalled();
    hide("hidden");
    expect(sent.mock.calls).toEqual([[["swap"]]]);
  });

  it("lets a failed count be", async () => {
    sent.mockRejectedValueOnce(new TypeError("no signal"));
    tap("swap");
    await vi.advanceTimersByTimeAsync(5_000);
    tap("swap");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent.mock.calls).toEqual([[["swap"]], [["swap"]]]); // dropped, not sent again
  });

  it("never sends more than the server takes", () => {
    for (let n = 0; n < 60; n++) tap("swap");
    vi.advanceTimersByTime(5_000);
    expect(sent.mock.calls[0]?.[0]).toHaveLength(50);
  });
});
