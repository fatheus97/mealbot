import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "./contrast";
import baseline from "./hex-baseline.json";

/**
 * The new look's ratchet (docs/visual-remake-build.md). Colours come from theme
 * tokens (`T.fg`, `SCRIM`), so a hex literal or an `rgb()`/`hsl()` call in a
 * component is old-look code. Each file's
 * count must EQUAL the baseline: more means new hardcoded colour, fewer means a
 * migration that has to lower its number here, so the baseline can only fall.
 * A file not listed must have none. The last remake PR leaves this file empty.
 *
 * Not counted: tests, the token module, the brand page (it renders tokens), the
 * contrast guard itself, the admin dashboard, which keeps its own pinned
 * light palette and is not part of the remake, and the feedback screen
 * picture's marks (feedback/capture.ts): a white-under-red outline and a grey
 * over password fields, painted into the image in fixed colours so they show
 * on any page, light or dark. They are not the app's look.
 */
const EXEMPT = /^(test|theme|brand|components\/admin)\/|^feedback\/capture\.ts$/;
const HEX = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])|\b(?:rgba?|hsla?)\(/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

/** Every hex literal per file, so a failure can name what it counted. */
function hexLiterals(root: string, exempt: RegExp = EXEMPT): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const file of sources(root)) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (exempt.test(rel)) continue;
    const hits = stripComments(readFileSync(file, "utf-8")).match(HEX);
    if (hits) found[rel] = hits;
  }
  return found;
}

/** Files whose count differs from the baseline, with the literals counted: a
 *  string like "#bad" is all hex letters, so name it rather than leave a bare
 *  number to puzzle over. */
function describeDrift(found: Record<string, string[]>, base: Record<string, number>): string {
  const files = new Set([...Object.keys(found), ...Object.keys(base)]);
  return [...files]
    .filter((f) => (found[f]?.length ?? 0) !== (base[f] ?? 0))
    .sort()
    .map((f) => `${f}: baseline ${base[f] ?? 0}, now ${found[f]?.length ?? 0} [${(found[f] ?? []).join(", ")}]`)
    .join("\n");
}

describe("hex colour ratchet", () => {
  const src = resolve(process.cwd(), "src");
  const found = hexLiterals(src);
  const counts = Object.fromEntries(Object.entries(found).map(([f, hits]) => [f, hits.length]));

  it("counts colours at all", () => {
    // Guards the guard: the baseline is empty, so a broken walk or pattern
    // would pass an empty map against it. The admin palette is exempt and
    // keeps its hex colours, so the same walk with nothing exempt must count
    // them.
    const everything = hexLiterals(src, /(?!)/);
    expect(everything["components/admin/theme.ts"]?.length ?? 0).toBeGreaterThan(5);
    // ...and an exemption that swallows everything (a stray `|` in EXEMPT)
    // would pass too, so the app itself must still be in the walk.
    const walked = sources(src)
      .map((file) => relative(src, file).replace(/\\/g, "/"))
      .filter((rel) => !EXEMPT.test(rel));
    expect(walked).toContain("components/MealPlanner.tsx");
    expect(walked.length).toBeGreaterThan(50);
  });

  it("matches the baseline exactly (lower it when a screen migrates)", () => {
    // After migrating a screen, rewrite the baseline with
    //   UPDATE_HEX_BASELINE=1 npx vitest run src/test/hexRatchet.test.ts
    // and check its diff: every change must be a fall. A rise is new
    // hardcoded colour, which belongs in tokens instead.
    if (process.env.UPDATE_HEX_BASELINE) {
      writeFileSync(resolve(src, "test/hex-baseline.json"), `${JSON.stringify(counts, null, 2)}\n`);
      return;
    }
    expect(counts, describeDrift(found, baseline)).toEqual(baseline);
  });

  it("does not count a hex inside a comment, an id selector or a longer word", () => {
    expect(stripComments("// was #16a34a\nconst a = 1;").match(HEX)).toBeNull();
    expect("#plan > li".match(HEX)).toBeNull();
    expect("#abc-def #12345".match(HEX)).toBeNull();
    expect('color: "#fff", bg: "#1C1B1B"'.match(HEX)).toEqual(["#fff", "#1C1B1B"]);
    // A colour function counts too: the dialog backdrops were rgba() until
    // the scrim token, and the hex pattern alone never saw them.
    expect('bg: "rgba(0, 0, 0, 0.45)", c: "hsl(0 0% 0%)"'.match(HEX)).toEqual(["rgba(", "hsl("]);
    expect("const hsla = 1; lightRgb(2);".match(HEX)).toBeNull();
  });
});
