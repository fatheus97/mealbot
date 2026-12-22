// Vite entry for the static marketing landing (`/`) — see index.html and
// docs/landing-page-plan.md. Thin DOM wiring only; the logic lives in cta.ts /
// authApi.ts / authModal.ts so it's unit-testable without a real DOM.
//
// PROGRESSIVE ENHANCEMENT CONTRACT: every CTA is a real <a href="/app"> in the
// static HTML and works with JS disabled (landing on the SPA's own AuthBar).
// Everything below only *intercepts* those clicks to offer the nicer in-page
// flow — it never creates the only path to a feature.
// The brand font, self-hosted like the app's (the page's --font names it).
import "@fontsource-variable/archivo";
import {
  applyConfig,
  applyRegistrationCopy,
  createDemoHandler,
  forwardSearchOnAppLinks,
  loggedInRedirectTarget,
  paramForwardTarget,
  registrationClosed,
  LOGGED_IN_HINT_KEY,
  type PublicConfig,
} from "./cta";
import { authModalElements, createAuthModal } from "./authModal";
import { createAccessForm, type AccessFormElements } from "./accessRequest";
import { landingDemo } from "./authApi";
import { countStep } from "./countStep";
import { captureAttribution } from "../utils/attribution";

const search = window.location.search;

const forwardTarget = paramForwardTarget(search);
if (forwardTarget) {
  window.location.replace(forwardTarget);
} else {
  let hasUserIdHint = false;
  try {
    hasUserIdHint = !!window.localStorage.getItem(LOGGED_IN_HINT_KEY);
  } catch {
    // localStorage can throw (private mode / quota) — treat as "not logged in".
  }
  const loggedInTarget = loggedInRedirectTarget(
    hasUserIdHint,
    window.location.pathname,
    search,
  );
  if (loggedInTarget) {
    window.location.replace(loggedInTarget);
  } else {
    // First-touch attribution must be captured HERE, not just in the SPA.
    // AuthContext calls this on /app, but a visitor who registers straight
    // from the landing modal never loads /app beforehand — without this their
    // ?utm_* data would be lost before the signup that it's meant to explain.
    captureAttribution();
    // The demo's "Create account" (components/DemoBanner.tsx) comes back here
    // for the sign-up form: the same visit, so not counted as another landing.
    const fromDemo = new URLSearchParams(search).has("register");
    if (!fromDemo) void countStep("landing"); // after the capture: it sends the link's tags

    // The ad landings (cs/lednice.html, cs/spotrebovat.html) repeat the
    // primary CTA at the end of the page; the main landings have only the first.
    const primaries = ["cta-primary", "cta-primary-end"]
      .map((id) => document.getElementById(id) as HTMLAnchorElement | null)
      .filter((el): el is HTMLAnchorElement => el !== null);
    const login = document.getElementById("cta-login") as HTMLAnchorElement | null;
    const demo = document.getElementById("cta-demo") as HTMLAnchorElement | null;

    forwardSearchOnAppLinks({ primaries, login, demo }, search);

    const modalEls = authModalElements(document);
    const modal = modalEls
      ? createAuthModal(modalEls, {
          navigate: (url) => window.location.assign(url),
          getSearch: () => search,
        })
      : null;

    if (modal && login) {
      login.addEventListener("click", (e) => {
        e.preventDefault();
        modal.open("login");
      });
    }

    // The page ships open, so the primary CTA opens the register dialog from
    // the first click, before /api/config answers. Once it answers closed,
    // the CTA is the in-page #access anchor again and must NOT be hijacked
    // into a dialog whose submit would 403.
    let closed = false;
    if (modal) {
      for (const primary of primaries) {
        primary.addEventListener("click", (e) => {
          if (closed) return;
          e.preventDefault();
          modal.open("register");
        });
      }
    }

    if (modal && fromDemo) modal.open("register");

    if (demo) {
      demo.addEventListener(
        "click",
        createDemoHandler(demo, {
          startDemo: async () => {
            await landingDemo();
            void countStep("demo");
          },
          navigate: (url) => window.location.assign(url),
          search,
        }),
      );
    }

    const accessForm = document.getElementById("access-form");
    if (accessForm) {
      createAccessForm({
        form: accessForm as HTMLFormElement,
        email: document.getElementById("access-email") as HTMLInputElement,
        message: document.getElementById("access-message") as HTMLTextAreaElement,
        submit: document.getElementById("access-submit") as HTMLButtonElement,
        error: document.getElementById("access-error") as HTMLElement,
        status: document.getElementById("access-status") as HTMLElement,
      } satisfies AccessFormElements);
    }

    fetch("/api/config")
      .then((r) => (r.ok ? (r.json() as Promise<PublicConfig>) : null))
      .then((config) => {
        closed = registrationClosed(config);
        applyConfig(config, { primaries, demo });
        // The button alone is not the claim — four blocks of prose and the
        // FAQPage JSON-LD also state that sign-ups are open.
        applyRegistrationCopy(config, {
          note: document.getElementById("cta-note"),
          faqAnswer: document.getElementById("faq-availability"),
          accessHeading: document.getElementById("access-heading"),
          accessIntro: document.getElementById("access-intro"),
          faqSchema: document.getElementById("faq-schema") as HTMLScriptElement | null,
        });
      })
      // A failed fetch keeps the open page (see registrationClosed in cta.ts).
      .catch(() => applyConfig(null, { primaries, demo }));
  }
}
