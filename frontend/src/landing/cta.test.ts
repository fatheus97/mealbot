import { describe, it, expect, beforeEach } from "vitest";
import {
  applyConfig,
  applyRegistrationCopy,
  forwardSearchOnAppLinks,
  loggedInRedirectTarget,
  paramForwardTarget,
  registrationClosed,
  type PublicConfig,
  type RegistrationCopyElements,
} from "./cta";

function link(): HTMLAnchorElement {
  return document.createElement("a");
}

describe("paramForwardTarget", () => {
  it("forwards a reset_token param to /app", () => {
    expect(paramForwardTarget("?reset_token=abc")).toBe("/app?reset_token=abc");
  });

  it("forwards an invite param to /app", () => {
    expect(paramForwardTarget("?invite=xyz")).toBe("/app?invite=xyz");
  });

  it("forwards a billing param to /app", () => {
    expect(paramForwardTarget("?billing=success")).toBe("/app?billing=success");
  });

  it("does not forward a plain visit with no query string", () => {
    expect(paramForwardTarget("")).toBeNull();
  });

  it("does not forward a visit carrying only utm params", () => {
    expect(paramForwardTarget("?utm_source=google&utm_medium=cpc")).toBeNull();
  });

  it("preserves the full query string (including any utm params alongside the forwarded one)", () => {
    expect(paramForwardTarget("?invite=xyz&utm_source=newsletter")).toBe(
      "/app?invite=xyz&utm_source=newsletter",
    );
  });
});

describe("loggedInRedirectTarget", () => {
  it("returns null when there is no logged-in hint", () => {
    expect(loggedInRedirectTarget(false, "/", "")).toBeNull();
  });

  it("redirects to /app, preserving the query string, when the hint is present", () => {
    expect(loggedInRedirectTarget(true, "/", "?utm_source=google")).toBe("/app?utm_source=google");
  });

  // Every path nginx.conf serves a main landing at: `location = /`, `= /cs`,
  // `= /cs/`, plus the real files the catch-all finds via `try_files $uri`.
  it.each(["/", "/index.html", "/cs", "/cs/", "/cs/index.html"])(
    "redirects a logged-in visitor on the main landing %s",
    (pathname) => {
      expect(loggedInRedirectTarget(true, pathname, "")).toBe("/app");
    },
  );

  // The ad landings exist to be READ, by a logged-in owner checking them, by
  // Meta's ad review and by an existing user who clicks an ad (#751).
  it.each([
    "/cs/lednice",
    "/cs/lednice.html",
    "/cs/spotrebovat",
    "/cs/spotrebovat.html",
  ])("never redirects on the ad landing %s", (pathname) => {
    expect(loggedInRedirectTarget(true, pathname, "?utm_source=facebook")).toBeNull();
  });
});

describe("forwardSearchOnAppLinks", () => {
  it("threads the current query string onto the primary and login links", () => {
    const primary = link();
    const end = link();
    const login = link();
    forwardSearchOnAppLinks({ primaries: [primary, end], login }, "?utm_source=google");
    for (const a of [primary, end, login]) {
      expect(a.getAttribute("href")).toBe("/app?utm_source=google");
    }
  });

  it("tolerates a missing element (defensive — getElementById can return null)", () => {
    expect(() =>
      forwardSearchOnAppLinks({ primaries: [], login: null }, ""),
    ).not.toThrow();
  });

  it("still sets /app (no query string) for a plain visit", () => {
    const login = link();
    forwardSearchOnAppLinks({ primaries: [], login }, "");
    expect(login.getAttribute("href")).toBe("/app");
  });
});

describe("registrationClosed", () => {
  // Only the server saying so closes the page. Anything else keeps the open
  // baseline, because /users/register enforces the flag itself (403) and the
  // register form words that answer (authApi.ts).
  it.each([
    ["an explicit false", { registration_enabled: false }, true],
    ["an explicit true", { registration_enabled: true }, false],
    ["a response without the flag", {}, false],
    ["a pending or failed fetch", null, false],
  ] as const)("%s -> %s", (_label, config, closed) => {
    expect(registrationClosed(config)).toBe(closed);
  });
});

describe("applyConfig", () => {
  const CLOSED: PublicConfig = {
    registration_enabled: false,
    annual_billing_available: true,
  };
  const OPEN: PublicConfig = {
    registration_enabled: true,
    annual_billing_available: true,
  };

  let primary: HTMLAnchorElement;

  beforeEach(() => {
    document.documentElement.setAttribute("lang", "en");
    // The static baseline: registration open, the CTA a real link to /app.
    primary = link();
    primary.textContent = "Try 10 days free";
    primary.href = "/app?utm_source=google";
  });

  it("config null (pending or failed fetch) leaves the open baseline untouched", () => {
    applyConfig(null, { primaries: [primary] });
    expect(primary.textContent).toBe("Try 10 days free");
    expect(primary.getAttribute("href")).toBe("/app?utm_source=google");
  });

  it("registration_enabled === true leaves the open baseline as-is", () => {
    applyConfig(OPEN, { primaries: [primary] });
    expect(primary.textContent).toBe("Try 10 days free");
    expect(primary.getAttribute("href")).toBe("/app?utm_source=google");
  });

  it("registration_enabled === false swaps the primary CTA to Request access -> #access", () => {
    applyConfig(CLOSED, { primaries: [primary] });
    expect(primary.textContent).toBe("Request access");
    expect(primary.getAttribute("href")).toBe("#access");
  });

  it("uses the Czech label on the Czech page", () => {
    document.documentElement.setAttribute("lang", "cs");
    applyConfig(CLOSED, { primaries: [primary] });
    expect(primary.textContent).toBe("Požádat o přístup");
  });

  it("swaps every primary CTA, so an ad landing's repeat at the end says the same", () => {
    const end = link();
    end.textContent = "Try 10 days free";
    end.href = "/app?utm_content=42";
    applyConfig(CLOSED, { primaries: [primary, end] });
    for (const cta of [primary, end]) {
      expect(cta.textContent).toBe("Request access");
      expect(cta.getAttribute("href")).toBe("#access");
    }
  });

  it("tolerates missing elements (defensive)", () => {
    expect(() => applyConfig(CLOSED, { primaries: [] })).not.toThrow();
  });
});

describe("applyRegistrationCopy", () => {
  // The static wording every page ships: registration open.
  const OPEN_ANSWER =
    "Yes. Sign up above and start a 10-day free trial — no charge until it ends.";
  const CLOSED_ANSWER =
    "Mealbot is currently a private alpha. Request access below, or log in if you already have an account.";

  interface Fixture {
    note: HTMLElement;
    faqAnswer: HTMLElement;
    accessHeading: HTMLElement;
    accessIntro: HTMLElement;
    faqSchema: HTMLScriptElement;
    els: RegistrationCopyElements;
  }

  function fixture(answerInMarkup = OPEN_ANSWER): Fixture {
    const note = document.createElement("p");
    note.textContent = "No payment card needed: after 10 days the trial ends by itself. If you want to go on, it is €4.99 a month.";

    const faqAnswer = document.createElement("div");
    // Wrapped across lines exactly as the markup wraps it, so the test also
    // covers the whitespace normalization the JSON-LD match depends on.
    faqAnswer.textContent = `\n            ${answerInMarkup.replace(
      "start a",
      "start a\n            ",
    )}\n          `;

    const accessHeading = document.createElement("h2");
    accessHeading.textContent = "Questions before you start?";

    const accessIntro = document.createElement("p");
    accessIntro.textContent = "Sign-ups are open, use the 'Try 10 days free' button above.";

    const faqSchema = document.createElement("script");
    faqSchema.type = "application/ld+json";
    faqSchema.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "Organization", name: "Mealbot" },
        {
          "@type": "FAQPage",
          mainEntity: [
            {
              "@type": "Question",
              name: "How much does it cost?",
              acceptedAnswer: { "@type": "Answer", text: "€4.99 per month." },
            },
            {
              "@type": "Question",
              name: "Is it available now?",
              acceptedAnswer: { "@type": "Answer", text: OPEN_ANSWER },
            },
          ],
        },
      ],
    });

    return {
      note,
      faqAnswer,
      accessHeading,
      accessIntro,
      faqSchema,
      els: { note, faqAnswer, accessHeading, accessIntro, faqSchema },
    };
  }

  function schemaAnswers(script: HTMLScriptElement): string[] {
    const parsed = JSON.parse(script.textContent ?? "") as {
      "@graph": Array<{ mainEntity?: Array<{ acceptedAnswer: { text: string } }> }>;
    };
    const faq = parsed["@graph"].find((node) => node.mainEntity !== undefined);
    return (faq?.mainEntity ?? []).map((q) => q.acceptedAnswer.text);
  }

  beforeEach(() => {
    document.documentElement.setAttribute("lang", "en");
  });

  it("rewrites all four access-model claims once the server says registration is closed", () => {
    const f = fixture();
    applyRegistrationCopy({ registration_enabled: false }, f.els);

    expect(f.note.textContent).toBe("Private alpha, see Access below.");
    expect(f.faqAnswer.textContent).toBe(CLOSED_ANSWER);
    expect(f.accessHeading.textContent).toBe("Private alpha");
    expect(f.accessIntro.textContent).toBe(
      "Mealbot isn't open to public sign-ups yet. Leave your email and we'll get back to you with an invite.",
    );

    for (const el of [f.note, f.faqAnswer, f.accessHeading, f.accessIntro]) {
      expect(el.textContent).not.toMatch(/sign up above|sign-ups are open|free trial/i);
    }
  });

  it("rewrites the matching FAQPage answer and leaves the others alone", () => {
    const f = fixture();
    applyRegistrationCopy({ registration_enabled: false }, f.els);

    const answers = schemaAnswers(f.faqSchema);
    expect(answers[0]).toBe("€4.99 per month.");
    expect(answers[1]).toBe(CLOSED_ANSWER);
    expect(answers[1]).toBe(f.faqAnswer.textContent);
  });

  it("leaves everything alone while registration is open", () => {
    const f = fixture();
    applyRegistrationCopy({ registration_enabled: true }, f.els);

    expect(f.note.textContent).toBe("No payment card needed: after 10 days the trial ends by itself. If you want to go on, it is €4.99 a month.");
    expect(f.accessHeading.textContent).toBe("Questions before you start?");
    expect(schemaAnswers(f.faqSchema)[1]).toBe(OPEN_ANSWER);
  });

  it("leaves everything alone when the config never resolved", () => {
    // A failed /api/config keeps the open page: the register endpoint enforces
    // the flag itself, and its 403 is worded on the register form.
    const f = fixture();
    applyRegistrationCopy(null, f.els);
    expect(f.accessHeading.textContent).toBe("Questions before you start?");
    expect(schemaAnswers(f.faqSchema)[1]).toBe(OPEN_ANSWER);
  });

  it("uses the Czech table on the Czech page", () => {
    document.documentElement.setAttribute("lang", "cs");
    const f = fixture();
    applyRegistrationCopy({ registration_enabled: false }, f.els);

    expect(f.accessHeading.textContent).toBe("Soukromá alfa verze");
    expect(f.note.textContent).toBe("Soukromá alfa verze, viz Přístup níže.");
    expect(f.accessIntro.textContent).toBe(
      "Mealbot zatím není otevřený veřejné registraci. Nechte nám e-mail a ozveme se vám s pozvánkou.",
    );
  });

  it("leaves the JSON-LD untouched when it has drifted from the visible answer", () => {
    // The block is matched on the visible answer's text. If the two copies
    // have diverged, replacing the wrong entry is worse than replacing none —
    // so a miss is a no-op, and landingCs.test.ts fails the build if they ever
    // do diverge in the shipped HTML.
    const f = fixture("Yes. Sign up whenever you like.");
    applyRegistrationCopy({ registration_enabled: false }, f.els);

    expect(schemaAnswers(f.faqSchema)[1]).toBe(OPEN_ANSWER);
    expect(f.faqAnswer.textContent).toBe(CLOSED_ANSWER);
  });

  it("survives a page that is missing every element", () => {
    expect(() =>
      applyRegistrationCopy(
        { registration_enabled: false },
        { note: null, faqAnswer: null, accessHeading: null, accessIntro: null, faqSchema: null },
      ),
    ).not.toThrow();
  });

  it("survives a JSON-LD block that is not valid JSON", () => {
    const f = fixture();
    f.faqSchema.textContent = "{ not json";
    expect(() => applyRegistrationCopy({ registration_enabled: false }, f.els)).not.toThrow();
    expect(f.faqSchema.textContent).toBe("{ not json");
  });
});
