/// <reference types="node" />
// This file inspects the build OUTPUT via Node's fs/path, not browser APIs.
// It runs under Node regardless of vitest.config.ts's jsdom `environment`
// (that only controls whether `window`/`document` exist) — but tsconfig.app.json
// (which covers all of src/, incl. this file) intentionally omits "node" from
// its types, since the rest of src/ is browser code. The reference above scopes
// Node globals to just this file instead of widening the whole app's type surface.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import tokens from "../../public/brand/tokens.json";

// Reads the BUILT output (dist/index.html), not the source template — the
// build is what a crawler/social-unfurl bot and nginx actually serve, and
// reading it catches a Vite transform silently mangling a tag. Requires
// `npm run build` to have already run: true in CI (the frontend-build job
// runs `npm run build` then `npm test` in the same job); locally, run
// `npm run build` before `vitest run` — see docs/landing-page-plan.md.
const distIndexPath = resolve(process.cwd(), "dist/index.html");
const hasBuiltOutput = existsSync(distIndexPath);

describe.each(["index.html", "cs/index.html"])("the iPhone app on %s", (file) => {
  const page = readFileSync(resolve(process.cwd(), file), "utf-8");

  it("is offered by Safari's banner and by a link, both to the same app", () => {
    const ids = [/<meta name="apple-itunes-app" content="app-id=(\d+)" \/>/, /<a href="https:\/\/apps\.apple\.com\/app\/id(\d+)"/, /"installUrl": "https:\/\/apps\.apple\.com\/app\/id(\d+)"/];
    expect(ids.map((id) => page.match(id)?.[1])).toEqual(Array(3).fill("6852156242"));
  });
});

describe("landing <head> (built dist/index.html)", () => {
  // Nothing enforces build-before-test ordering here — `npm test` is plain
  // `vitest run` with no pretest step, so this only holds today because
  // ci.yml happens to run `npm run build` right before `npm test`. Assert
  // the precondition itself, unconditionally, so a missing build is a loud
  // failure rather than the rest of this file silently reporting 0 tests.
  it("dist/index.html exists (run `npm run build` first)", () => {
    expect(hasBuiltOutput).toBe(true);
  });

  describe.skipIf(!hasBuiltOutput)("head content", () => {
    const html = readFileSync(distIndexPath, "utf-8");
    const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? "";

    it("has a real title, not the Vite scaffold placeholder", () => {
      expect(html).toMatch(/<title>[^<]{10,70}<\/title>/);
      expect(html).not.toContain("mealbot-frontend");
    });

    it("has a meta description of a healthy length for search snippets", () => {
      // [^>]* (not [\s\S]*?) so this can't accidentally span past the tag into
      // unrelated markup; attributes may be reordered/multi-line by hand-authoring
      // or a future Vite transform, so don't assume name= immediately precedes content=.
      const match = head.match(/<meta[^>]*\bname="description"[^>]*\bcontent="([^"]+)"/);
      expect(match).not.toBeNull();
      expect(match![1].length).toBeGreaterThan(50);
      expect(match![1].length).toBeLessThan(165);
    });

    it("has a canonical link pointing at the production origin", () => {
      expect(head).toContain('<link rel="canonical" href="https://trymealbot.com/"');
    });

    it("has Open Graph and Twitter card tags", () => {
      expect(head).toContain('property="og:type"');
      expect(head).toContain('property="og:title"');
      expect(head).toContain('property="og:description"');
      expect(head).toContain('property="og:url"');
      expect(head).toContain('name="twitter:card"');
      expect(head).toContain('name="twitter:title"');
    });

    it("declares an ABSOLUTE og:image — a relative one yields no card at all", () => {
      // Several scrapers, Facebook's included, ignore a relative og:image
      // outright rather than resolving it against og:url. "/og.png" would look
      // correct in the source and produce a text-only unfurl in every client,
      // which is exactly the state this replaced.
      const src = head.match(/property="og:image"\s+content="([^"]+)"/)?.[1];
      expect(src, "og:image is missing").toBeDefined();
      expect(src).toBe("https://trymealbot.com/og.png");
    });

    it("declares the image's dimensions and alt text", () => {
      // Dimensions let a scraper lay the card out before the bytes arrive.
      expect(head).toContain('property="og:image:width" content="1200"');
      expect(head).toContain('property="og:image:height" content="630"');
      const alt = head.match(/property="og:image:alt"\s+content="([^"]+)"/)?.[1];
      expect(alt?.length ?? 0).toBeGreaterThan(20);
    });

    it("uses the large Twitter card, not the square one", () => {
      // `summary` crops a 1200x630 image to a square thumbnail and throws away
      // the claim the card exists to carry.
      expect(head).toContain('name="twitter:card" content="summary_large_image"');
      expect(head).not.toContain('name="twitter:card" content="summary"');
    });

    it.each([
      ["og-card.svg", "3cf687a42e48e7f9e62e9045df9f853ead406605d8dc7cd80130e580502b8e3c"],
      ["og-card-cs.svg", "bce4cf51607992499cdb80a99fe119dcabd12a7c65dcb1bb48a047e885e14490"],
    ])("has not edited %s without regenerating its PNG", (card, drawnFrom) => {
      // The PNG is produced by hand (docker one-liner in index.html's og:image
      // comment), so the two can drift silently: edit the SVG, forget the
      // regen, and every other assertion here still passes because they check
      // the PNG's dimensions and magic bytes, not its CONTENT.
      //
      // This pins the SVG's hash as of the last regeneration. It does not prove
      // the PNG matches the SVG — nothing cheap can, without rendering in CI —
      // it proves nobody changed the source without acknowledging the PNG.
      // Editing the card is therefore: edit SVG, regenerate, update this hash.
      // Line endings are NORMALIZED before hashing, and that is load-bearing
      // rather than tidy: this repo's Windows working copies are CRLF while the
      // committed blob and every CI checkout are LF, so a hash of the raw bytes
      // is a different value on the maintainer's machine than in CI. The first
      // version of this test pinned the CRLF hash and failed instantly on
      // Linux. The guard is about the card's CONTENT; the file's line endings
      // are not part of it.
      const svg = readFileSync(resolve(process.cwd(), card), "utf-8");
      const hash = createHash("sha256").update(svg.split("\r\n").join("\n")).digest("hex");
      expect(
        hash,
        `${card} changed. Regenerate the cards in public/ (see the og:image ` +
          "comment in index.html), confirm the new card renders, then update " +
          "this hash.",
      ).toBe(drawnFrom);
    });

    it.each(["og-card.svg", "og-card-cs.svg"])("draws %s in the brand's light colours only", (card) => {
      // The card is the first thing a shared link shows, so it wears the
      // brand like the page does: every fill is a light-scheme token value.
      const svg = readFileSync(resolve(process.cwd(), card), "utf-8");
      const brand = Object.values(tokens.color.light).map((c) => c.value.toLowerCase());
      const fills = [...svg.matchAll(/(?:fill|stroke)="(#[0-9a-fA-F]{3,8})"/g)].map((m) => m[1].toLowerCase());
      expect(fills.length).toBeGreaterThan(0);
      expect(fills.filter((f) => !brand.includes(f))).toEqual([]);
      // Every line, not just one: libvips falls back to DejaVu without a word.
      const families = [...svg.matchAll(/font-family="([^"]+)"/g)].map((m) => m[1]);
      expect(families.length).toBeGreaterThan(0);
      expect(families.filter((f) => !f.startsWith("Archivo,"))).toEqual([]);
    });

    it.each(["og.png", "og-cs.png"])("ships an %s that is really a 1200x630 PNG", (card) => {
      // The tags above are satisfiable by a broken or absent file. Read the
      // actual bytes: PNG magic, then the IHDR width/height at offsets 16..23.
      // A card whose declared dimensions disagree with the file gets laid out
      // wrong in every client that trusted the meta tag.
      const png = resolve(process.cwd(), "dist", card);
      expect(existsSync(png), `dist/${card} is missing`).toBe(true);
      const buf = readFileSync(png);
      expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(buf.readUInt32BE(16)).toBe(1200);
      expect(buf.readUInt32BE(20)).toBe(630);
      // Bigger than a placeholder, smaller than the 5 MB most scrapers fetch.
      expect(buf.length).toBeGreaterThan(5_000);
      expect(buf.length).toBeLessThan(1_000_000);
    });

    it("has valid JSON-LD for Organization + SoftwareApplication + FAQPage with no price/offers", () => {
      // Attribute-tolerant: the block carries id="faq-schema" so cta.ts can
      // find and rewrite the availability answer when registration opens.
      // Pinning the exact opening tag made adding that id look like a missing
      // JSON-LD block.
      const match = head.match(
        /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/,
      );
      expect(match).not.toBeNull();
      const data = JSON.parse(match![1]);
      const graph = data["@graph"] as Array<{ "@type": string }>;
      const types = graph.map((n) => n["@type"]);
      expect(types).toContain("Organization");
      expect(types).toContain("SoftwareApplication");
      // FAQPage should mirror the on-page FAQ (see landingBody.test.ts for the
      // visible copy) — at least as many questions as the FAQ section renders.
      const faqPage = graph.find((n) => n["@type"] === "FAQPage") as
        | { mainEntity: Array<{ "@type": string }> }
        | undefined;
      expect(faqPage).toBeDefined();
      expect(faqPage!.mainEntity.length).toBeGreaterThanOrEqual(5);
      // Price is deliberately omitted from structured data — Stripe checkout is
      // the authoritative source for the live figure, and a hardcoded price
      // here would silently go stale. Guard against it creeping back in.
      expect(head).not.toMatch(/"(price|offers)"\s*:/i);
    });

    // CSP compliance guard: nginx enforces script-src/style-src/font-src/
    // img-src 'self' (+ data:), so nothing in <head> may reference a
    // third-party host. This fails the build the instant anyone hotlinks a
    // CDN font/script/image/analytics beacon.
    it("references no third-party hosts in <head>", () => {
      const externalHostAttr = /(?:href|src|content)="https?:\/\/(?!trymealbot\.com)[^"]+"/;
      expect(head).not.toMatch(externalHostAttr);
    });

    it("every self-hosted asset referenced in <head> exists in the build output", () => {
      const assetPaths = [...head.matchAll(/(?:href|src)="\/([^"]+\.(?:svg|ico|png|webmanifest|json|js))"/g)].map(
        (m) => m[1],
      );
      expect(assetPaths.length).toBeGreaterThan(0);
      for (const asset of assetPaths) {
        expect(existsSync(resolve(process.cwd(), "dist", asset))).toBe(true);
      }
    });
  });
});
