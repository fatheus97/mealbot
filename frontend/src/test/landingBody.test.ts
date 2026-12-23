/// <reference types="node" />
// Enforces the liability guardrail as a build-time check, not just a review
// convention (docs/landing-page-plan.md — "Liability guardrails (enforced,
// not just advisory)"). A future edit to the marketing copy that drops the
// disclaimer or reintroduces a forbidden endorsement/medical phrase should
// fail the build, not just hope someone notices in review.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const distIndexPath = resolve(process.cwd(), "dist/index.html");
const hasBuiltOutput = existsSync(distIndexPath);

// The exact wording shipped on the DietarySelector chip UI
// (frontend/src/components/DietarySelector.tsx) — reused verbatim here so
// the landing page's promise matches what the product actually does.
const VERBATIM_DISCLAIMER =
  "Recipes are screened against your selected allergens and their common derivatives — this is a helper, not a guarantee. Always check product labels yourself.";

// Specific compound CLAIMS, not bare words (a bare "safe" would false-positive
// on legitimate uses like "safety-focused") — see docs/landing-page-plan.md's
// liability guardrails for the exact list.
const FORBIDDEN_PHRASES: RegExp[] = [
  /safe\s+for\s+(your|any)\s+allergy/i,
  /allergen-free/i,
  /hypoallergenic/i,
  /clinically\s+approved/i,
  /clinically\s+tested/i,
  /doctor-recommended/i,
  /medically\s+approved/i,
  /\bprescribed\b/i,
  /\b(cures|treats|prevents)\b/i,
  // Only the allergens a person declares are checked, and never sulphites.
  /(screened|checked)\s+against\s+the\s+(14|EU-14)/i,
];

describe("landing body copy (built dist/index.html)", () => {
  it("dist/index.html exists (run `npm run build` first)", () => {
    expect(hasBuiltOutput).toBe(true);
  });

  describe.skipIf(!hasBuiltOutput)("liability + CTA markup", () => {
    const html = readFileSync(distIndexPath, "utf-8");
    const body = html.match(/<body>([\s\S]*?)<\/body>/)?.[1] ?? "";

    it("carries the verbatim DietarySelector disclaimer", () => {
      // Collapse whitespace before comparing — the source hand-wraps this
      // sentence across lines for readability, which a browser (and a
      // reader) collapses to the same continuous text; a literal multi-line
      // match would fail on source formatting that has zero effect on what
      // actually renders.
      const normalized = body.replace(/\s+/g, " ").trim();
      expect(normalized).toContain(VERBATIM_DISCLAIMER);
    });

    it("matches zero forbidden endorsement/medical-advice phrases", () => {
      for (const pattern of FORBIDDEN_PHRASES) {
        expect(body).not.toMatch(pattern);
      }
    });

    it("names all 14 EU allergens", () => {
      const allergens = [
        "Gluten",
        "Crustaceans",
        "Eggs",
        "Fish",
        "Peanuts",
        "Soy",
        "Milk",
        "Tree nuts",
        "Celery",
        "Mustard",
        "Sesame",
        "Sulphites",
        "Lupin",
        "Molluscs",
      ];
      for (const allergen of allergens) {
        expect(body).toContain(allergen);
      }
    });

    it("has the CTA baseline: the trial + Log in to /app, in a reserved container", () => {
      expect(body).toContain('id="cta-box"');
      // Registration is open, so the static page says so: a real link to /app
      // (works with JS disabled) that cta.ts turns into the #access anchor
      // only when /api/config says registration is closed.
      expect(body).toMatch(/<a id="cta-primary" class="btn btn-primary" href="\/app">Try 10 days free<\/a>/);
      expect(body).toMatch(/<h2 id="access-heading">Questions before you start\?<\/h2>/);
      expect(body).toContain('id="access-form"');
      expect(body).toContain('id="cta-login"');
      expect(body).toMatch(/id="cta-login"[^>]*href="\/app"/);
    });

    it("no element carries `hidden` without a rule that actually hides it", () => {
      // `.btn` sets display:inline-block, and an author rule beats the UA
      // stylesheet's `[hidden] { display:none }` — so a .btn with the hidden
      // attribute renders anyway. That shipped: a no-JS-only fallback button
      // was visible to every visitor. Asserting the *attribute* is what let it
      // through, so assert the CSS that backs it instead.
      const styleBlock = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
      const hiddenBtn = /class="[^"]*\bbtn\b[^"]*"[^>]*\shidden|hidden[^>]*class="[^"]*\bbtn\b/;
      if (hiddenBtn.test(body)) {
        expect(styleBlock).toMatch(/\.btn\[hidden\]\s*\{[^}]*display:\s*none/);
      }
      // The guard itself must exist regardless, so a future `hidden` .btn is
      // hidden by default rather than depending on someone adding it then.
      expect(styleBlock).toMatch(/\.btn\[hidden\]\s*\{[^}]*display:\s*none/);
    });

    it("keeps an always-visible mailto as the no-JS path (no separate fallback button)", () => {
      // The <noscript> block hides the form; the contact line below it is what
      // a no-JS visitor uses, so it must NOT be inside noscript or hidden.
      expect(body).toContain("mailto:info@trymealbot.com");
      expect(body).not.toContain('id="access-noscript"');
      const noscript = body.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? "";
      expect(noscript).toContain("#access-form");
      expect(noscript).not.toContain("mailto:");
    });

    it("the demo CTA is reserved (present, invisible) by default — not removed from the flow", () => {
      // A plain `hidden` attribute (display:none) would change how many
      // boxes flex-wrap lays out the moment the enhancement script reveals
      // it, resizing #cta-box — this is the CLS bug the visibility-based
      // .cta-reserved class exists to avoid. Assert the button stays IN the
      // markup (present) and carries the reserved class (invisible), not
      // that it's absent.
      expect(body).toMatch(/id="cta-demo"[^>]*class="[^"]*\bcta-reserved\b/);
    });

    it("mounts a different JS bundle than the SPA (app.html) — not the shared old entry", () => {
      // Vite rewrites <script src> to a hashed dist/assets/... path at build
      // time, so the SOURCE path ("/src/landing/main.ts") never appears in
      // built output — compare against app.html's bundle instead, which is
      // the actual thing this test needs to prove: the landing no longer
      // shares the SPA's entry module.
      const indexScript = html.match(/<script type="module"[^>]*src="([^"]+)"/)?.[1];
      expect(indexScript).toBeTruthy();
      expect(existsSync(resolve(process.cwd(), "dist", indexScript!.replace(/^\//, "")))).toBe(true);

      const appHtmlPath = resolve(process.cwd(), "dist/app.html");
      expect(existsSync(appHtmlPath)).toBe(true);
      const appHtml = readFileSync(appHtmlPath, "utf-8");
      const appScript = appHtml.match(/<script type="module"[^>]*src="([^"]+)"/)?.[1];
      expect(appScript).toBeTruthy();

      expect(indexScript).not.toBe(appScript);
    });

    it("references no third-party hosts in the body (CSP: img-src/connect-src 'self')", () => {
      const externalHostAttr = /(?:href|src)="https?:\/\/(?!trymealbot\.com)[^"]+"/;
      expect(body).not.toMatch(externalHostAttr);
    });
  });
});
