// Walks a phone-sized browser from the Czech landing page to a confirmed plan:
// sign up, open the confirmation link, meet the paywall, start a trial, generate
// (mock AI), confirm, see the shopping list. Stripe's own page is the one part
// left out: the trial is written the way its webhook would. Every part has its own tests; this one catches the joints
// between them (nginx, cookies, the hop to /app, the built bundle).
//
// Run by the "frontend security headers" job in ci.yml. By hand, with the
// stack up and the .env of that job:
//   npm install --no-save playwright-core
//   BASE_URL=http://localhost:5173 BACKEND=<backend container> node e2e/signup.mjs
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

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
const START_TRIAL = `
import asyncio, sys
from sqlmodel import update
from app.db import async_session_factory
from app.models.db_models import User

async def main() -> None:
    async with async_session_factory() as session:
        done = await session.execute(update(User).where(User.email == sys.argv[1]).values(subscription_status="trialing"))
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

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ locale: "cs-CZ", viewport: { width: 390, height: 844 } });
const page = await context.newPage();
page.setDefaultTimeout(20_000);
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => {
  // The browser logs the paywall's 402, which the walk asks for.
  if (message.type() === "error" && !message.text().includes("402 (Payment Required)")) errors.push(message.text());
});

const button = (name) => page.getByRole("button", { name, exact: true });
const see = (text) => page.getByText(text).first().waitFor();
let step = "";
const at = (name) => console.log((step = name));

try {
  at("landing page opens the sign-up form");
  await page.goto(`${base}/cs?utm_source=walk`);
  await page.click("#cta-primary");
  await page.fill("#auth-register-email", email);
  await page.fill("#auth-new-password", typed);
  await page.check("#auth-accept-terms");
  await page.click("#auth-register-submit");

  at("the app opens signed in and asks for the email to be confirmed");
  await page.waitForURL("**/app**");
  await see("Potvrďte e-mail");

  at("the confirmation link works");
  await page.goto(`${base}/app${inBackend(MINT_LINK).split("\n").pop()}`);
  await see("E-mail je potvrzený");

  at("without a subscription the trial is offered, with no error behind it");
  await button("Nové").click();
  await button("Vytvořit jídelníček").click();
  await see("Prvních 10 dní zdarma");
  await see(/4,99/);
  await button("Teď ne").click();
  if (await page.getByText("Chyba:").count()) throw new Error("the form shows an error of its own");
  await button("Lednice").click();
  await button("Naskenovat do lednice").click();
  await page.getByText("Vyberte obrázek účtenky").click();
  await see("Prvních 10 dní zdarma");
  await button("Teď ne").click();
  await page.goBack();
  await button("Nové").click();

  at("a plan is generated in the trial");
  inBackend(START_TRIAL);
  // Stripe sends everybody back to /app; the app puts them where they were.
  await page.evaluate(() => sessionStorage.setItem("mealbot_left_screen", location.pathname));
  await page.goto(`${base}/app?billing=success`);
  await button("Vytvořit jídelníček").click();
  await see("Návrh ke schválení");

  at("the draft is still there after the app is opened again");
  await page.goto(`${base}/app`);
  await see("Návrh ke schválení");

  at("the plan is confirmed and fills the shopping list");
  await button("Potvrdit jídelníček").click();
  await see("1. den z 3");
  await button("Nákup").click();
  await see(/V košíku 0 z [1-9]/);

  at("the shopping goes into the fridge");
  await button("Nakoupeno vše").click();
  await button("Ano").click();
  // All but one, which the last step then looks for.
  await button("Odebrat položku 1").click();
  await button("Přidat do lednice").click();
  await see("Přidáno do lednice.");
  await see("V košíku 1 z 1");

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
