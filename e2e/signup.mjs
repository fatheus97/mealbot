// Walks a phone-sized browser from the Czech landing page to a confirmed plan:
// sign up, open the confirmation link, generate (mock AI), confirm, see the
// shopping list. Every part has its own tests; this one catches the joints
// between them (nginx, cookies, the hop to /app, the built bundle).
//
// Run by the "frontend security headers" job in ci.yml. By hand, with the
// stack up and REGISTRATION_ENABLED=true, LLM_MOCK=true, COOKIE_SECURE=false:
//   npm install --no-save playwright-core
//   BASE_URL=http://localhost:5173 BACKEND=<backend container> node e2e/signup.mjs
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

const base = process.env.BASE_URL ?? "http://localhost:5173";
const backend = process.env.BACKEND ?? "mealbot-backend-1";
const email = `walk${Date.now()}@example.com`;
// Made up on the spot: the secret scan rejects a literal here.
const password = `Aa1-${crypto.randomUUID()}`;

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
page.on("console", (message) => message.type() === "error" && errors.push(message.text()));

const button = (name) => page.getByRole("button", { name, exact: true });
const see = (text) => page.getByText(text).first().waitFor();
let step = "";
const at = (name) => console.log((step = name));

try {
  at("landing page opens the sign-up form");
  await page.goto(`${base}/cs?utm_source=walk`);
  await page.click("#cta-primary");
  await page.fill("#auth-register-email", email);
  await page.fill("#auth-new-password", password);
  await page.check("#auth-accept-terms");
  await page.click("#auth-register-submit");

  at("the app opens signed in and asks for the email to be confirmed");
  await page.waitForURL("**/app**");
  await see("Potvrďte e-mail");

  at("the confirmation link works");
  const link = execFileSync("docker", ["exec", "-i", backend, "python", "-", email], { input: MINT_LINK });
  await page.goto(`${base}/app${link.toString().trim().split("\n").pop()}`);
  await see("E-mail potvrzen");

  at("a plan is generated");
  await button("Nové").click();
  await button("Vytvořit jídelníček").click();
  await see("Návrh ke schválení");

  at("the plan is confirmed and fills the shopping list");
  await button("Potvrdit jídelníček").click();
  await see("1. den z 3");
  await button("Nákup").click();
  await see(/V košíku 0 z [1-9]/);

  at("no error in the browser console");
  if (errors.length) throw new Error(errors.join("\n"));
} catch (error) {
  console.error(`FAILED: ${step}\n${error}\nconsole errors: ${JSON.stringify(errors)}`);
  console.error(`page ${page.url()}:\n${await page.locator("body").innerText().catch(() => "")}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
