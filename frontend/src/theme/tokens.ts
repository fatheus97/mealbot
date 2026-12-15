/**
 * The design tokens, from the one source: public/brand/tokens.json, which the
 * brand manual (/brand), the ad renderer and the app all read. Nothing here
 * restates a value.
 *
 * Colours reach components as CSS custom properties: `T.fg` is the string
 * "var(--fg)", which works inside an inline `style={{ … }}` where a media query
 * cannot. The stylesheet never holds a colour of its own; `installTheme` sets
 * the variables on <html> for the OS colour scheme, so light and dark come from
 * the same pairs that the brand tests check for AA contrast.
 */
import tokens from "../../public/brand/tokens.json";

export type Scheme = "light" | "dark";
export type ColorKey = keyof typeof tokens.color.light;

export const COLOR_KEYS = Object.keys(tokens.color.light) as ColorKey[];

/** camelCase token key to CSS custom property, e.g. fgMuted to --fg-muted. */
export function cssVarName(key: string): string {
  return "--" + key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

/** A colour token's value in one scheme, e.g. colorValue("dark", "fg"). */
export function colorValue(scheme: Scheme, key: ColorKey): string {
  return tokens.color[scheme][key].value;
}

/** Colour tokens as CSS references for inline styles: `color: T.fgMuted`. */
export const T = Object.fromEntries(
  COLOR_KEYS.map((key) => [key, `var(${cssVarName(key)})`]),
) as Record<ColorKey, string>;

/** The dimmed layer behind a dialog, `backgroundColor: SCRIM`. Not a colour
 *  token: it is see-through, so it never pairs with text. */
export const SCRIM = "var(--scrim)";

/** The web self-hosts the variable cut, whose family name differs from the
 *  static one Google Fonts serves to the ad renderer. */
export const FONT_STACK = `'${tokens.font.family} Variable', ${tokens.font.stack}`;

export const RADIUS = tokens.radius.value;

/** Every custom property the stylesheets use, for one scheme. */
export function cssVars(scheme: Scheme): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const key of COLOR_KEYS) vars[cssVarName(key)] = colorValue(scheme, key);
  vars["--scrim"] = tokens.scrim[scheme];
  vars["--font"] = FONT_STACK;
  vars["--radius"] = `${RADIUS}px`;
  return vars;
}

export function applyTheme(root: HTMLElement, scheme: Scheme): void {
  for (const [name, value] of Object.entries(cssVars(scheme))) root.style.setProperty(name, value);
  root.dataset.theme = scheme;
}

/** Follow the OS colour scheme, now and when it changes. Returns the unhook. */
export function installTheme(win: Window = window): () => void {
  const query = win.matchMedia("(prefers-color-scheme: dark)");
  const apply = (): void => applyTheme(win.document.documentElement, query.matches ? "dark" : "light");
  apply();
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
}
