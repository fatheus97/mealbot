import { getStoredAttribution } from "../utils/attribution";
import { landingLocale } from "./copy";

// The anonymous step counter (backend app/services/page_steps.py): how many
// times a day the page is opened, its sign-up dialog is opened and the demo is
// started, per ad link (or per page, for one that names itself). The server
// keeps daily totals only. A sent registration is counted by the server itself.

type BrowserStep = "landing" | "register_open" | "demo";

// In memory, so gone with the page: opening the dialog twice is one opening of
// it per page load. Nothing is stored on the device to recognise a reload
// (the privacy policy promises that), so a reload counts again.
const counted = new Set<BrowserStep>();

/** Report one step. Fire and forget: it never throws or rejects, so a blocked
 *  or failed call cannot touch the page. `keepalive` lets it outlive the
 *  navigation to /app. */
export async function countStep(step: BrowserStep): Promise<void> {
  if (counted.has(step)) return;
  counted.add(step);
  // Named one by one: the referrer, which attribution also holds, is not sent.
  const { utm_source, utm_campaign, utm_content } = getStoredAttribution();
  // People find the search pages (docs/search-pages.md) without a tagged link,
  // so such a page names itself; a tag in the link still wins.
  const page = document.querySelector("main")?.dataset.countAs;
  try {
    await fetch("/api/page-steps", {
      method: "POST",
      keepalive: true,
      credentials: "omit",
      headers: { "Content-Type": "application/json", "Accept-Language": landingLocale() },
      body: JSON.stringify({ step, utm_source, utm_campaign, utm_content: utm_content ?? page }),
    });
  } catch {
    // A lost count is only a lost count.
  }
}
