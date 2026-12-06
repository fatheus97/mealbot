import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "./contrast";
import baseline from "./hex-baseline.json";

/**
 * The new look's ratchet (docs/visual-remake-build.md). Colours come from theme
 * tokens (`T.fg`), so a hex literal in a component is old-look code. Each file's
 * count must EQUAL the baseline: more means new hardcoded colour, fewer means a
 * migration that has to lower its number here, so the baseline can only fall.
 * A file not listed must have none. The last remake PR leaves this file empty.
 *
 * Not counted: tests, the token module, the brand page (it renders tokens), the
 * contrast guard itself and the admin dashboard, which keeps its own pinned
 * light palette and is not part of the remake.
 */
const EXEMPT = /^(test|theme|brand|components\/admin)\//;
const HEX = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

function hexCounts(root: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of sources(root)) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (EXEMPT.test(rel)) continue;
    const n = stripComments(readFileSync(file, "utf-8")).match(HEX)?.length ?? 0;
    if (n > 0) counts[rel] = n;
  }
  return counts;
}

describe("hex colour ratchet", () => {
  const src = resolve(process.cwd(), "src");
  const counts = hexCounts(src);

  it("counts colours at all", () => {
    // Guards the guard: a broken walk would pass an empty map against an
    // emptied baseline.
    expect(Object.keys(counts).length + Object.keys(baseline).length).toBeGreaterThan(0);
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
    expect(counts).toEqual(baseline);
  });

  it("does not count a hex inside a comment, an id selector or a longer word", () => {
    expect(stripComments("// was #16a34a\nconst a = 1;").match(HEX)).toBeNull();
    expect("#plan > li".match(HEX)).toBeNull();
    expect("#abc-def #12345".match(HEX)).toBeNull();
    expect('color: "#fff", bg: "#1C1B1B"'.match(HEX)).toEqual(["#fff", "#1C1B1B"]);
  });
});
