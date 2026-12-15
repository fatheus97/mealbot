/**
 * Static checks for CSS Modules (`*.module.css`), the styling of every screen
 * the new look rebuilds (docs/visual-remake-build.md). The inline-style guard in
 * contrast.ts cannot see these files, so this is their equivalent, and a
 * stricter one: a module may only colour things with the brand tokens.
 *
 * Parsed with postcss, not regexes: the inline scanner's hand-written parser
 * was holed five times, and each hole reported green over a live failure.
 *
 * What it cannot see: a global rule that outranks a module class paints over
 * it, and the pairs here would describe colours the browser never shows. That
 * is why index.css colours only at element specificity (see
 * `globalRulesOutrankingClasses`), and why a module may not branch on prefers-color-scheme: the
 * tokens already switch, and the pairs here are graded in both schemes.
 *
 * Known blind spots of the reference check, none of which can hide a missing
 * class: a `styles.x` inside a string or comment counts as a use (it can mask
 * an orphan), and so does `foo.styles.x`.
 */
import postcss, { type ChildNode, type Container, type Declaration, type Rule } from "postcss";
import { COLOR_KEYS, colorValue, cssVarName } from "../theme/tokens";
import { checkText } from "./contrast";

export type ThemeName = "light" | "dark";

export interface ModuleProblem {
  file: string;
  line: number;
  problem: string;
}

export interface ModulePair {
  file: string;
  line: number;
  selector: string;
  scheme: ThemeName;
  fg: string;
  bg: string;
  fgToken: string;
  bgToken: string;
  px: number;
  weight: number;
}

/** Custom properties a module may read: the colour tokens, the three
 *  non-colour ones installTheme sets, and the optional ones below. Anything
 *  else is a typo or a value the theme does not define, which renders as
 *  nothing at all. */
const COLOR_VARS = new Map(COLOR_KEYS.map((key) => [cssVarName(key), key]));
/** Set only while something is on screen (DemoBanner publishes its height),
 *  so these, and only these, need a fallback. */
const OPTIONAL_VARS = new Set(["--demo-banner-h"]);
const KNOWN_VARS = new Set([...COLOR_VARS.keys(), "--font", "--radius", "--scrim", ...OPTIONAL_VARS]);

/** Properties whose whole value is one colour. */
const COLOR_ONLY = new Set([
  "color",
  "background-color",
  "border-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "text-decoration-color",
  "caret-color",
  "accent-color",
  "fill",
  "stroke",
  "column-rule-color",
]);

/** Shorthands that may carry a colour among other words. */
const COLOR_SHORTHAND = /^(background|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?|outline|box-shadow|text-decoration|column-rule|text-shadow)$/;

/** Words a colour-carrying value may hold that are not colours. Strict on
 *  purpose: an unknown word fails, and the fix is the longhand with a token. */
const NON_COLOR_WORDS = new Set([
  "none", "solid", "dashed", "dotted", "double", "inset", "transparent", "currentcolor",
  "inherit", "initial", "unset", "auto", "thin", "medium", "thick", "hidden",
  "no-repeat", "repeat", "center", "top", "bottom", "left", "right", "cover", "contain",
  "underline", "wavy",
]);

const KEYWORD_COLORS_OK = new Set(["transparent", "currentcolor", "inherit"]);

const COLOR_FUNCTION = /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;
const VAR = /var\(\s*(--[a-z0-9-]+)\s*(,[^)]*)?\)/gi;

function lineOf(node: ChildNode): number {
  return node.source?.start?.line ?? 0;
}

function ownDecls(rule: Container): Declaration[] {
  return (rule.nodes ?? []).filter((n): n is Declaration => n.type === "decl");
}

function colorProblems(decl: Declaration): string[] {
  const prop = decl.prop.toLowerCase();
  const value = decl.value;
  const problems: string[] = [];
  if (HEX.test(value)) problems.push(`hex colour in ${prop}: use a token`);
  if (COLOR_FUNCTION.test(value)) problems.push(`colour function in ${prop}: use a token`);
  for (const m of value.matchAll(VAR)) {
    if (!KNOWN_VARS.has(m[1])) problems.push(`unknown custom property ${m[1]}`);
    if (m[2] && !OPTIONAL_VARS.has(m[1])) problems.push(`fallback in var(${m[1]}): tokens always resolve, drop it`);
  }
  if (!COLOR_ONLY.has(prop) && !COLOR_SHORTHAND.test(prop)) return problems;
  const words = value
    .replace(VAR, " ")
    .replace(/-?\d*\.?\d+(px|rem|em|%|s|ms|deg)?\b/gi, " ")
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  for (const word of words) {
    const allowed = COLOR_ONLY.has(prop) ? KEYWORD_COLORS_OK.has(word) : NON_COLOR_WORDS.has(word);
    if (!allowed && !/^[#(]/.test(word)) problems.push(`"${word}" in ${prop}: only tokens colour a module`);
  }
  return problems;
}

/**
 * Keyboard focus is the token ring in index.css (`:focus-visible`), and no
 * module may switch it off. A field inside a frame that shows no focus has no
 * other indicator.
 */
function focusRingProblem(decl: Declaration): string | null {
  const prop = decl.prop.toLowerCase();
  const words = decl.value.trim().toLowerCase().split(/\s+/);
  // A zero length is a width wherever it stands: no outline style or colour
  // can be written 0, so "outline: 0 solid" is as off as "outline: 0".
  const zero = words.some((word) => /^0[a-z%]*$/.test(word));
  const off =
    (prop === "outline" && (zero || words.includes("none") || words.includes("transparent"))) ||
    (prop === "outline-style" && words.includes("none")) ||
    (prop === "outline-width" && zero) ||
    (prop === "outline-color" && words.includes("transparent"));
  return off ? `${prop}: ${decl.value.trim()} switches the focus ring off: keep the ring from index.css` : null;
}

/** Every rule that is not a keyframe step, with its comma-separated selectors. */
function styleRules(root: postcss.Root): Rule[] {
  const rules: Rule[] = [];
  root.walkRules((rule) => {
    const parent = rule.parent;
    if (parent?.type === "atrule" && /keyframes$/i.test((parent as postcss.AtRule).name)) return;
    rules.push(rule);
  });
  return rules;
}

/** The classes a selector names, ignoring pseudo-classes and attributes. A
 *  class inside :global() belongs to some other sheet, not this module. */
function classesOf(selector: string): string[] {
  return [...selector.replace(/:global\([^)]*\)/g, "").matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
}

/** Every class a module defines, for the reference check. */
export function moduleClasses(css: string, file = "x.module.css"): Set<string> {
  const root = postcss.parse(css, { from: file });
  const names = new Set<string>();
  for (const rule of styleRules(root)) for (const sel of rule.selectors) for (const c of classesOf(sel)) names.add(c);
  return names;
}

function tokenOf(value: string | undefined): string | null | "none" {
  if (value === undefined) return null;
  const v = value.trim().toLowerCase();
  if (v === "transparent" || v === "none" || v === "inherit") return "none";
  const m = /var\(\s*(--[a-z0-9-]+)/i.exec(v);
  return m && COLOR_VARS.has(m[1]) ? m[1] : null;
}

function fontOf(decls: Map<string, string>): { px: number; weight: number } {
  let px = 16;
  let weight = 400;
  const short = decls.get("font");
  if (short) {
    const size = /(\d*\.?\d+)(px|rem)/.exec(short);
    if (size) px = size[2] === "rem" ? Number(size[1]) * 16 : Number(size[1]);
    const w = /\b([1-9]00)\b/.exec(short);
    if (w) weight = Number(w[1]);
  }
  const size = decls.get("font-size");
  if (size) {
    const m = /^(\d*\.?\d+)(px|rem)$/.exec(size.trim());
    if (m) px = m[2] === "rem" ? Number(m[1]) * 16 : Number(m[1]);
  }
  const w = decls.get("font-weight");
  if (w && /^\d+$/.test(w.trim())) weight = Number(w.trim());
  else if (w?.trim() === "bold") weight = 700;
  return { px, weight };
}

interface ScanResult {
  problems: ModuleProblem[];
  pairs: ModulePair[];
}

/**
 * Lint one module and pair its text colours with their backgrounds.
 *
 * A rule's effective declarations merge every rule whose classes are a subset
 * of its own, fewest classes first, so `.primary:hover` and `.item.selected`
 * pair their colour with the base rule's background and the other way round.
 * That also pairs `.card .title`'s colour with `.card`'s surface, which is
 * where that text renders.
 */
export function scanModule(css: string, file: string): ScanResult {
  const root = postcss.parse(css, { from: file });
  const problems: ModuleProblem[] = [];
  root.walkDecls((decl) => {
    for (const problem of colorProblems(decl)) problems.push({ file, line: lineOf(decl), problem });
    const ring = focusRingProblem(decl);
    if (ring) problems.push({ file, line: lineOf(decl), problem: ring });
  });
  root.walkAtRules((at) => {
    if (at.name.toLowerCase() === "import") problems.push({ file, line: lineOf(at), problem: "@import in a module: compose classes instead" });
    if (/prefers-color-scheme/i.test(at.params)) {
      problems.push({ file, line: lineOf(at), problem: "prefers-color-scheme in a module: the tokens switch with the scheme" });
    }
  });

  const entries = styleRules(root).flatMap((rule) =>
    rule.selectors.map((selector) => ({
      selector,
      classes: classesOf(selector),
      line: lineOf(rule),
      decls: new Map(ownDecls(rule).map((d) => [d.prop.toLowerCase(), d.value])),
    })),
  );

  const pairs: ModulePair[] = [];
  for (const entry of entries) {
    const own = entry.decls;
    if (!own.has("color") && !own.has("background") && !own.has("background-color")) continue;
    const merged = new Map<string, string>();
    entries
      .filter((other) => other !== entry && other.classes.length <= entry.classes.length && other.classes.every((c) => entry.classes.includes(c)))
      .sort((a, b) => a.classes.length - b.classes.length)
      .forEach((other) => other.decls.forEach((v, k) => merged.set(k, v)));
    own.forEach((v, k) => merged.set(k, v));

    const fgToken = tokenOf(merged.get("color"));
    const bgToken = tokenOf(merged.get("background-color") ?? merged.get("background"));
    if (bgToken && bgToken !== "none" && fgToken === null) {
      problems.push({ file, line: entry.line, problem: `${entry.selector} sets a background but no text colour` });
      continue;
    }
    if (!fgToken || fgToken === "none" || !bgToken || bgToken === "none") continue;
    const { px, weight } = fontOf(merged);
    for (const scheme of ["light", "dark"] as const) {
      pairs.push({
        file,
        line: entry.line,
        selector: entry.selector,
        scheme,
        fg: colorValue(scheme, COLOR_VARS.get(fgToken)!).toLowerCase(),
        bg: colorValue(scheme, COLOR_VARS.get(bgToken)!).toLowerCase(),
        fgToken,
        bgToken,
        px,
        weight,
      });
    }
  }
  return { problems, pairs };
}

/** The pairs of a scan that miss WCAG AA, formatted for an assertion. */
export function failingPairs(pairs: ModulePair[]): string[] {
  return pairs
    .map((p) => ({ ...p, ...checkText(p.fg, p.bg, p.px, p.weight) }))
    .filter((p) => !p.passes)
    .map((p) => `${p.file}:${p.line} ${p.selector} [${p.scheme}] ${p.fgToken} on ${p.bgToken} = ${p.ratio}:1 (needs ${p.floor})`);
}

/**
 * Class names a component reads from its module that the module does not
 * define. CSS Modules hand back `undefined` for a typo, which renders as no
 * class at all and fails silently, so the reference has to be checked here.
 */
export function moduleImports(tsx: string): { binding: string; path: string }[] {
  return [...tsx.matchAll(/import\s+(\w+)\s+from\s+["']([^"']+\.module\.css)["']/g)].map((m) => ({
    binding: m[1],
    path: m[2],
  }));
}

/** The source without its import statements, whose module paths
 *  (`"./ui.module.css"`) would otherwise read as `ui.module`. */
function withoutImports(tsx: string): string {
  return tsx.replace(/^\s*import\s[^;]*?from\s+["'][^"']+["'];?/gm, "");
}

export function classReferences(source: string, binding: string): string[] {
  const tsx = withoutImports(source);
  const dot = [...tsx.matchAll(new RegExp(String.raw`\b${binding}\.([A-Za-z_]\w*)`, "g"))].map((m) => m[1]);
  const bracket = [...tsx.matchAll(new RegExp(String.raw`\b${binding}\[\s*["']([\w-]+)["']\s*\]`, "g"))].map((m) => m[1]);
  return [...dot, ...bracket];
}

/** `.module.css` imports in a form the reference check does not read
 *  (`import * as s`, `import s, { a }`, `?inline`, a bare side-effect import).
 *  Their classes would only surface as orphans, so they are refused outright. */
export function unreadModuleImports(tsx: string): string[] {
  const all = [...tsx.matchAll(/^\s*import\s[^;]*?["']([^"']+\.module\.css[^"']*)["']/gm)].map((m) => m[0].trim());
  const read = new Set(moduleImports(tsx).map((i) => i.path));
  return all.filter((statement) => {
    const m = /^import\s+\w+\s+from\s+["']([^"']+)["']/.exec(statement);
    return !m || !read.has(m[1]);
  });
}

const GLOBAL_COLOR_PROP = /^(color|background(-color)?|border(-[a-z]+)*|outline(-color)?)$/;

/**
 * Selectors in a global sheet that colour something above element specificity.
 * A module class is (0,1,0); `button:hover` is (0,1,1) and beats it, so the
 * module's own, checked colour would lose in the browser. `:where()` costs
 * nothing, and `:root` styles <html>, which no module class sits on.
 *
 * One exception: the focus ring, a bare `:focus-visible` that sets only
 * outline and an outer box-shadow. Both paint outside the control, so no
 * checked pair changes under it; an inset shadow could repaint the ground
 * under the text, so it does not count.
 */
export function globalRulesOutrankingClasses(css: string, file: string): string[] {
  const root = postcss.parse(css, { from: file });
  const found: string[] = [];
  for (const rule of styleRules(root)) {
    if (!ownDecls(rule).some((d) => GLOBAL_COLOR_PROP.test(d.prop.toLowerCase()))) continue;
    const ring =
      rule.selectors.length === 1 &&
      rule.selectors[0] === ":focus-visible" &&
      ownDecls(rule).every((d) => {
        const prop = d.prop.toLowerCase();
        return /^outline(-[a-z]+)?$/.test(prop) || (prop === "box-shadow" && !/\binset\b/i.test(d.value));
      });
    if (ring) continue;
    for (const selector of rule.selectors) {
      const rest = selector.replace(/:where\([^)]*\)/g, "").replace(/::[\w-]+/g, "").replace(/^:root$/, "");
      if (/[.#[:]/.test(rest)) found.push(`${file}:${lineOf(rule)} ${selector}`);
    }
  }
  return found;
}

/** A computed `styles[x]` cannot be checked statically, so it is not allowed. */
export function dynamicClassReferences(source: string, binding: string): number {
  const tsx = withoutImports(source);
  return [...tsx.matchAll(new RegExp(String.raw`\b${binding}\[\s*(?!["'])`, "g"))].length;
}
