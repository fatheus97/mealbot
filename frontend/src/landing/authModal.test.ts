/// <reference types="node" />
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  authModalElements,
  createAuthModal,
  postAuthTarget,
  validate,
  type AuthModalElements,
} from "./authModal";
import { pressAndRelease } from "../test/pointer";

vi.mock("./authApi", async () => {
  const actual = await vi.importActual<typeof import("./authApi")>("./authApi");
  return {
    ...actual,
    landingLogin: vi.fn(),
    landingRegister: vi.fn(),
  };
});
const { landingLogin, landingRegister, AccountCreatedNeedsLoginError } = await import(
  "./authApi"
);

const PAGES = ["index.html", "cs/index.html"] as const;

/** The dialog exactly as the page ships it, so the attributes a password
 *  manager reads are the real ones and not a copy kept in this file. */
function mountModal(page: (typeof PAGES)[number] = "index.html"): AuthModalElements {
  const html = readFileSync(resolve(process.cwd(), page), "utf-8");
  const dialog = new DOMParser().parseFromString(html, "text/html").getElementById("auth-modal");
  if (!dialog) throw new Error(`${page} has no #auth-modal`);
  document.body.innerHTML = `<a id="opener" href="/app">Log in</a>${dialog.outerHTML}`;
  const els = authModalElements(document);
  if (!els) throw new Error("authModalElements found no dialog");
  return els;
}

const submitForm = (form: HTMLFormElement) =>
  form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

describe("postAuthTarget", () => {
  it("preserves the query string so campaign params survive the hop to /app", () => {
    expect(postAuthTarget("?utm_source=x")).toBe("/app?utm_source=x");
    expect(postAuthTarget("")).toBe("/app");
  });
});

describe("validate", () => {
  it("requires an email and a password", () => {
    expect(validate("login", "", "pw")).toMatch(/email/i);
    expect(validate("login", "  ", "pw")).toMatch(/email/i);
    expect(validate("login", "a@b.com", "")).toMatch(/password/i);
  });

  it("enforces password complexity only when registering", () => {
    expect(validate("register", "a@b.com", "short")).toMatch(/at least 8/i);
    expect(validate("register", "a@b.com", "alllowercase1")).toMatch(/uppercase/i);
    expect(validate("register", "a@b.com", "NoDigitsAtAll")).toMatch(/digit/i);
    // Login must NOT apply it — an existing account may predate the rule, and
    // rejecting client-side would lock them out of credentials that still work.
    expect(validate("login", "a@b.com", "short")).toBeNull();
    expect(validate("login", "a@b.com", "alllowercase")).toBeNull();
  });

  it("accepts valid input", () => {
    expect(validate("register", "a@b.com", "TestPassword123", true)).toBeNull();
  });
});

describe("the way to a new password", () => {
  it.each(PAGES)("takes along the address typed on %s", (page) => {
    const els = mountModal(page);
    createAuthModal(els, { navigate: vi.fn(), getSearch: () => "" }).open("login");
    els.login.emailInput.value = " eva@example.com ";
    const link = els.login.form.querySelector<HTMLAnchorElement>(".auth-forgot a")!;
    link.addEventListener("click", (e) => e.preventDefault()); // jsdom cannot navigate
    link.click();
    expect(window.sessionStorage.getItem("mealbot_typed_email")).toBe("eva@example.com");
    expect(link.href).not.toContain("eva");
    window.sessionStorage.clear();
  });
});

describe("auth modal", () => {
  let els: AuthModalElements;
  let navigate: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    els = mountModal();
    navigate = vi.fn<(url: string) => void>();
    createAuthModal(els, { navigate, getSearch: () => "?utm_source=x" });
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is hidden until opened", () => {
    expect(els.root.hidden).toBe(true);
  });

  it("opens in login mode with sign-in copy and only the login form shown", () => {
    document.getElementById("opener")!.click();
    els.root.hidden = false; // opener wiring lives in main.ts; open directly below
    expect(els.title.textContent).toBe("Log in");
    expect(els.login.form.hidden).toBe(false);
    expect(els.register.form.hidden).toBe(true);
  });

  it("switches to the register form and back, carrying the e-mail but no password", () => {
    els.login.emailInput.value = "n@b.com";
    els.login.passwordInput.value = "OldPassword123";

    els.switchButton.click();
    expect(els.title.textContent).toBe("Create your account");
    expect(els.register.submit.textContent).toBe("Create account");
    expect(els.register.form.hidden).toBe(false);
    expect(els.login.form.hidden).toBe(true);
    expect(els.register.emailInput.value).toBe("n@b.com");
    // Empty, so a password manager can still suggest a new one here; and the
    // hidden form keeps no copy of the old one.
    expect(els.register.passwordInput.value).toBe("");
    expect(els.login.passwordInput.value).toBe("");

    els.register.passwordInput.value = "TestPassword123";
    els.switchButton.click();
    expect(els.title.textContent).toBe("Log in");
    expect(els.login.form.hidden).toBe(false);
    expect(els.register.form.hidden).toBe(true);
    expect(els.login.emailInput.value).toBe("n@b.com");
    expect(els.login.passwordInput.value).toBe("");
    expect(els.register.passwordInput.value).toBe("");
  });

  it("ignores the switch while a request is in flight, so no button is left disabled", async () => {
    let reject!: (e: Error) => void;
    vi.mocked(landingLogin).mockReturnValue(new Promise((_, r) => { reject = r; }));
    els.login.emailInput.value = "a@b.com";
    els.login.passwordInput.value = "pw";
    submitForm(els.login.form);
    await vi.waitFor(() => expect(els.login.submit.disabled).toBe(true));

    els.switchButton.click();
    expect(els.title.textContent).toBe("Log in");
    expect(els.login.form.hidden).toBe(false);

    reject(new Error("Login failed. Check your credentials."));
    await vi.waitFor(() => expect(els.error.hidden).toBe(false));
    expect(els.login.submit.disabled).toBe(false);
    expect(els.login.submit.textContent).toBe("Log in");
    expect(els.register.submit.disabled).toBe(false);
  });

  it("never changes a form's autocomplete or names when switching", () => {
    // A password manager classified each form at page load. Flipping these at
    // runtime is the bug this split fixes: Chrome kept the sign-up a "login".
    const snapshot = () =>
      [...document.querySelectorAll("#auth-modal input")].map(
        (i) => `${i.id}|${i.getAttribute("name")}|${i.getAttribute("autocomplete")}`,
      );
    const before = snapshot();
    els.switchButton.click();
    expect(snapshot()).toEqual(before);
    els.switchButton.click();
    expect(snapshot()).toEqual(before);
  });

  it("blocks submit and shows a message when the password is too short to register", async () => {
    els.switchButton.click(); // -> register
    els.register.emailInput.value = "a@b.com";
    els.register.passwordInput.value = "short";
    submitForm(els.register.form);
    await Promise.resolve();

    expect(landingRegister).not.toHaveBeenCalled();
    expect(els.error.hidden).toBe(false);
    expect(els.error.textContent).toMatch(/at least 8/i);
  });

  it("logs in and navigates to /app preserving the query string", async () => {
    vi.mocked(landingLogin).mockResolvedValue({ id: 1, email: "a@b.com" });
    els.login.emailInput.value = "a@b.com";
    els.login.passwordInput.value = "pw";
    submitForm(els.login.form);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/app?utm_source=x"));
    expect(landingLogin).toHaveBeenCalledWith("a@b.com", "pw");
  });

  it("registers via landingRegister when in register mode", async () => {
    vi.mocked(landingRegister).mockResolvedValue({ id: 2, email: "n@b.com" });
    els.switchButton.click();
    els.register.emailInput.value = "n@b.com";
    els.register.passwordInput.value = "TestPassword123";
    els.acceptTermsInput.checked = true;
    submitForm(els.register.form);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/app?utm_source=x"));
    // Consent is forwarded as the user actually left it, not hardcoded.
    expect(landingRegister).toHaveBeenCalledWith("n@b.com", "TestPassword123", true);
  });

  it("surfaces the API error, re-enables the form, and does NOT navigate", async () => {
    vi.mocked(landingLogin).mockRejectedValue(new Error("Login failed. Check your credentials."));
    els.login.emailInput.value = "a@b.com";
    els.login.passwordInput.value = "bad";
    submitForm(els.login.form);

    await vi.waitFor(() => expect(els.error.hidden).toBe(false));
    expect(els.error.textContent).toMatch(/check your credentials/i);
    expect(navigate).not.toHaveBeenCalled();
    expect(els.login.submit.disabled).toBe(false);
    expect(els.login.submit.textContent).toBe("Log in");
  });

  it("closes on Escape and on backdrop click, clearing the password", () => {
    els.root.hidden = false;
    els.login.passwordInput.value = "secret";
    els.register.passwordInput.value = "secret";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(els.root.hidden).toBe(true);
    expect(els.login.passwordInput.value).toBe("");
    expect(els.register.passwordInput.value).toBe("");

    els.root.hidden = false;
    pressAndRelease(els.root, els.root);
    expect(els.root.hidden).toBe(true);
  });

  // A drag between the panel and the backdrop clicks their common ancestor, the
  // backdrop: selecting the password by dragging out of the field closed the
  // dialog and lost what was typed (owner's new-user test, 2026-12-16).
  it.each([
    ["starts and ends on the backdrop closes it", "backdrop", "backdrop", true],
    ["starts in the password field and ends on the backdrop leaves it open", "password", "backdrop", false],
    ["starts on the backdrop and ends in the password field leaves it open", "backdrop", "password", false],
  ] as const)("a press that %s", (_, from, to, closes) => {
    els.root.hidden = false;
    els.login.passwordInput.value = "secret";
    const at = { backdrop: els.root, password: els.login.passwordInput };
    pressAndRelease(at[from], at[to]);
    expect(els.root.hidden).toBe(closes);
    expect(els.login.passwordInput.value).toBe(closes ? "" : "secret");
  });

  it("does not close when the click originates inside the panel", () => {
    els.root.hidden = false;
    els.login.emailInput.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(els.root.hidden).toBe(false);
  });

  it("switches to LOGIN mode when the account was created but sign-in failed", async () => {
    // Otherwise "please sign in to continue" is unactionable: resubmitting
    // re-runs register against the email that now exists and returns a
    // generic "registration failed" for something that actually worked.
    vi.mocked(landingRegister).mockRejectedValue(
      new AccountCreatedNeedsLoginError("Account created — please sign in to continue."),
    );
    els.switchButton.click(); // -> register
    els.register.emailInput.value = "n@b.com";
    els.register.passwordInput.value = "TestPassword123";
    els.acceptTermsInput.checked = true;
    submitForm(els.register.form);

    await vi.waitFor(() => expect(els.error.hidden).toBe(false));
    expect(els.title.textContent).toBe("Log in");
    expect(els.login.submit.textContent).toBe("Log in");
    expect(els.login.form.hidden).toBe(false);
    // The credentials that just made the account are ready to sign in with.
    expect(els.login.emailInput.value).toBe("n@b.com");
    expect(els.login.passwordInput.value).toBe("TestPassword123");
    // The message must SURVIVE the mode switch (applyMode clears the error).
    expect(els.error.textContent).toMatch(/account created/i);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("stays in register mode for an ordinary registration failure", async () => {
    vi.mocked(landingRegister).mockRejectedValue(new Error("Registration failed."));
    els.switchButton.click();
    els.register.emailInput.value = "n@b.com";
    els.register.passwordInput.value = "TestPassword123";
    els.acceptTermsInput.checked = true;
    submitForm(els.register.form);

    await vi.waitFor(() => expect(els.error.hidden).toBe(false));
    expect(els.title.textContent).toBe("Create your account");
  });

  it("locks body scroll while open and restores the previous value on close", () => {
    document.body.style.overflow = "auto";
    els.switchButton.click(); // no-op on scroll; just exercise state
    // open() is invoked via the public handle in main.ts; drive it directly.
    els.root.hidden = true;
    document.body.style.overflow = "auto";

    const handle = createAuthModal(els, { navigate, getSearch: () => "" });
    handle.open("login");
    expect(document.body.style.overflow).toBe("hidden");

    handle.close();
    expect(document.body.style.overflow).toBe("auto");
  });
});

describe("terms consent (landing)", () => {
  it("blocks a register submit when the box is unticked", () => {
    // The server 422s without it, but bouncing off the API to learn that is a
    // worse experience than the form saying so.
    expect(validate("register", "a@b.com", "TestPassword123", false)).toMatch(
      /terms of service/i,
    );
  });

  it("never asks a returning user to accept anything to log in", () => {
    expect(validate("login", "a@b.com", "pw", false)).toBeNull();
  });

  it("reports a weak password before the checkbox", () => {
    // Otherwise a user with both problems fixes the box, resubmits, and only
    // then learns about the password.
    expect(validate("register", "a@b.com", "short", false)).toMatch(/at least 8/i);
  });
});

// What a password manager reads. Asserted on both shipped pages: the Czech one
// is a separate file and drifts on its own.
describe.each(PAGES)("password-manager attributes (%s)", (page) => {
  let els: AuthModalElements;
  beforeEach(() => {
    els = mountModal(page);
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const attrs = (input: HTMLInputElement) => ({
    type: input.type,
    name: input.getAttribute("name"),
    autocomplete: input.getAttribute("autocomplete"),
  });

  it("login is its own form: username + current-password", () => {
    expect(els.login.form.contains(els.login.passwordInput)).toBe(true);
    expect(attrs(els.login.emailInput)).toEqual({ type: "email", name: "email", autocomplete: "username" });
    expect(attrs(els.login.passwordInput)).toEqual({
      type: "password",
      name: "current-password",
      autocomplete: "current-password",
    });
  });

  it("register is a separate form: username + new-password, with the consent box", () => {
    expect(els.register.form).not.toBe(els.login.form);
    expect(els.register.form.contains(els.register.passwordInput)).toBe(true);
    expect(els.register.form.contains(els.acceptTermsInput)).toBe(true);
    expect(attrs(els.register.emailInput)).toEqual({ type: "email", name: "email", autocomplete: "username" });
    expect(attrs(els.register.passwordInput)).toEqual({
      type: "password",
      name: "new-password",
      autocomplete: "new-password",
    });
  });

  it("each form holds exactly one password field, and none says autocomplete=off", () => {
    // Two password fields in one form read as change-password; "off" hides it all.
    expect(els.login.form.querySelectorAll('input[type="password"]')).toHaveLength(1);
    expect(els.register.form.querySelectorAll('input[type="password"]')).toHaveLength(1);
    expect(document.querySelectorAll('#auth-modal [autocomplete="off"]')).toHaveLength(0);
  });

  it("ships with the register form hidden, so a no-JS or first paint shows login", () => {
    expect(els.login.form.hidden).toBe(false);
    expect(els.register.form.hidden).toBe(true);
  });
});
