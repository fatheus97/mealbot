import { afterEach, describe, expect, it, vi } from "vitest";

const { available, save } = vi.hoisted(() => ({ available: vi.fn(), save: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isPluginAvailable: available },
  registerPlugin: () => ({ save }),
}));

import { saveFile } from "./saveFile";

describe("saveFile", () => {
  afterEach(() => vi.restoreAllMocks());

  it("hands the file to the Android app, which asks where to put it", async () => {
    available.mockReturnValue(true);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await saveFile(new Blob(['{"a":"ř"}'], { type: "application/json" }), "mealbot.json");
    expect(save).toHaveBeenCalledWith({ name: "mealbot.json", type: "application/json", text: '{"a":"ř"}' });
    expect(click).not.toHaveBeenCalled();
  });

  it("downloads it everywhere else", async () => {
    available.mockReturnValue(false);
    save.mockClear();
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(`${this.download} ${this.href}`);
    });
    await saveFile(new Blob(["{}"]), "mealbot.json");
    expect(names).toEqual(["mealbot.json blob:x"]);
    expect(save).not.toHaveBeenCalled();
  });
});
