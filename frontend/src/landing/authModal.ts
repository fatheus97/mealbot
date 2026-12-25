// The landing page's login / register dialog.
//
// Vanilla DOM on purpose: this is the SEO-critical page, and mounting React
// just to render two inputs would take the landing bundle from ~1 kB to the
// SPA's ~450 kB and regress LCP on the one page where it matters most. The
// markup itself lives in index.html (static, styled alongside the rest of the
// page) — this module only wires behaviour to it.
//
// The dialog is position:fixed and therefore out of flow, so showing it can't
// shift the page behind it (the CLS rule in .claude/rules/frontend.md).

import {
  AccountCreatedNeedsLoginError,
  landingLogin,
  landingRegister,
  passwordComplaint,
} from "./authApi";
import { landingCopy } from "./copy";
import { countStep } from "./countStep";
import { keepTypedEmail } from "../auth/sessionHints";

export type AuthMode = "login" | "register";

/**
 * One mode's own <form>. Login and register never share one: a password
 * manager classifies a form when the page loads, so a single form whose
 * autocomplete flips at runtime still reads as a login, and Chrome offers
 * saved passwords on sign-up instead of suggesting a new one (Chromium's
 * "don't combine registration and login" guidance). index.html carries both,
 * each with fixed names and autocomplete; only one is visible at a time.
 */
export interface AuthFormElements {
  form: HTMLFormElement;
  emailInput: HTMLInputElement;
  passwordInput: HTMLInputElement;
  submit: HTMLButtonElement;
}

export interface AuthModalElements {
  root: HTMLElement;
  title: HTMLElement;
  error: HTMLElement;
  closeButton: HTMLElement;
  switchButton: HTMLElement;
  switchPrompt: HTMLElement;
  login: AuthFormElements;
  register: AuthFormElements;
  /** The consent box, inside the register form. */
  acceptTermsInput: HTMLInputElement;
}

/** The dialog's elements, by their ids in index.html and cs/index.html. Null
 *  on a page without the dialog. */
export function authModalElements(doc: Document): AuthModalElements | null {
  const root = doc.getElementById("auth-modal");
  if (!root) return null;
  const $ = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
  return {
    root,
    title: $("auth-modal-title"),
    error: $("auth-error"),
    closeButton: $("auth-close"),
    switchButton: $("auth-switch"),
    switchPrompt: $("auth-switch-prompt"),
    login: {
      form: $<HTMLFormElement>("auth-form"),
      emailInput: $<HTMLInputElement>("auth-email"),
      passwordInput: $<HTMLInputElement>("auth-password"),
      submit: $<HTMLButtonElement>("auth-submit"),
    },
    register: {
      form: $<HTMLFormElement>("auth-register-form"),
      emailInput: $<HTMLInputElement>("auth-register-email"),
      passwordInput: $<HTMLInputElement>("auth-new-password"),
      submit: $<HTMLButtonElement>("auth-register-submit"),
    },
    acceptTermsInput: $<HTMLInputElement>("auth-accept-terms"),
  };
}

// Built per call rather than at module load: `landingCopy()` reads
// `document.documentElement.lang`, which does not exist yet when this module
// is first evaluated in a test that has not set up a DOM.
function modeCopy(): Record<AuthMode, { title: string; submit: string; prompt: string; switchTo: string }> {
  const c = landingCopy();
  return {
    login: {
      title: c.authLoginTitle,
      submit: c.authLoginSubmit,
      prompt: c.authLoginPrompt,
      switchTo: c.authLoginSwitchTo,
    },
    register: {
      title: c.authRegisterTitle,
      submit: c.authRegisterSubmit,
      prompt: c.authRegisterPrompt,
      switchTo: c.authRegisterSwitchTo,
    },
  };
}

/** Where to send the visitor once authenticated. Preserves the query string so
 *  campaign params survive the hop (same reasoning as the CTA links). */
export function postAuthTarget(search: string): string {
  return `/app${search}`;
}

/**
 * Client-side guard so a weak password surfaces instantly instead of after a
 * 422 round-trip. The backend remains the authority — this is purely about
 * feedback latency.
 *
 * Complexity is checked ONLY when registering. Applying it at login would
 * lock out any account whose password predates the current rule: they'd be
 * unable to submit the very credentials that still work.
 */
export function validate(
  mode: AuthMode,
  email: string,
  password: string,
  acceptTerms = false,
): string | null {
  const copy = landingCopy();
  if (!email.trim()) return copy.authNeedEmail;
  if (!password) return copy.authNeedPassword;
  if (mode !== "register") return null;
  const weak = passwordComplaint(password);
  if (weak) return weak;
  // Checked last so a user fixing their password is not also told about the
  // checkbox on every keystroke.
  if (!acceptTerms) {
    return copy.authNeedTerms;
  }
  return null;
}

export function createAuthModal(
  els: AuthModalElements,
  opts: { navigate: (url: string) => void; getSearch: () => string },
) {
  let mode: AuthMode = "login";
  let busy = false;
  // Restore focus to whatever opened the dialog, so keyboard users aren't
  // dumped at the top of the document on close.
  let lastFocused: HTMLElement | null = null;
  let previousBodyOverflow = "";

  function setError(message: string | null): void {
    els.error.textContent = message ?? "";
    els.error.hidden = !message;
  }

  function applyMode(next: AuthMode, keepPassword = false): void {
    const from = els[mode];
    const to = els[next];
    if (from !== to) {
      // The e-mail follows the visitor into the other form. The password only
      // when the account was just made and is ready to sign in with: carried
      // on a manual switch it would prefill the sign-up field, and a password
      // manager suggests a new password only on an empty one.
      to.emailInput.value = from.emailInput.value;
      to.passwordInput.value = keepPassword ? from.passwordInput.value : "";
      from.passwordInput.value = "";
    }
    mode = next;
    const copy = modeCopy()[next];
    els.title.textContent = copy.title;
    to.submit.textContent = copy.submit;
    els.switchPrompt.textContent = copy.prompt;
    els.switchButton.textContent = copy.switchTo;
    els.login.form.hidden = next !== "login";
    els.register.form.hidden = next !== "register";
    // Cleared on the way out so switching register -> login -> register can
    // never present an already-ticked box the user did not tick this time.
    if (next !== "register") els.acceptTermsInput.checked = false;
    // Here, not in open(): the log-in dialog's switch link opens it too.
    else void countStep("register_open");
    setError(null);
  }

  function open(next: AuthMode): void {
    lastFocused = document.activeElement as HTMLElement | null;
    applyMode(next);
    els.root.hidden = false;
    // Stop the page scrolling behind the backdrop (most visible on touch),
    // saving/restoring the previous value exactly as ModalShell does for the
    // SPA's own dialogs.
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    els[next].emailInput.focus();
  }

  function close(): void {
    if (busy) return; // don't abandon an in-flight request mid-submit
    els.root.hidden = true;
    els.login.passwordInput.value = "";
    els.register.passwordInput.value = "";
    els.acceptTermsInput.checked = false;
    setError(null);
    document.body.style.overflow = previousBodyOverflow;
    lastFocused?.focus();
  }

  function setBusy(next: boolean): void {
    busy = next;
    const { submit } = els[mode];
    submit.disabled = next;
    const copy = landingCopy();
    submit.textContent = next
      ? mode === "register"
        ? copy.authBusyRegister
        : copy.authBusyLogin
      : modeCopy()[mode].submit;
  }

  async function submit(event: Event): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const email = els[mode].emailInput.value;
    const password = els[mode].passwordInput.value;
    const acceptTerms = els.acceptTermsInput.checked;

    const invalid = validate(mode, email, password, acceptTerms);
    if (invalid) {
      setError(invalid);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (mode === "register") {
        await landingRegister(email, password, acceptTerms);
      } else {
        await landingLogin(email, password);
      }
      // Authenticated: hand off to the SPA. Deliberately leave the dialog open
      // and busy — the navigation is already underway, and re-enabling the
      // form would invite a double submit during the unload.
      opts.navigate(postAuthTarget(opts.getSearch()));
    } catch (err) {
      setBusy(false);
      const accountExists = err instanceof AccountCreatedNeedsLoginError;
      const message =
        err instanceof Error ? err.message : landingCopy().authGenericError;
      if (accountExists) {
        // The account was created — flip the form to login so "please sign in
        // to continue" is actionable. Without this, resubmitting re-runs
        // register against the email that now exists and returns a generic
        // "registration failed" for something that actually succeeded.
        // applyMode clears the error, so set it afterwards.
        applyMode("login", true);
      }
      setError(message);
      els[mode].passwordInput.focus();
    }
  }

  els.login.form.addEventListener("submit", (e) => void submit(e));
  els.register.form.addEventListener("submit", (e) => void submit(e));
  // The reset form is the app's: take along what was typed here.
  els.login.form
    .querySelector(".auth-forgot a")
    ?.addEventListener("click", () => keepTypedEmail(els.login.emailInput.value));
  els.closeButton.addEventListener("click", close);
  els.switchButton.addEventListener("click", () => {
    // Not mid-request, as close() is not: setBusy acts on the current mode's
    // button, so a switch now would leave the sending form's button disabled
    // for good once the request settles.
    if (busy) return;
    applyMode(mode === "login" ? "register" : "login");
    els[mode].emailInput.focus();
  });
  // Backdrop click closes, but only one pressed AND let go on the backdrop
  // itself. A drag between the panel and the backdrop clicks their common
  // ancestor, the backdrop: selecting the password by dragging out of its
  // field closed the dialog and lost what was typed. Same rule as the SPA's
  // useBackdropDismiss.
  let pressedOnBackdrop = false;
  els.root.addEventListener("mousedown", (e) => {
    pressedOnBackdrop = e.target === els.root;
  });
  els.root.addEventListener("mouseup", (e) => {
    pressedOnBackdrop = pressedOnBackdrop && e.target === els.root;
  });
  els.root.addEventListener("click", (e) => {
    if (pressedOnBackdrop && e.target === els.root) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.root.hidden) close();
  });

  return { open, close, getMode: () => mode };
}
