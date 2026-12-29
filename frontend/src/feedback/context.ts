/**
 * Where on the screen a feedback report was made: what the reporter pointed at,
 * the nearest heading, the window and the last page errors. Mirrors the
 * backend's FeedbackContext (app/models/feedback_schemas.py), whose bounds are
 * the real guard; the cuts here only keep a request from bouncing off a 422.
 *
 * Privacy rules, from the privacy policy: a form field's VALUE is never read
 * (only its label, aria-label or placeholder), and a password field reads as
 * "•••". The server masks email addresses in everything it stores.
 */

import type { FeedbackArea, FeedbackContext, FeedbackElement } from "../types";
import type { Locale } from "../store/useLocaleStore";

/** Elements of the feedback widget itself: never picked, never described. */
export const FEEDBACK_UI_ATTR = "data-feedback-ui";

/**
 * Other people's data on screen: a household member's email, diets and
 * allergies. Blank in the screen picture and never read when pointed at, so a
 * report (and the reporter's data export) holds only the reporter's own data.
 * Spread onto an element: `<div {...FEEDBACK_PRIVATE}>`.
 *
 * It is a list, not a rule the picture can work out: any component that shows
 * another member's email or saved profile must spread it, or that data lands
 * in the picture. Today that is EaterPicker, NotChecked,
 * HouseholdSettings, HouseholdPeople and the refusals of a plan, a recipe or a
 * repeat, which name whoever stops it.
 */
export const FEEDBACK_PRIVATE_ATTR = "data-feedback-private";
export const FEEDBACK_PRIVATE = { [FEEDBACK_PRIVATE_ATTR]: "" } as const;

const MAX_TEXT = 200;
const MAX_SELECTOR = 400;
const MAX_ERROR = 280;
const MAX_ERRORS = 5;

/** One line, cut to `max` characters. */
export function clip(text: string, max: number = MAX_TEXT): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.slice(0, max);
}

const ROLE_NAMES: Record<string, string> = {
  a: "link",
  button: "button",
  input: "field",
  textarea: "field",
  select: "dropdown",
  img: "image",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  label: "label",
  li: "list item",
  td: "cell",
  th: "column header",
};

function isFormField(el: Element): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
    || el instanceof HTMLSelectElement
    || (el as HTMLElement).isContentEditable
    // jsdom has no isContentEditable; the attribute is what marks the root.
    || (el.getAttribute("contenteditable") ?? "false") !== "false";
}

/** The label a person sees for `el`, never a typed value. */
function labelOf(el: Element): string {
  if (el.closest(`[${FEEDBACK_PRIVATE_ATTR}]`)) return "";
  if (el instanceof HTMLInputElement && el.type === "password") return "•••";
  const aria = el.getAttribute("aria-label");
  if (aria) return aria;
  if (isFormField(el)) {
    const id = el.getAttribute("id");
    const byFor = id ? el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    const wrapping = el.closest("label");
    // A wrapping label's text without the field's own text (a select's options).
    const labelText = byFor ? visibleText(byFor) : wrapping ? visibleText(wrapping) : "";
    if (labelText.trim()) return labelText;
    return el.getAttribute("placeholder") ?? "";
  }
  if (el instanceof HTMLImageElement) return el.alt;
  return visibleText(el);
}

/**
 * The text of `root` without anything inside a form field or another person's
 * data. Not textContent: React keeps a controlled textarea's child text equal
 * to what was typed, so picking the section around a notes box would
 * otherwise read the notes.
 */
function visibleText(root: Element): string {
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node instanceof Element && node !== root
      && (isFormField(node) || node.hasAttribute(FEEDBACK_PRIVATE_ATTR))) return;
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

/** The label to show the reporter ("About: ..."); same privacy rules as above. */
export function visibleLabel(el: Element): string {
  return clip(labelOf(el), 60);
}

/** e.g. `button "Lock"`, `field "Quantity"`, `heading "Your meal plan"`. */
export function describeElement(el: Element): FeedbackElement {
  const tag = el.tagName.toLowerCase();
  const role = ROLE_NAMES[tag] ?? tag;
  const label = clip(labelOf(el), 120);
  return {
    tag: /^[a-z][a-z0-9-]*$/.test(tag) ? tag : "element",
    description: clip(label ? `${role} "${label}"` : role),
    selector: selectorOf(el),
  };
}

function step(el: Element): { part: string; done: boolean } {
  const tag = el.tagName.toLowerCase();
  if (el.id) return { part: `#${CSS.escape(el.id)}`, done: true };
  const data = Array.from(el.attributes).find(
    (a) => a.name.startsWith("data-") && a.name !== FEEDBACK_UI_ATTR && a.name !== FEEDBACK_PRIVATE_ATTR,
  );
  if (data) {
    const value = data.value.length <= 40 ? `="${data.value.replace(/"/g, "'")}"` : "";
    return { part: `${tag}[${data.name}${value}]`, done: false };
  }
  const parent = el.parentElement;
  if (!parent) return { part: tag, done: true };
  const same = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  return {
    part: same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(el) + 1})` : tag,
    done: false,
  };
}

/** A short CSS path for a developer: at most 5 levels, stopping at an id. */
export function selectorOf(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== node.ownerDocument.body && parts.length < 5) {
    const { part, done } = step(node);
    parts.unshift(part);
    if (done) break;
    node = node.parentElement;
  }
  return clip(parts.join(" > "), MAX_SELECTOR);
}

const HEADINGS = "h1, h2, h3, [role='heading']";

/** The closest heading before `el` in its section, or a dialog's name. */
export function nearestHeading(el: Element): string | null {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const before = Array.from(node.querySelectorAll(HEADINGS)).filter(
      (h) => h === el || h.contains(el)
        || Boolean(h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    const heading = before.at(-1);
    if (heading?.textContent?.trim()) return clip(heading.textContent);
    if (node.getAttribute("role") === "dialog" && node.getAttribute("aria-label")) {
      return clip(node.getAttribute("aria-label") ?? "");
    }
  }
  return null;
}

/** Which screen: the path, plus the open dialog's name when one covers the page. */
export function screenOf(el: Element | null, path: string = window.location.pathname): string {
  const dialog = el?.closest("[role='dialog'][aria-label]");
  const name = dialog?.getAttribute("aria-label");
  return clip(name ? `${path} › ${name}` : path);
}

// --- the last page errors ------------------------------------------------------------

const recentErrors: string[] = [];
let installed = false;

/** A URL's query and fragment can carry tokens (a reset link, a Stripe
 *  session): an error message keeps only scheme, host and path (or the bare path). */
export function stripUrlSecrets(message: string): string {
  return message.replace(
    /((?:\b[a-z][a-z0-9+.-]*:\/\/|(?:^|[^\w/.])\/)[^\s?#'"<>)]*)[?#][^\s'"<>)]*/gi,
    "$1",
  );
}

function remember(message: string): void {
  recentErrors.push(clip(stripUrlSecrets(message), MAX_ERROR));
  if (recentErrors.length > MAX_ERRORS) recentErrors.shift();
}

// Module-level, so adding them again is a no-op (same function, same target):
// a fresh arrow per install would record every error once per install.
function onError(e: ErrorEvent): void {
  remember(e.message || String(e.error));
}

function onRejection(e: PromiseRejectionEvent): void {
  const reason: unknown = e.reason;
  remember(reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason));
}

/** Start keeping the last few uncaught errors; once per page load. */
export function installErrorCapture(target: Window = window): void {
  if (installed) return;
  installed = true;
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
}

export function lastErrors(): string[] {
  return [...recentErrors];
}

/** Test hook: forget captured errors and allow a fresh install. */
export function resetErrorCapture(): void {
  recentErrors.length = 0;
  installed = false;
}

// --- the whole context -------------------------------------------------------------

export interface Pick {
  element: Element | null;
  area: FeedbackArea | null;
}

export function buildContext(pick: Pick | null, language: Locale): FeedbackContext {
  const el = pick?.element ?? null;
  return {
    heading: el ? nearestHeading(el) : null,
    element: el ? describeElement(el) : null,
    area: pick?.area ?? null,
    viewport_width: Math.max(1, Math.round(window.innerWidth)),
    viewport_height: Math.max(1, Math.round(window.innerHeight)),
    language,
    errors: lastErrors(),
  };
}
