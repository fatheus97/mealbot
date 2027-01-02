import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classReferences,
  dynamicClassReferences,
  failingPairs,
  globalRulesOutrankingClasses,
  moduleClasses,
  moduleImports,
  scanModule,
  unreadModuleImports,
} from "./cssModules";
import postcss from "postcss";
import { COLOR_KEYS, colorValue } from "../theme/tokens";
import { contrastRatio } from "./contrast";

const src = resolve(process.cwd(), "src");

function walk(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, pattern);
    return pattern.test(entry.name) ? [full] : [];
  });
}

const modules = walk(src, /\.module\.css$/);
const components = walk(src, /\.tsx?$/).filter((f) => !/\.test\./.test(f));
const rel = (f: string) => relative(process.cwd(), f).replace(/\\/g, "/");

const problems = (css: string) => scanModule(css, "x.module.css").problems.map((p) => p.problem);
const fails = (css: string) => failingPairs(scanModule(css, "x.module.css").pairs);

describe("CSS Modules colour only with brand tokens", () => {
  it("accepts tokens and the colourless keywords", () => {
    expect(
      problems(`
        .a { color: var(--fg); background: var(--surface); border: 1px solid var(--line); }
        .b { background: transparent; color: inherit; outline: 2px solid var(--fg); outline-offset: 2px; }
        .c { box-shadow: inset 0 0 0 1px var(--line-strong); border-radius: var(--radius); font-family: var(--font); }
      `),
    ).toEqual([]);
  });

  it.each([
    [".a { color: #1c1b1b; }", "hex colour in color: use a token"],
    [".a { background: rgb(0 0 0 / 0.1); color: var(--fg); }", "colour function in background: use a token"],
    [".a { border: 1px solid hsl(0 0% 50%); }", "colour function in border: use a token"],
    [".a { color: white; }", '"white" in color: only tokens colour a module'],
    [".a { border: 1px solid red; }", '"red" in border: only tokens colour a module'],
    [".a { color: var(--fg-mute); }", "unknown custom property --fg-mute"],
    [".a { color: var(--fg, #000); }", "fallback in var(--fg): tokens always resolve, drop it"],
  ])("rejects %s", (css, problem) => {
    expect(problems(css)).toContain(problem);
  });

  it.each([
    ".a:focus { outline: none; }",
    ".a { outline: 0; }",
    ".a { outline: 0 solid var(--fg); }",
    ".a { outline: 2px solid transparent; }",
    ".a { outline-style: none; }",
    ".a { outline-width: 0px; }",
    ".a { outline-color: transparent; }",
  ])("rejects switching the focus ring off: %s", (css) => {
    expect(problems(css).filter((p) => /focus ring/.test(p))).toHaveLength(1);
  });

  it("leaves a visible outline and its offset alone", () => {
    expect(
      problems(".a { outline: 2px solid var(--fg); outline-offset: 0; outline-width: 2px; } .b { outline: 0.5px solid var(--fg); }"),
    ).toEqual([]);
  });

  it("sees a literal inside @media and a pseudo-class", () => {
    expect(problems("@media (max-width: 640px) { .a:hover { color: #fff; } }")).toEqual([
      "hex colour in color: use a token",
    ]);
  });

  it("ignores comments", () => {
    expect(problems("/* was #fff, now a token */ .a { color: var(--fg); }")).toEqual([]);
  });

  it("refuses a colour-scheme branch: the tokens already switch", () => {
    expect(problems("@media (prefers-color-scheme: dark) { .a { color: var(--fg); } }")).toEqual([
      "prefers-color-scheme in a module: the tokens switch with the scheme",
    ]);
  });

  it("does not count a :global() class as the module's own", () => {
    expect([...moduleClasses(":global(.legacy) .a { color: var(--fg); }")]).toEqual(["a"]);
  });

  it("requires a text colour wherever a background is set", () => {
    expect(problems(".a { background: var(--primary); }")).toEqual([
      ".a sets a background but no text colour",
    ]);
    expect(problems(".a { background: transparent; }")).toEqual([]);
  });

  it("takes the colour of a pseudo-class or modifier from its base rule", () => {
    const css = `
      .item { color: var(--fg); background: var(--surface); }
      .item:hover { background: var(--primary-soft); }
      .item.on { background: var(--fg); color: var(--bg); }
    `;
    expect(problems(css)).toEqual([]);
    const seen = scanModule(css, "x.module.css").pairs.filter((p) => p.scheme === "light");
    expect(seen.map((p) => `${p.selector}: ${p.fgToken} on ${p.bgToken}`)).toEqual([
      ".item: --fg on --surface",
      ".item:hover: --fg on --primary-soft",
      ".item.on: --bg on --fg",
    ]);
  });
});

describe("CSS Modules contrast, in both schemes", () => {
  it("passes token pairs the brand made for each other", () => {
    expect(fails(".a { color: var(--on-primary); background: var(--primary); }")).toEqual([]);
    expect(fails(".a { color: var(--primary-text); background: var(--primary-soft); }")).toEqual([]);
  });

  it("fails a pair the tokens were never meant for (negative control)", () => {
    // fgMuted on primary is the inline guard's own pinned failure: if this
    // passes, the module scan has stopped resolving tokens.
    const failing = fails(".a { color: var(--fg-muted); background: var(--primary); }");
    expect(failing.length).toBeGreaterThan(0);
    expect(failing[0]).toMatch(/--fg-muted on --primary/);
  });

  it("fails a hover state that lands its base colour on a bad background", () => {
    expect(fails(".a { color: var(--fg-muted); background: var(--surface); } .a:hover { background: var(--primary); }")).not.toEqual([]);
  });

  it("grades large text on the 3:1 floor only when it is large", () => {
    const css = (size: string) => `.a { color: var(--fg-muted); background: var(--primary); font-size: ${size}; }`;
    const at = (size: string) => scanModule(css(size), "x.module.css").pairs[0].px;
    expect(at("13px")).toBe(13);
    expect(at("1.5rem")).toBe(24);
  });
});

describe("the app's CSS Modules", () => {
  it("finds the module files (guards the walk)", () => {
    // ui.module.css is the shared base every restyled screen uses; if the walk
    // misses it, every assertion below passes over nothing.
    expect(modules.map(rel)).toContain("src/theme/ui.module.css");
  });

  const scans = modules.map((f) => scanModule(readFileSync(f, "utf-8"), rel(f)));

  it("colour only with tokens", () => {
    expect(scans.flatMap((s) => s.problems.map((p) => `${p.file}:${p.line} ${p.problem}`))).toEqual([]);
  });

  it("meet WCAG AA in light and dark", () => {
    const pairs = scans.flatMap((s) => s.pairs);
    expect(pairs.length).toBeGreaterThan(0);
    expect(failingPairs(pairs)).toEqual([]);
  });

  it("define every class a component reads, and every class they define is read", () => {
    const used = new Map<string, Set<string>>();
    const missing: string[] = [];
    const dynamic: string[] = [];
    for (const file of components) {
      const tsx = readFileSync(file, "utf-8");
      for (const { binding, path } of moduleImports(tsx)) {
        const target = resolve(dirname(file), path);
        if (!existsSync(target)) {
          missing.push(`${rel(file)}: ${path} does not exist`);
          continue;
        }
        const defined = moduleClasses(readFileSync(target, "utf-8"), rel(target));
        const refs = classReferences(tsx, binding);
        const seen = used.get(target) ?? new Set<string>();
        for (const name of refs) {
          seen.add(name);
          if (!defined.has(name)) missing.push(`${rel(file)}: ${binding}.${name} is not in ${path}`);
        }
        used.set(target, seen);
        if (dynamicClassReferences(tsx, binding) > 0) dynamic.push(`${rel(file)}: ${binding}[…] with a computed key`);
      }
    }
    expect(missing).toEqual([]);
    expect(dynamic).toEqual([]);
    expect(components.flatMap((f) => unreadModuleImports(readFileSync(f, "utf-8")).map((i) => `${rel(f)}: ${i}`))).toEqual([]);
    const orphans = modules.flatMap((f) => {
      const read = used.get(f) ?? new Set<string>();
      return [...moduleClasses(readFileSync(f, "utf-8"), rel(f))]
        .filter((name) => !read.has(name))
        .map((name) => `${rel(f)}: .${name} is never used`);
    });
    expect(orphans).toEqual([]);
  });
});

describe("the global sheet never outranks a module class", () => {
  it("colours index.css only at element specificity", () => {
    // index.css's button:hover was (0,1,1) and ringed the green .primary grey.
    expect(globalRulesOutrankingClasses(readFileSync(resolve(src, "index.css"), "utf-8"), "src/index.css")).toEqual([]);
  });

  it("flags a pseudo-class or class rule that colours, and nothing else (negative control)", () => {
    const css = `
      :root { color: var(--fg); background-color: var(--bg); }
      button { color: var(--fg); }
      button:where(:hover) { border-color: var(--line-strong); }
      a:hover { text-decoration: underline; }
      button:hover { border-color: var(--line-strong); }
      .x, input[type="number"] { background: var(--surface); color: var(--fg); }
      :focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; box-shadow: 0 0 0 2px var(--bg); }
      :focus-visible { outline: 2px solid var(--fg); color: var(--fg); }
      :focus-visible { outline: 2px solid var(--fg); box-shadow: inset 0 0 0 99px var(--fg); }
      button:focus-visible { outline-color: var(--fg); }
    `;
    // The bare ring is allowed; a ring that also colours text, repaints the
    // ground with an inset shadow, or is scoped to an element, is not.
    expect(globalRulesOutrankingClasses(css, "g.css").map((f) => f.replace(/^g\.css:\d+ /, ""))).toEqual([
      "button:hover",
      ".x",
      'input[type="number"]',
      ":focus-visible",
      ":focus-visible",
      "button:focus-visible",
    ]);
  });
});

describe("the focus ring", () => {
  const decls = (css: string, selector: string): Record<string, string> => {
    const out: Record<string, string> = {};
    postcss.parse(css).walkRules((rule) => {
      if (rule.selector === selector) rule.walkDecls((d) => void (out[d.prop] = d.value));
    });
    return out;
  };

  it("is drawn in two layers: the ink ring, and the page colour in the gap under it", () => {
    expect(decls(readFileSync(resolve(src, "index.css"), "utf-8"), ":focus-visible")).toEqual({
      outline: "2px solid var(--fg)",
      // The band's spread equals the offset, so it fills the gap exactly.
      "outline-offset": "2px",
      "box-shadow": "0 0 0 2px var(--bg)",
    });
  });

  it("draws the same two layers inside a control its parent clips", () => {
    expect(decls(readFileSync(resolve(src, "theme/ui.module.css"), "utf-8"), ".focusInside:focus-visible")).toEqual({
      // On a borderless control: band at the edge (0 to 2px in), ring right
      // inside it (2 to 4px in). A border narrows the band by its width.
      "outline-offset": "-4px",
      "box-shadow": "inset 0 0 0 2px var(--bg)",
    });
  });

  it.each(["light", "dark"] as const)("shows on every token ground in %s", (scheme) => {
    const ring = colorValue(scheme, "fg");
    const band = colorValue(scheme, "bg");
    // Ring against band, then one of the two against whatever is around it
    // (WCAG 1.4.11, 3:1 for a focus indicator).
    expect(contrastRatio(ring, band)).toBeGreaterThanOrEqual(3);
    const lost = COLOR_KEYS.filter((key) => {
      const ground = colorValue(scheme, key);
      return Math.max(contrastRatio(ring, ground), contrastRatio(band, ground)) < 3;
    });
    expect(lost).toEqual([]);
  });
});

describe("class reference parsing", () => {
  const tsx = `import styles from "./A.module.css";
    const x = <b className={styles.primary} />;
    const y = styles["secondary"];
    const z = styles[kind];`;

  it("reads dotted and quoted references", () => {
    expect(moduleImports(tsx)).toEqual([{ binding: "styles", path: "./A.module.css" }]);
    expect(classReferences(tsx, "styles")).toEqual(["primary", "secondary"]);
  });

  it("does not read the import path as a reference", () => {
    // `import ui from "./theme/ui.module.css"` contains `ui.module`; reading
    // it as a class failed the first real module this guard met.
    expect(classReferences(`import ui from "./theme/ui.module.css";\n<b className={ui.primary} />`, "ui")).toEqual(["primary"]);
  });

  it("refuses the import forms the reference check cannot read", () => {
    const tsx = `import a from "./A.module.css";
import * as b from "./B.module.css";
import c, { d } from "./C.module.css";
import e from "./E.module.css?inline";
import "./F.module.css";
import g from "./plain.css";`;
    expect(unreadModuleImports(tsx)).toEqual([
      'import * as b from "./B.module.css"',
      'import c, { d } from "./C.module.css"',
      'import e from "./E.module.css?inline"',
      'import "./F.module.css"',
    ]);
  });

  it("counts a computed key, which cannot be checked", () => {
    expect(dynamicClassReferences(tsx, "styles")).toBe(1);
  });
});

describe("A food's name beside its amount", () => {
  // "overflow-wrap: anywhere" lets a name shrink to one letter, so "2 plechovky (480 g po slití)"
  // once left "bílé fazole v plechovce" one letter a line in the right panel.
  it.each([
    ["components/Fridge.module.css", ".open", ".name"],
    ["components/ShoppingList.module.css", ".row", ".name"],
    ["components/MissingIngredients.module.css", ".food", ".name"],
    ["components/recipe/CookMode.module.css", ".ingredient", ".ingredientName"],
    ["components/recipe/Recipe.module.css", ".row", ".row > :first-child"],
  ])("keeps its words whole in %s", (file, row, name) => {
    const says: Record<string, Record<string, string>> = {};
    postcss.parse(readFileSync(join(src, file), "utf8")).walkRules((rule) => {
      rule.walkDecls((d) => void ((says[rule.selector] ??= {})[d.prop] = d.value));
    });
    expect(says[row]).toMatchObject({ "flex-wrap": "wrap" });
    expect(says[name]).toMatchObject({ "overflow-wrap": "break-word", "max-width": "100%" });
    expect(says[name]).not.toHaveProperty("min-width");
  });
});
