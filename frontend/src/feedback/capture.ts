/**
 * A picture of the screen for a feedback report, taken ONLY when the user taps
 * "Add a picture of this screen" (Q63): it can show diet and allergy settings,
 * which is health data, so it is never taken or attached on its own.
 *
 * The page is re-drawn from the DOM (html2canvas-pro, loaded on first use so it
 * costs nothing until then), not read from the screen's pixels, so the feedback
 * form on top of it is simply left out. Password fields are greyed out.
 */

import type { FeedbackArea } from "../types";
import { FEEDBACK_UI_ATTR } from "./context";

// Backend bounds (feedback_schemas.MAX_SCREENSHOT_BYTES / MAX_SCREENSHOT_PIXELS).
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PIXELS = 25_000_000;
const QUALITY = 0.85;
const MAX_SCALE = 2;

/** The part of CanvasRenderingContext2D the outline draws with (testable without a canvas). */
export type OutlinePen = Pick<
  CanvasRenderingContext2D,
  "save" | "restore" | "strokeRect" | "lineWidth" | "strokeStyle"
>;

/** Mark the picked spot: a white band under a red one, visible on any page colour. */
export function drawOutline(pen: OutlinePen, area: FeedbackArea, scale: number): void {
  const pad = 4 * scale;
  const x = area.x * scale - pad;
  const y = area.y * scale - pad;
  const w = area.width * scale + 2 * pad;
  const h = area.height * scale + 2 * pad;
  pen.save();
  pen.lineWidth = 6 * scale;
  pen.strokeStyle = "#ffffff";
  pen.strokeRect(x, y, w, h);
  pen.lineWidth = 3 * scale;
  pen.strokeStyle = "#e11d48";
  pen.strokeRect(x, y, w, h);
  pen.restore();
}

/** Device pixels per CSS pixel, kept under the server's pixel cap. */
export function captureScale(width: number, height: number, ratio: number): number {
  // Floored to 0.01: the exact root can land a hair over the cap in floating
  // point, and the canvas rounds its pixel size up on top of that.
  const fit = Math.floor(Math.sqrt(MAX_PIXELS / Math.max(1, width * height)) * 100) / 100;
  return Math.max(0.1, Math.min(ratio || 1, MAX_SCALE, fit));
}

/** In the copy that gets drawn, never in the page: grey out password fields. */
export function maskClone(doc: Document): void {
  doc.querySelectorAll<HTMLInputElement>("input[type='password']").forEach((input) => {
    input.value = "";
    input.style.background = "#9ca3af";
  });
}

function toJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("toBlob returned nothing"))),
      "image/jpeg",
      QUALITY,
    );
  });
}

function shrink(source: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(source.width * factor));
  out.height = Math.max(1, Math.round(source.height * factor));
  out.getContext("2d")?.drawImage(source, 0, 0, out.width, out.height);
  return out;
}

/**
 * The visible part of the page as a JPEG File, with `area` outlined.
 * `exclude` is the feedback dialog itself. Throws if the browser cannot draw it.
 */
export async function captureScreen(
  { exclude, area }: { exclude: Element | null; area: FeedbackArea | null },
): Promise<File> {
  const { default: html2canvas } = await import("html2canvas-pro");
  const width = window.innerWidth;
  const height = window.innerHeight;
  const scale = captureScale(width, height, window.devicePixelRatio);
  const canvas = await html2canvas(document.body, {
    x: window.scrollX,
    y: window.scrollY,
    width,
    height,
    windowWidth: width,
    windowHeight: height,
    scale,
    logging: false,
    // The page's own background colour, so the dark theme stays dark.
    backgroundColor: getComputedStyle(document.documentElement).backgroundColor || "#ffffff",
    ignoreElements: (el) => el === exclude || el.hasAttribute(FEEDBACK_UI_ATTR),
    onclone: (doc) => maskClone(doc),
  });
  const pen = canvas.getContext("2d");
  if (pen && area) drawOutline(pen, area, scale);

  // Big, busy screens on a high-density phone can pass 3 MB: step down.
  let current = canvas;
  for (let tries = 0; tries < 4; tries++) {
    const blob = await toJpeg(current);
    if (blob.size <= MAX_BYTES) return new File([blob], "screen.jpg", { type: "image/jpeg" });
    current = shrink(current, 0.7);
  }
  throw new Error("screen picture stays over the size limit");
}
