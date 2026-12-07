import { afterEach, describe, expect, it, vi } from "vitest";
import { captureScale, captureScreen, drawOutline, maskClone, type OutlinePen } from "./capture";
import { FEEDBACK_PRIVATE_ATTR, FEEDBACK_UI_ATTR } from "./context";

const html2canvas = vi.hoisted(() => vi.fn());
vi.mock("html2canvas-pro", () => ({ default: html2canvas }));

// Window values the tests change, put back after each one.
const touched = new Map<string, PropertyDescriptor | undefined>();
function setWindow(name: string, value: unknown) {
  if (!touched.has(name)) touched.set(name, Object.getOwnPropertyDescriptor(window, name));
  Object.defineProperty(window, name, { configurable: true, writable: true, value });
}

afterEach(() => {
  vi.restoreAllMocks();
  html2canvas.mockReset();
  document.body.innerHTML = "";
  document.documentElement.style.backgroundColor = "";
  for (const [name, descriptor] of touched) {
    if (descriptor) Object.defineProperty(window, name, descriptor);
    else Reflect.deleteProperty(window, name);
  }
  touched.clear();
});

/** A pen that records each stroke with the transform it was drawn under. */
function recordingPen(start: number[] = [1, 0, 0, 1, 0, 0]) {
  const strokes: { style: unknown; width: number; rect: number[]; transform: number[] }[] = [];
  let transform = start;
  const saved: number[][] = [];
  const pen = {
    lineWidth: 0,
    strokeStyle: "" as unknown,
    save: () => saved.push(transform),
    restore: () => {
      transform = saved.pop() ?? transform;
    },
    setTransform: (...m: number[]) => {
      transform = m;
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({ style: pen.strokeStyle, width: pen.lineWidth, rect: [x, y, w, h], transform });
    },
  };
  return { pen: pen as unknown as OutlinePen, strokes, current: () => transform };
}

describe("drawOutline", () => {
  it("draws white under red around the spot, in device pixels", () => {
    const { pen, strokes } = recordingPen();
    drawOutline(pen, { x: 10, y: 20, width: 100, height: 40 }, 2);
    expect(strokes.map(({ style, width, rect }) => ({ style, width, rect }))).toEqual([
      { style: "#ffffff", width: 12, rect: [12, 32, 216, 96] },
      { style: "#e11d48", width: 6, rect: [12, 32, 216, 96] },
    ]);
  });

  it("draws without html2canvas's leftover scale and scroll, then puts them back", () => {
    // What html2canvas leaves on its canvas: scale 2, then translate(-0, -300).
    const leftover = [2, 0, 0, 2, 0, -600];
    const { pen, strokes, current } = recordingPen(leftover);
    drawOutline(pen, { x: 10, y: 20, width: 100, height: 40 }, 2);
    expect(strokes.map((s) => s.transform)).toEqual([
      [1, 0, 0, 1, 0, 0],
      [1, 0, 0, 1, 0, 0],
    ]);
    expect(current()).toEqual(leftover);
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

/** A page with everything maskClone hides, in its own document. */
function pageWithSecrets(doc: Document) {
  doc.body.innerHTML = `
    <input id="pw" type="password">
    <input id="text" type="text">
    <input id="mail" type="email">
    <textarea id="notes"></textarea>
    <ul id="members" ${FEEDBACK_PRIVATE_ATTR}><li>partner@example.cz</li></ul>
    <p id="mine">Signed in as jana.nováková@příklad.cz, 2 plans</p>
    <p id="plain">Eggs @ 7 am</p>`;
  const get = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
  get<HTMLInputElement>("pw").value = "hunter2";
  get<HTMLInputElement>("text").value = "visible";
  get<HTMLInputElement>("mail").value = "friend@example.com";
  get<HTMLTextAreaElement>("notes").value = "ask bob@example.org about it";
  return get;
}

describe("maskClone", () => {
  it("greys out passwords, blanks other people's data, masks emails and leaves the rest", () => {
    const get = pageWithSecrets(document);
    maskClone(document);
    expect(get<HTMLInputElement>("pw").value).toBe("");
    expect(get("pw").style.background).not.toBe("");
    // Kept in the layout, so nothing on the picture moves.
    expect(get("members").style.visibility).toBe("hidden");
    expect(get("members").style.display).toBe("");
    expect(get("mine").textContent).toBe("Signed in as •••, 2 plans");
    expect(get<HTMLInputElement>("mail").value).toBe("•••");
    expect(get<HTMLTextAreaElement>("notes").value).toBe("ask ••• about it");
    expect(get<HTMLInputElement>("text").value).toBe("visible");
    expect(get("plain").textContent).toBe("Eggs @ 7 am");
    expect(get("plain").style.visibility).toBe("");
  });
});

function fakeCanvas(blobSize: number, start?: number[]) {
  const { pen, strokes } = recordingPen(start);
  const encodes: unknown[][] = [];
  const canvas = {
    width: 800,
    height: 600,
    getContext: () => pen,
    toBlob: (cb: (b: Blob | null) => void, ...rest: unknown[]) => {
      encodes.push(rest);
      cb(new Blob([new Uint8Array(blobSize)], { type: "image/jpeg" }));
    },
  };
  return { canvas, strokes, encodes };
}

describe("captureScreen", () => {
  it("leaves the feedback dialog and widget out, outlines the spot, returns a JPEG", async () => {
    const { canvas, strokes, encodes } = fakeCanvas(1000);
    html2canvas.mockResolvedValue(canvas);
    document.body.innerHTML = `<div id="dialog"></div><button ${FEEDBACK_UI_ATTR}></button><p id="page"></p>`;
    const dialog = document.getElementById("dialog")!;

    const file = await captureScreen({ exclude: dialog, area: { x: 1, y: 2, width: 3, height: 4 } });

    // The server reads a JPEG's size from its bytes: the encode must ask for one.
    expect(encodes).toEqual([["image/jpeg", 0.85]]);
    expect(file.type).toBe("image/jpeg");
    expect(file.size).toBe(1000);
    const options = html2canvas.mock.calls[0][1];
    expect(options.ignoreElements(dialog)).toBe(true);
    expect(options.ignoreElements(document.querySelector(`[${FEEDBACK_UI_ATTR}]`))).toBe(true);
    expect(options.ignoreElements(document.getElementById("page"))).toBe(false);
    expect(strokes).toHaveLength(2);
  });

  it("masks the copy it draws, never the page itself", async () => {
    html2canvas.mockResolvedValue(fakeCanvas(1000).canvas);
    const live = pageWithSecrets(document);

    await captureScreen({ exclude: null, area: null });

    const copy = document.implementation.createHTMLDocument("copy");
    const inCopy = pageWithSecrets(copy);
    html2canvas.mock.calls[0][1].onclone(copy);
    expect(inCopy<HTMLInputElement>("pw").value).toBe("");
    expect(inCopy("members").style.visibility).toBe("hidden");
    expect(inCopy("mine").textContent).toBe("Signed in as •••, 2 plans");
    // What the user sees is untouched.
    expect(live<HTMLInputElement>("pw").value).toBe("hunter2");
    expect(live("members").style.visibility).toBe("");
    expect(live("mine").textContent).toContain("jana.nováková@příklad.cz");
  });

  it("draws the visible part on a dense, scrolled, dark page", async () => {
    // html2canvas leaves its own scale and the scroll on the canvas it returns.
    const { canvas, strokes } = fakeCanvas(1000, [2, 0, 0, 2, 0, -600]);
    html2canvas.mockResolvedValue(canvas);
    setWindow("devicePixelRatio", 3);
    setWindow("innerWidth", 1024);
    setWindow("innerHeight", 768);
    setWindow("scrollX", 0);
    setWindow("scrollY", 300);
    document.documentElement.style.backgroundColor = "rgb(17, 24, 39)";

    await captureScreen({ exclude: null, area: { x: 1, y: 2, width: 3, height: 4 } });

    const options = html2canvas.mock.calls[0][1];
    expect(options.scale).toBe(2); // density 3, capped at 2
    expect(options.x).toBe(0);
    expect(options.y).toBe(300);
    expect([options.width, options.height]).toEqual([1024, 768]);
    // Dark stays dark: html2canvas would paint white behind the body otherwise.
    expect(options.backgroundColor).toBe("rgb(17, 24, 39)");
    // The spot in viewport pixels times the same scale, padded by 4 CSS px.
    expect(strokes.map((s) => [s.rect, s.transform])).toEqual([
      [[-6, -4, 22, 24], [1, 0, 0, 1, 0, 0]],
      [[-6, -4, 22, 24], [1, 0, 0, 1, 0, 0]],
    ]);
  });

  it("steps the size down until it fits the 3 MB limit", async () => {
    const { canvas, encodes } = fakeCanvas(3 * 1024 * 1024 + 1);
    html2canvas.mockResolvedValue(canvas);
    // The smaller copies are real (jsdom) canvases with no 2D context of their
    // own: record what gets drawn on them and what gets encoded.
    const drawn: unknown[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => ({ drawImage: (...args: unknown[]) => drawn.push(args) }) as unknown as CanvasRenderingContext2D,
    );
    const shrunk: { size: number[]; args: unknown[] }[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, cb, ...args) {
      shrunk.push({ size: [this.width, this.height], args });
      cb(new Blob([new Uint8Array(500)], { type: "image/jpeg" }));
    });

    const file = await captureScreen({ exclude: null, area: null });

    expect(encodes).toHaveLength(1);
    expect(drawn).toEqual([[canvas, 0, 0, 560, 420]]);
    expect(shrunk).toEqual([{ size: [560, 420], args: ["image/jpeg", 0.85] }]);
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
