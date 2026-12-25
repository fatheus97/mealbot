import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { available, native, save } = vi.hoisted(() => ({ available: vi.fn(), native: vi.fn(), save: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isPluginAvailable: available, isNativePlatform: native, PluginHeaders: [] },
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

  describe("in the iPhone app", () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>();
    const click = vi.fn();
    beforeEach(() => {
      available.mockReturnValue(false);
      native.mockReturnValue(true);
      share.mockReset().mockResolvedValue();
      vi.stubGlobal("navigator", { share });
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(click);
    });
    afterEach(() => vi.unstubAllGlobals());

    it("opens the share sheet, because a download would vanish", async () => {
      await saveFile(new Blob(["{}"], { type: "application/json" }), "mealbot.json");
      const [file] = share.mock.calls[0][0].files ?? [];
      expect([file.name, file.type]).toEqual(["mealbot.json", "application/json"]);
      expect(click).not.toHaveBeenCalled();
    });

    it("takes a closed sheet for an answer", async () => {
      share.mockRejectedValue(new DOMException("", "AbortError"));
      await expect(saveFile(new Blob(["{}"]), "mealbot.json")).resolves.toBeUndefined();
    });

    it("says so when the sheet does not open", async () => {
      share.mockRejectedValue(new DOMException("", "NotAllowedError"));
      await expect(saveFile(new Blob(["{}"]), "mealbot.json")).rejects.toThrow();
    });
  });

  it("downloads it in a browser", async () => {
    available.mockReturnValue(false);
    native.mockReturnValue(false);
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
