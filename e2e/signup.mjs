// Walks a phone-sized browser from the Czech landing page to a confirmed plan:
// sign up, open the confirmation link, meet the paywall, start a trial, generate
// (mock AI), confirm, see the shopping list. Stripe's own page is the one part
// left out: the trial is written the way its webhook would. Every part has its own tests; this one catches the joints
// between them (nginx, cookies, the hop to /app, the built bundle). On its way
// it checks that every screen can be read, in the light and the dark scheme.
//
// Run by the "frontend security headers" job in ci.yml. By hand, with the
// stack up and the .env of that job:
//   npm install --no-save playwright-core axe-core
//   BASE_URL=http://localhost:5173 BACKEND=<backend container> node e2e/signup.mjs
// With ENGINE=webkit (after `npx playwright-core install webkit`) it walks in
// Safari's engine: every browser on an iPhone uses it, and so does our app there.
import { execFileSync } from "node:child_process";
import axe from "axe-core";
import { chromium, devices, webkit } from "playwright-core";

const base = process.env.BASE_URL ?? "http://localhost:5173";
const backend = process.env.BACKEND ?? "mealbot-backend-1";
const frontend = backend.replace("backend", "frontend");
const docker = (...args) => execFileSync("docker", args, { stdio: "ignore" });
const email = `walk${Date.now()}@example.com`;
// Made up on the spot, and not named after what it is: the secret scanners
// report a literal, and GitGuardian even this line under its usual name.
const typed = `Aa1-${crypto.randomUUID()}`;

const inBackend = (script) =>
  execFileSync("docker", ["exec", "-i", backend, "python", "-", email], { input: script }).toString().trim();

// What Stripe's webhook leaves behind once Checkout is done.
// What the webhook of a trial without a card writes (there is no Stripe here).
const START_TRIAL = `
import asyncio, sys
from datetime import UTC, datetime, timedelta
from sqlmodel import update
from app.db import async_session_factory
from app.models.db_models import User

async def main() -> None:
    async with async_session_factory() as session:
        done = await session.execute(update(User).where(User.email == sys.argv[1]).values(
            subscription_status="trialing", cancel_at_period_end=True,
            current_period_end=datetime.now(UTC) + timedelta(days=10)))
        assert done.rowcount == 1
        await session.commit()

asyncio.run(main())
`;

// The link only ever goes out by email, so ask the service that writes it.
const MINT_LINK = `
import asyncio, sys
from datetime import UTC, datetime
from sqlmodel import select
from app.db import async_session_factory
from app.models.db_models import User
from app.services.email_verification import create_verification_token, verification_link, void_outstanding_tokens

async def main() -> None:
    async with async_session_factory() as session:
        user = (await session.execute(select(User).where(User.email == sys.argv[1]))).scalar_one()
        user_id = user.id
        # The ad a person came from is lost for good if it does not survive the sign-up.
        assert user.signup_utm_source == "walk", user.signup_utm_source
        now = datetime.now(UTC)
        await void_outstanding_tokens(session, user_id, now)
        token = await create_verification_token(session, user_id, now)
        await session.commit()
        print(verification_link(token).partition("/app")[2])

asyncio.run(main())
`;

const iphone = process.env.ENGINE === "webkit";
// BROWSER_AT: Safari's engine in a container, started with `playwright-core run-server` (ci.yml).
const engine = iphone ? webkit : chromium;
const browser = await (process.env.BROWSER_AT ? engine.connect(process.env.BROWSER_AT) : engine.launch(iphone ? {} : { channel: "chrome" }));
const errors = [];
const context = await browser.newContext({
  ...(iphone ? devices["iPhone 15"] : { viewport: { width: 390, height: 844 } }),
  locale: "cs-CZ",
});
const page = await context.newPage();
page.setDefaultTimeout(20_000);
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => {
  // The browser logs the paywall's 402, which the walk asks for.
  if (message.type() === "error" && !message.text().includes("402 (Payment Required)")) errors.push(message.text());
});

const button = (name) => page.getByRole("button", { name, exact: true });
const see = (text) => page.getByText(text).first().waitFor();
let step = "";
const at = (name) => console.log((step = name));

// White text on white went out more than once: whoever changes a screen looks
// at it in one scheme. axe measures the contrast, and finds buttons and fields
// without a name on the way.
const unreadable = new Map();
async function scan(screen) {
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.waitForTimeout(200);
    // Not a script tag: the page's Content-Security-Policy refuses it.
    await page.evaluate(axe.source);
    const found = await page.evaluate(async () => {
      const { violations } = await window.axe.run(document, {
        resultTypes: ["violations"],
        // The calendar's days speak their date, which is not on the screen.
        rules: { "label-content-name-mismatch": { enabled: false } },
      });
      return violations.flatMap(({ id, nodes }) =>
        nodes.map((node) => `${id}: ${node.html.slice(0, 200)}\n    ${node.failureSummary.replace(/\s+/g, " ").slice(0, 300)}`),
      );
    });
    for (const what of found) unreadable.set(what, [...(unreadable.get(what) ?? []), `${screen}, ${colorScheme}`]);
  }
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

try {
  at("landing page opens the sign-up form");
  await page.goto(`${base}/cs?utm_source=walk`);
  await scan("landing page");
  await page.click("#cta-primary");
  await scan("sign-up form");
  await page.fill("#auth-register-email", email);
  await page.fill("#auth-new-password", typed);
  await page.check("#auth-accept-terms");
  await page.click("#auth-register-submit");

  at("the app opens signed in and asks for the email to be confirmed");
  await page.waitForURL("**/app**");
  await see("Potvrďte e-mail");
  await scan("email not confirmed");

  at("the confirmation link works");
  await page.goto(`${base}/app${inBackend(MINT_LINK).split("\n").pop()}`);
  await see("E-mail je potvrzený");

  at("five questions about taste, then the three ways in");
  await scan("questions about taste");
  await button("lehčí jídla").click();
  await button("Dál").click();
  await see("Co rádi snídáte?");
  await button("ovesná kaše").click();
  await button("Dál").click();
  await see("Co rádi obědváte?");
  await button("Dál").click();
  await see("Co rádi večeříte?");
  await page.getByLabel("Něco jiného").fill("bramboráky");
  await button("Dál").click();
  await see("Které dny chcete mít jídlo rychle hotové?");
  await scan("days for quick meals");
  await button("Hotovo").click();
  await see("Čím začneme?");
  await scan("welcome");

  at("without a subscription the trial is offered, with no error behind it");
  await button("Nové").click();
  await scan("plan form");
  await button("Vytvořit jídelníček").click();
  await see("10 dní zdarma, bez karty");
  await see(/4,99/);
  await scan("trial offer");
  await button("Teď ne").click();
  if (await page.getByText("Chyba:").count()) throw new Error("the form shows an error of its own");
  await button("Lednice").click();
  await scan("empty fridge");
  await button("Naskenovat do lednice").click();
  await scan("receipt scan");
  await page.getByText("Vyberte obrázek účtenky").click();
  await see("10 dní zdarma, bez karty");
  await button("Teď ne").click();
  await page.goBack();
  await button("Nové").click();

  at("a plan is generated in the trial");
  inBackend(START_TRIAL);
  // Stripe sends everybody back to /app; the app puts them where they were.
  await page.evaluate(() => sessionStorage.setItem("mealbot_left_screen", location.pathname));
  await page.goto(`${base}/app?billing=success`);
  await see("potom samo skončí a nic vám nestrhneme");
  await button("Vytvořit jídelníček").click();
  await see("Návrh ke schválení");
  await scan("draft");

  at("the draft is still there after the app is opened again");
  await page.goto(`${base}/app`);
  await see("Návrh ke schválení");

  at("the plan is confirmed and fills the shopping list");
  await button("Potvrdit jídelníček").click();
  await see("1. den z 3");
  await scan("today");
  await button("Nákup").click();
  await see(/V košíku 0 z [1-9]/);
  await scan("shopping list");

  at("the shopping goes into the fridge");
  await button("Nakoupeno vše").click();
  await button("Ano").click();
  await button("Přidat do lednice").waitFor();
  await scan("shopping into the fridge");
  // All but one, which the last step then looks for.
  await button("Odebrat položku 1").click();
  await button("Přidat do lednice").click();
  await see("Přidáno do lednice.");
  await see("V košíku 1 z 1");

  at("every screen can be read, in light and in dark");
  for (const path of ["fridge", "plans", "plans/calendar", "plans/cookbook", "settings",
    ...["preferences", "pantry", "health", "account", "subscription", "data", "feedback", "language"].map((s) => `settings/${s}`)]) {
    await page.goto(`${base}/app/${path}`, { waitUntil: "networkidle" });
    await scan(path);
  }
  await page.goto(`${base}/app`);
  await page.getByRole("button", { name: /snídaně/i }).first().click();
  await button("Začít vařit").waitFor();
  await scan("recipe");
  await button("Něco mi chybí").click();
  await page.getByRole("dialog").getByRole("checkbox").first().check();
  await scan("something is missing");
  await button("Jak si poradit?").click();
  await see("Klidně vynechte");
  await scan("what to use instead");
  await button("Nechat, jak je").click();
  // The walk's plan has few meals, so the five go into a copy of the tabs.
  const cut = await page.getByRole("group", { name: "Jídla dne" }).evaluate((tabs) => {
    const copy = tabs.cloneNode(true);
    copy.replaceChildren(...["Sladká snídaně", "Svačina", "Lehký oběd", "Dezert", "Studená večeře"].map((name) => {
      const tab = tabs.lastElementChild.cloneNode(true);
      tab.textContent = name;
      return tab;
    }));
    tabs.after(copy);
    const names = [...copy.children].filter((tab) => tab.scrollWidth > tab.clientWidth).map((tab) => tab.textContent);
    copy.remove();
    return names;
  });
  if (cut.length) throw new Error(`with five meals a day these tabs are cut: ${cut.join(", ")}`);
  await button("Začít vařit").click();
  await page.getByRole("dialog").waitFor();
  await scan("cooking");
  if (unreadable.size) throw new Error([...unreadable].map(([what, where]) => `${what}\n    on: ${where.join("; ")}`).join("\n"));

  at("cook mode fits on a phone turned sideways, the Next button included");
  const upright = page.viewportSize();
  await page.setViewportSize({ width: 667, height: 375 });
  await page.waitForFunction(() => {
    const next = [...document.querySelectorAll("[role=dialog] button")].pop().getBoundingClientRect();
    return next.height > 0 && next.bottom <= innerHeight;
  }, null, { timeout: 5000 });
  await page.setViewportSize(upright);

  at("no error in the browser console");
  if (errors.length) throw new Error(errors.join("\n"));

  at("the app opens without its server, with the shopping list as last read");
  docker("stop", "-t", "1", frontend);
  await page.goto(`${base}/app/shopping`);
  await see("V košíku 1 z 1");
} catch (error) {
  console.error(`FAILED: ${step}\n${error}\nconsole errors: ${JSON.stringify(errors)}`);
  console.error(`page ${page.url()}:\n${await page.locator("body").innerText().catch(() => "")}`);
  process.exitCode = 1;
} finally {
  docker("start", frontend);
  await browser.close();
}
