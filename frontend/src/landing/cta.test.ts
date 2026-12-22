import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  applyConfig,
  applyRegistrationCopy,
  createDemoHandler,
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

  it("lets a demo visitor through to the sign-up form", () => {
    expect(loggedInRedirectTarget(true, "/cs", "?utm_source=meta&register=1")).toBeNull();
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
  it("threads the current query string onto the primary, login and demo links", () => {
    const primary = link();
    const end = link();
    const login = link();
    const demo = link();
    forwardSearchOnAppLinks({ primaries: [primary, end], login, demo }, "?utm_source=google");
    for (const a of [primary, end, login, demo]) {
      expect(a.getAttribute("href")).toBe("/app?utm_source=google");
    }
  });

  it("tolerates a missing element (defensive — getElementById can return null)", () => {
    expect(() =>
      forwardSearchOnAppLinks({ primaries: [], login: null, demo: null }, ""),
    ).not.toThrow();
  });

  it("still sets /app (no query string) for a plain visit", () => {
    const login = link();
    forwardSearchOnAppLinks({ primaries: [], login, demo: null }, "");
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
    demo_mode: false,
    annual_billing_available: true,
  };
  const OPEN: PublicConfig = {
    registration_enabled: true,
    demo_mode: false,
    annual_billing_available: true,
  };
  const DEMO_ON: PublicConfig = {
    registration_enabled: true,
    demo_mode: true,
    annual_billing_available: true,
  };

  let primary: HTMLAnchorElement;
  let demo: HTMLAnchorElement;

  beforeEach(() => {
    document.documentElement.setAttribute("lang", "en");
    // The static baseline: registration open, the CTA a real link to /app.
    primary = link();
    primary.textContent = "Try 10 days free";
    primary.href = "/app?utm_source=google";
    demo = link();
    demo.classList.add("cta-reserved");
  });

  it("config null (pending or failed fetch) leaves the open baseline untouched", () => {
    applyConfig(null, { primaries: [primary], demo });
    expect(primary.textContent).toBe("Try 10 days free");
    expect(primary.getAttribute("href")).toBe("/app?utm_source=google");
    expect(demo.classList.contains("cta-reserved")).toBe(true);
  });

  it("registration_enabled === true leaves the open baseline as-is", () => {
    applyConfig(OPEN, { primaries: [primary], demo });
    expect(primary.textContent).toBe("Try 10 days free");
    expect(primary.getAttribute("href")).toBe("/app?utm_source=google");
  });

  it("registration_enabled === false swaps the primary CTA to Request access -> #access", () => {
    applyConfig(CLOSED, { primaries: [primary], demo });
    expect(primary.textContent).toBe("Request access");
    expect(primary.getAttribute("href")).toBe("#access");
  });

  it("uses the Czech label on the Czech page", () => {
    document.documentElement.setAttribute("lang", "cs");
    applyConfig(CLOSED, { primaries: [primary], demo });
    expect(primary.textContent).toBe("Požádat o přístup");
  });

  it("demo_mode === true reveals the Try the demo button (drops the reserved class, never removed from the flow)", () => {
    applyConfig(DEMO_ON, { primaries: [primary], demo });
    expect(demo.classList.contains("cta-reserved")).toBe(false);
  });

  it("demo_mode === false keeps the Try the demo button reserved (present, invisible)", () => {
    applyConfig(CLOSED, { primaries: [primary], demo });
    expect(demo.classList.contains("cta-reserved")).toBe(true);
  });

  it("swaps every primary CTA, so an ad landing's repeat at the end says the same", () => {
    const end = link();
    end.textContent = "Try 10 days free";
    end.href = "/app?utm_content=42";
    applyConfig(CLOSED, { primaries: [primary, end], demo });
    for (const cta of [primary, end]) {
      expect(cta.textContent).toBe("Request access");
      expect(cta.getAttribute("href")).toBe("#access");
    }
  });

  it("tolerates missing elements (defensive)", () => {
    expect(() => applyConfig(CLOSED, { primaries: [], demo: null })).not.toThrow();
  });
});

describe("createDemoHandler", () => {
  function setup(startDemo: () => Promise<unknown>) {
    const button = document.createElement("a");
    button.textContent = "Try the demo";
    const navigate = vi.fn<(url: string) => void>();
    const handler = createDemoHandler(button, {
      startDemo,
      navigate,
      search: "?utm_source=x",
    });
    return { button, navigate, handler };
  }

  function click(handler: (e: Event) => void) {
    const event = new MouseEvent("click", { cancelable: true });
    handler(event);
    return event;
  }

  it("starts a demo and navigates to /app, preserving the query string", async () => {
    const startDemo = vi.fn().mockResolvedValue({ id: 1 });
    const { navigate, handler } = setup(startDemo);

    const event = click(handler);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/app?utm_source=x"));
    expect(startDemo).toHaveBeenCalledTimes(1);
  });

  it("IGNORES a second click while the first is in flight", async () => {
    // /auth/demo has no idempotency — every call mints a new ephemeral
    // account, so an unguarded double-click creates two accounts racing to
    // own one cookie.
    let resolve!: (v: unknown) => void;
    const startDemo = vi.fn().mockReturnValue(new Promise((r) => (resolve = r)));
    const { handler, navigate } = setup(startDemo);

    click(handler);
    click(handler);
    click(handler);
    expect(startDemo).toHaveBeenCalledTimes(1);

    resolve({ id: 1 });
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  });

  it("shows a pending label while the request is in flight", () => {
    const { button, handler } = setup(() => new Promise(() => {}));
    click(handler);
    expect(button.textContent).toBe("Starting…");
  });

  it("hands off to /app when the demo call fails, telling it so and restoring the label", async () => {
    const { button, navigate, handler } = setup(() => Promise.reject(new Error("nope")));
    click(handler);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/app?utm_source=x&demo=failed"));
    expect(button.textContent).toBe("Try the demo");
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
    note.textContent = "Then €4.99 a month. Cancel any time.";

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

    expect(f.note.textContent).toBe("Private alpha — see Access below.");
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

    expect(f.note.textContent).toBe("Then €4.99 a month. Cancel any time.");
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
    expect(f.note.textContent).toBe("Soukromá alfa verze — viz Přístup níže.");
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
