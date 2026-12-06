/**
 * The brand manual page (/brand) renders itself from the same tokens.json the
 * ads and, later, the app read. Nothing here restates a value: a colour or a
 * size that is not in the JSON cannot appear on the page.
 */
import tokens from "../../public/brand/tokens.json";
import { contrastRatio } from "../test/contrast";

export type BrandTheme = "light" | "dark";
type ColorKey = keyof typeof tokens.color.light;
type TypeKey = keyof typeof tokens.type;

export const COLOR_KEYS = Object.keys(tokens.color.light) as ColorKey[];
export const TYPE_KEYS = Object.keys(tokens.type) as TypeKey[];

/** camelCase token key → CSS custom property, e.g. fgMuted → --fg-muted. */
export function cssVarName(key: string): string {
  return "--" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

/** Every CSS custom property the page's stylesheet uses, for one theme. */
export function cssVars(theme: BrandTheme): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const key of COLOR_KEYS) vars[cssVarName(key)] = tokens.color[theme][key].value;
  // The web self-hosts the variable cut, whose family name differs from the
  // static one Google Fonts serves to the ad renderer.
  vars["--font"] = `'${tokens.font.family} Variable', ${tokens.font.stack}`;
  vars["--radius"] = `${tokens.radius.value}px`;
  return vars;
}

export function applyTheme(root: HTMLElement, theme: BrandTheme): void {
  for (const [name, value] of Object.entries(cssVars(theme))) root.style.setProperty(name, value);
  root.dataset.theme = theme;
}

/** Look up a dotted path ("wordmark.note") in tokens.json; undefined if absent. */
export function tokenAt(path: string): unknown {
  let node: unknown = tokens;
  for (const part of path.split(".")) {
    if (node === null || typeof node !== "object" || !(part in node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function asText(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join(", ");
  return String(value);
}

/**
 * Fill every [data-token] element with its value. A path that resolves to
 * nothing is shown as such instead of silently rendering an empty span, and is
 * returned so the test can fail on it.
 */
export function fillTokenText(scope: ParentNode): string[] {
  const missing: string[] = [];
  for (const el of scope.querySelectorAll<HTMLElement>("[data-token]")) {
    const path = el.dataset.token ?? "";
    const value = tokenAt(path);
    if (value === undefined || (typeof value === "object" && !Array.isArray(value))) {
      missing.push(path);
      el.textContent = `[missing token ${path}]`;
    } else {
      el.textContent = asText(value);
    }
  }
  return missing;
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** One swatch per colour token: chip, name, hex, ratio against the ground, use. */
export function renderSwatches(container: HTMLElement, theme: BrandTheme): void {
  container.replaceChildren();
  const ground = tokens.color[theme].bg.value;
  for (const key of COLOR_KEYS) {
    const { value, use } = tokens.color[theme][key];
    const card = el("div", "swatch");
    card.dataset.color = key;
    const chip = el("div", "swatch-chip");
    chip.style.background = value;
    const ratio = key === "bg" ? "ground" : `${contrastRatio(value, ground).toFixed(1)}:1 on bg`;
    card.append(chip, el("p", "swatch-name", key), el("p", "swatch-meta", `${value} · ${ratio}`), el("p", "swatch-use", use));
    container.append(card);
  }
}

/** One specimen per type style, set in that style, with its spec underneath. */
export function renderTypeScale(container: HTMLElement): void {
  container.replaceChildren();
  for (const key of TYPE_KEYS) {
    const style = tokens.type[key];
    const row = el("div", "type-row");
    row.dataset.type = key;
    const sample = el("p", "type-sample", "Kuřecí prsa na paprice s dušenou rýží");
    sample.style.fontSize = `${style.size}px`;
    sample.style.lineHeight = `${style.lineHeight}px`;
    sample.style.fontWeight = String(style.weight);
    sample.style.letterSpacing = style.letterSpacing;
    if ("case" in style && style.case === "upper") sample.style.textTransform = "uppercase";
    const spec = `${key} · ${style.size}/${style.lineHeight} px · ${style.weight} · ${style.use}`;
    row.append(sample, el("p", "type-spec", spec));
    container.append(row);
  }
}

export function adFormatsText(): string {
  return tokens.ad.formats.map((f) => `${f.name} ${f.width}×${f.height}`).join(", ");
}
