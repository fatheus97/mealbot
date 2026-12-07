import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import type { FeedbackArea } from "../types";
import { FEEDBACK_UI_ATTR, type Pick } from "./context";

/** A drag shorter than this is a click on an element, not an area. */
const DRAG_PX = 8;
/** How long after a pick its trailing click may still arrive (touch synthesis). */
const TRAILING_CLICK_MS = 500;

const SWALLOWED = ["click", "dblclick", "auxclick", "contextmenu", "submit", "keyup", "keypress"];
// Stopped but NOT prevented: preventing pointerdown/touchstart would stop the
// browser from sending the mousedown/mouseup the pick is made of, and would
// block scrolling to the thing on a phone.
const STOPPED = ["pointerdown", "pointerup", "touchstart", "touchend"];

function isOurs(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${FEEDBACK_UI_ATTR}]`) !== null;
}

function swallow(e: Event): void {
  if (isOurs(e.target)) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}

function stopOnly(e: Event): void {
  if (isOurs(e.target)) return;
  e.stopPropagation();
  e.stopImmediatePropagation();
}

/** The click that follows a pick's mouseup must not reach the page either: it
 *  would press the very button the user pointed at. Spendlik's rule, learned
 *  the hard way there (a pick moved a deal to its next state). */
function swallowNextClick(): void {
  const remove = (): void => {
    window.removeEventListener("click", handler, true);
    window.clearTimeout(timer);
  };
  const handler = (e: Event): void => {
    swallow(e);
    remove();
  };
  window.addEventListener("click", handler, true);
  const timer = window.setTimeout(remove, TRAILING_CLICK_MS);
}

function pickTarget(doc: Document, x: number, y: number): Element | null {
  return doc.elementsFromPoint(x, y).find(
    (el) => !isOurs(el) && el !== doc.documentElement && el !== doc.body,
  ) ?? null;
}

function toArea(left: number, top: number, width: number, height: number): FeedbackArea | null {
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const w = Math.min(width - (x - left), window.innerWidth - x);
  const h = Math.min(height - (y - top), window.innerHeight - y);
  return w > 0 && h > 0
    ? { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }
    : null;
}

interface Rect { left: number; top: number; width: number; height: number }

/**
 * Pick mode: the page goes inert, the element under the pointer is outlined,
 * a click picks it and a drag picks an area. Esc or Cancel leaves; "Report
 * without pointing" skips straight to the form. Nothing on the page fires
 * while this is open: every click, key and submit aimed at it is swallowed at
 * the start of the capture phase, so the app's own handlers never see them.
 */
export function PickLayer({
  onPicked,
  onSkip,
  onCancel,
}: {
  onPicked: (pick: Pick) => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [hover, setHover] = useState<Rect | null>(null);
  const [drag, setDrag] = useState<Rect | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  const touch = typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;

  useEffect(() => {
    const doc = document;
    // Whatever had focus would still take Enter or Space; the hint's own
    // button takes it instead, so a keyboard user can skip or press Esc.
    skipRef.current?.focus();
    const root = doc.documentElement;
    const cursor = root.style.cursor;
    root.style.cursor = "crosshair";

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }
      swallow(e);
    };
    const onMove = (e: MouseEvent): void => {
      const s = start.current;
      if (s) {
        setDrag({
          left: Math.min(s.x, e.clientX), top: Math.min(s.y, e.clientY),
          width: Math.abs(e.clientX - s.x), height: Math.abs(e.clientY - s.y),
        });
        return;
      }
      const el = isOurs(e.target) ? null : pickTarget(doc, e.clientX, e.clientY);
      const r = el?.getBoundingClientRect();
      setHover(r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null);
    };
    const onDown = (e: MouseEvent): void => {
      if (isOurs(e.target) || e.button !== 0) return;
      swallow(e);
      start.current = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: MouseEvent): void => {
      const s = start.current;
      start.current = null;
      setDrag(null);
      if (!s) return;
      swallow(e);
      let element: Element | null;
      let area: FeedbackArea | null;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > DRAG_PX) {
        area = toArea(Math.min(s.x, e.clientX), Math.min(s.y, e.clientY),
          Math.abs(e.clientX - s.x), Math.abs(e.clientY - s.y));
        element = area
          ? pickTarget(doc, area.x + area.width / 2, area.y + area.height / 2)
          : null;
      } else {
        element = pickTarget(doc, e.clientX, e.clientY);
        const r = element?.getBoundingClientRect();
        area = r ? toArea(r.left, r.top, r.width, r.height) : null;
      }
      swallowNextClick();
      onPicked({ element, area });
    };

    // On window, the first stop of the capture phase: the app's dialogs listen
    // for keys on window too (ConfirmDialog, PaywallModal, InfoHint), and one
    // that opens mid-pick would otherwise hear the keys first. A listener that
    // was registered on window BEFORE pick mode still runs first; none can be
    // open then, since the bubble sits under every dialog.
    const win = window;
    for (const name of SWALLOWED) win.addEventListener(name, swallow, true);
    for (const name of STOPPED) win.addEventListener(name, stopOnly, true);
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("mousemove", onMove, true);
    win.addEventListener("mousedown", onDown, true);
    win.addEventListener("mouseup", onUp, true);
    return () => {
      root.style.cursor = cursor;
      for (const name of SWALLOWED) win.removeEventListener(name, swallow, true);
      for (const name of STOPPED) win.removeEventListener(name, stopOnly, true);
      win.removeEventListener("keydown", onKey, true);
      win.removeEventListener("mousemove", onMove, true);
      win.removeEventListener("mousedown", onDown, true);
      win.removeEventListener("mouseup", onUp, true);
    };
  }, [onPicked, onCancel]);

  const box = drag ?? hover;
  return createPortal(
    <>
      {box && (
        <div
          aria-hidden="true"
          {...{ [FEEDBACK_UI_ATTR]: "" }}
          style={{
            ...outline,
            left: box.left - 3,
            top: box.top - 3,
            width: box.width + 6,
            height: box.height + 6,
            borderStyle: drag ? "dashed" : "solid",
          }}
        />
      )}
      <div role="dialog" aria-label={t("feedback.bubbleLabel")} {...{ [FEEDBACK_UI_ATTR]: "" }} style={hint}>
        <span style={{ flex: "1 1 14rem" }}>
          {touch ? t("feedback.pickHintTouch") : t("feedback.pickHint")}
        </span>
        <button ref={skipRef} type="button" onClick={onSkip} style={hintButton}>
          {t("feedback.pickSkip")}
        </button>
        <button type="button" onClick={onCancel} style={hintButton}>
          {t("feedback.pickCancel")}
        </button>
      </div>
    </>,
    document.body,
  );
}

const ACCENT = "#4f46e5";

const outline: CSSProperties = {
  position: "fixed",
  zIndex: 1150,
  pointerEvents: "none",
  border: `2px solid ${ACCENT}`,
  borderRadius: 4,
  background: "rgba(79, 70, 229, 0.08)",
  boxSizing: "border-box",
};

const hint: CSSProperties = {
  position: "fixed",
  zIndex: 1150,
  top: 12,
  left: "50%",
  transform: "translateX(-50%)",
  width: "min(92vw, 34rem)",
  boxSizing: "border-box",
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "0.5rem",
  padding: "0.6rem 0.75rem",
  borderRadius: 8,
  background: "#111827",
  color: "#ffffff",
  fontSize: 14,
  fontFamily: "sans-serif",
  boxShadow: "0 4px 16px rgba(0,0,0,0.3)",
  cursor: "default",
};

const hintButton: CSSProperties = {
  padding: "0.35rem 0.7rem",
  minHeight: 36,
  border: "1px solid #9ca3af",
  borderRadius: 6,
  background: "#1f2937",
  color: "#ffffff",
  cursor: "pointer",
  fontSize: 13,
};
