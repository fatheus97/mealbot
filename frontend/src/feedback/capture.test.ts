import { afterEach, describe, expect, it, vi } from "vitest";
import { captureScale, captureScreen, drawOutline, maskClone, type OutlinePen } from "./capture";
import { FEEDBACK_UI_ATTR } from "./context";

const html2canvas = vi.hoisted(() => vi.fn());
vi.mock("html2canvas-pro", () => ({ default: html2canvas }));

afterEach(() => {
  vi.restoreAllMocks();
  html2canvas.mockReset();
  document.body.innerHTML = "";
});

function recordingPen() {
  const strokes: { style: unknown; width: number; rect: number[] }[] = [];
  const pen = {
    lineWidth: 0,
    strokeStyle: "" as unknown,
    save: vi.fn(),
    restore: vi.fn(),
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({ style: pen.strokeStyle, width: pen.lineWidth, rect: [x, y, w, h] });
    },
  };
  return { pen: pen as unknown as OutlinePen, strokes };
}

describe("drawOutline", () => {
  it("draws white under red around the spot, in device pixels", () => {
    const { pen, strokes } = recordingPen();
    drawOutline(pen, { x: 10, y: 20, width: 100, height: 40 }, 2);
    expect(strokes).toEqual([
      { style: "#ffffff", width: 12, rect: [12, 32, 216, 96] },
      { style: "#e11d48", width: 6, rect: [12, 32, 216, 96] },
    ]);
  });
});

describe("captureScale", () => {
  it("follows the screen density up to 2", () => {
    expect(captureScale(390, 844, 3)).toBe(2);
    expect(captureScale(1280, 800, 1)).toBe(1);
    expect(captureScale(1280, 800, 0)).toBe(1);
  });

  it("stays under the server's 25 MP cap on a huge window", () => {
    const s = captureScale(8000, 4000, 2);
    expect(8000 * s * 4000 * s).toBeLessThanOrEqual(25_000_000);
  });
});

describe("maskClone", () => {
  it("greys out password fields and leaves the rest alone", () => {
    document.body.innerHTML = `<input id="p" type="password"><input id="t" type="text">`;
    const p = document.getElementById("p") as HTMLInputElement;
    const t = document.getElementById("t") as HTMLInputElement;
    p.value = "hunter2";
    t.value = "visible";
    maskClone(document);
    expect(p.value).toBe("");
    expect(p.style.background).not.toBe("");
    expect(t.value).toBe("visible");
  });
});

function fakeCanvas(blobSize: number) {
  const { pen, strokes } = recordingPen();
  const canvas = {
    width: 800,
    height: 600,
    getContext: () => pen,
    toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array(blobSize)], { type: "image/jpeg" })),
  };
  return { canvas, strokes };
}

describe("captureScreen", () => {
  it("leaves the feedback dialog and widget out, outlines the spot, returns a JPEG", async () => {
    const { canvas, strokes } = fakeCanvas(1000);
    html2canvas.mockResolvedValue(canvas);
    document.body.innerHTML = `<div id="dialog"></div><button ${FEEDBACK_UI_ATTR}></button><p id="page"></p>`;
    const dialog = document.getElementById("dialog")!;

    const file = await captureScreen({ exclude: dialog, area: { x: 1, y: 2, width: 3, height: 4 } });

    expect(file.type).toBe("image/jpeg");
    expect(file.size).toBe(1000);
    const options = html2canvas.mock.calls[0][1];
    expect(options.ignoreElements(dialog)).toBe(true);
    expect(options.ignoreElements(document.querySelector(`[${FEEDBACK_UI_ATTR}]`))).toBe(true);
    expect(options.ignoreElements(document.getElementById("page"))).toBe(false);
    expect(strokes).toHaveLength(2);
  });

  it("steps the size down until it fits the 3 MB limit", async () => {
    const { canvas } = fakeCanvas(3 * 1024 * 1024 + 1);
    html2canvas.mockResolvedValue(canvas);
    // The smaller copies are real (jsdom) canvases: give them a small JPEG.
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) {
      cb(new Blob([new Uint8Array(500)], { type: "image/jpeg" }));
    });

    const file = await captureScreen({ exclude: null, area: null });
    expect(file.size).toBe(500);
  });

  it("gives up rather than send something the server would refuse", async () => {
    const { canvas } = fakeCanvas(3 * 1024 * 1024 + 1);
    html2canvas.mockResolvedValue(canvas);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) {
      cb(new Blob([new Uint8Array(3 * 1024 * 1024 + 1)], { type: "image/jpeg" }));
    });
    await expect(captureScreen({ exclude: null, area: null })).rejects.toThrow(/size limit/);
  });
});
