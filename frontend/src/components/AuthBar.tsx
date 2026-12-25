import { useEffect, useRef, useState } from "react";
import { dropTypedEmail, readTypedEmail } from "../auth/sessionHints";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { Mark } from "../brand/Mark";
import { inApp } from "../appstore/mealbotStore";
import {
  AutoLoginAfterRegisterError,
  RegisterFailedError,
} from "../contexts/authErrors";
import { ForgotPasswordModal } from "./ForgotPasswordModal";
import { DialogError } from "./DialogError";
import { TermsConsent } from "./auth/TermsConsent";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useI18n, type TranslationKey } from "../i18n";
import { loginErrorKey, SUPPORT_EMAIL } from "../utils/loginError";
import { passwordProblem } from "../utils/passwordRules";
import { Trans } from "../i18n/Trans";
import ui from "../theme/ui.module.css";
import styles from "./AuthBar.module.css";

/** Which button's request failed: its error goes right under that button. */
type ErrorAt = "signIn" | "register" | "demo";

/**
 * What the panel shows. On the web everything at once: whoever is here comes
 * from a landing page, which says what Mealbot is and has a sign-up form. The
 * phone app has no page before this one, so there it opens with an intro, and
 * signing in and creating an account are screens of their own behind it.
 */
type Step = "all" | "intro" | "signIn" | "register";

/**
 * The login panel. Signed in, the account lives in Settings.
 *
 * The board's layout (P-Login, D-Login) with today's controls: one column on
 * the ground, at most 380 wide. Sign in first; then creating an account (or,
 * while registration is closed, who to write to); then the demo. A failed
 * request's error sits under the button that sent it, so its appearing moves
 * only what is below it (CLS, .claude/rules/frontend.md). One alert shows at a
 * time, so pressing a lower button clears an error above it, and that button
 * moves up as the old alert goes, after the click.
 */
export function AuthBar() {
  const { email, login, loginDemo, demoEnabled, register, registrationEnabled } = useAuth();
  const isMobile = useIsMobile();
  const { t } = useI18n();
  const [inputEmail, setInputEmail] = useState(() => email || readTypedEmail());
  const [inputPassword, setInputPassword] = useState("");
  const [loading, setLoading] = useState(false);
  // The landing pages' own dialog has no reset form: it sends people here.
  const [showForgot, setShowForgot] = useState(() => new URLSearchParams(window.location.search).has("forgot"));
  useEffect(() => {
    dropTypedEmail();
    // Once: a reload, or the login after a later logout, must not ask again.
    const params = new URLSearchParams(window.location.search);
    if (!params.has("forgot") && !params.has("demo")) return;
    params.delete("forgot");
    params.delete("demo");
    const rest = params.toString(); // the campaign tags, read after this
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, []);
  // The KEY, not the sentence. Storing `t(...)` output would freeze the message
  // in whatever language it was raised in: switching to Czech re-renders every
  // other label here but cannot reach a string that was already translated, and
  // this one persists until a keystroke clears it. Translate at render instead —
  // the same store-intent-not-output shape EmailVerificationBanner uses.
  const [authError, setAuthError] = useState<{ key: TranslationKey; at: ErrorAt } | null>(() =>
    // The landing page's own Try the demo sends people here when it fails.
    new URLSearchParams(window.location.search).has("demo") ? { key: "auth.error.demo", at: "demo" } : null);
  const [acceptTerms, setAcceptTerms] = useState(false);
  // An invite to a household (HouseholdSettings reads the link after sign-in).
  const [invited] = useState(() => new URLSearchParams(window.location.search).has("join"));
  const [step, setStep] = useState<Step>(() => (inApp() ? "intro" : "all"));
  // An entry in the history for each, so Android's Back returns to the intro
  // and does not close the app.
  const open = (next: "signIn" | "register") => {
    window.history.pushState({ auth: next }, "");
    setAuthError(null);
    setStep(next);
  };
  useEffect(() => {
    if (!inApp()) return;
    const onPopState = () => {
      setAuthError(null);
      setStep("intro");
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      // Signed in from a step: its entry goes too, or the first Back from the
      // app would do nothing that can be seen.
      const entry = window.history.state as { auth?: string } | null;
      if (entry?.auth) window.history.back();
    };
  }, []);
  // The button that changed the step went with it: a screen reader goes on
  // from the new step's title.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titled = useRef(step);
  useEffect(() => {
    if (titled.current === step) return;
    titled.current = step;
    titleRef.current?.focus();
  }, [step]);

  // supportEmail passed unconditionally — interpolate() leaves the messages
  // that have no such placeholder untouched.
  const errorAt = (at: ErrorAt) =>
    authError?.at === at ? t(authError.key, { supportEmail: SUPPORT_EMAIL }) : null;
  const button = isMobile ? ui.tall : "";

  const handleLogin = async () => {
    setLoading(true);
    setAuthError(null);
    try {
      await login(inputEmail, inputPassword);
      setInputPassword("");
    } catch (error) {
      console.error(error);
      // Both branches exist for the same reason: "Check your credentials" is
      // wrong advice when the credentials are not the problem, and a user who
      // follows it just repeats the request. 403 is the disabled account (401
      // is the credential failure, so the split is unambiguous); 429 is the
      // 10/minute rate limit, where retrying is actively counterproductive.
      setAuthError({ key: loginErrorKey(error, "auth.error.login"), at: "signIn" });
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async () => {
    // Surface a client-side guard before hitting the backend so the user
    // doesn't have to wait for a 422, which says only that it failed.
    const problem = passwordProblem(inputPassword);
    if (problem) {
      setAuthError({ key: problem, at: "register" });
      return;
    }
    // Checked here rather than by disabling Register: the same two fields also
    // drive Sign In, and disabling the button would leave a user who has not
    // ticked the box guessing which of the three controls they broke.
    if (!acceptTerms) {
      setAuthError({ key: "auth.error.acceptTerms", at: "register" });
      return;
    }
    setLoading(true);
    setAuthError(null);
    try {
      await register(inputEmail, inputPassword, acceptTerms);
      setInputPassword("");
    } catch (error) {
      console.error(error);
      if (error instanceof AutoLoginAfterRegisterError) {
        // Crucial distinction: the account was created. Telling the user
        // "registration failed" here would get them to submit again and
        // hit a 409 on the duplicate email.
        const alone = step === "register";
        if (alone) setStep("signIn");
        setAuthError({ key: "auth.error.accountCreated", at: alone ? "signIn" : "register" });
      } else if (error instanceof RegisterFailedError && error.status === 429) {
        // The per-IP limit: "try again" would walk straight back into it. The
        // server words it per limit (a minute, or tomorrow), but this panel
        // stores keys, not sentences (see authError), so this one says later.
        setAuthError({ key: "auth.error.tooManyRegisterAttempts", at: "register" });
      } else {
        // Neutral copy covers 403 (flag flipped), 409 (duplicate), 422
        // (a malformed address), 5xx, etc.
        setAuthError({ key: "auth.error.register", at: "register" });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDemo = async () => {
    setLoading(true);
    setAuthError(null);
    try {
      await loginDemo();
    } catch {
      setAuthError({ key: "auth.error.demo", at: "demo" });
    } finally {
      setLoading(false);
    }
  };

  const consent = (
    <TermsConsent
      checked={acceptTerms}
      // Clears only the error the box answers, "accept the terms". A
      // sign-in error sits ABOVE this box: clearing it here would pull
      // Register and the demo up under the pointer mid-reach. And
      // "account created, please sign in" must survive an untick, or a
      // user who loses it can tick again, register a second time and
      // meet a 409 on their own address.
      onChange={(next) => {
        setAcceptTerms(next);
        setAuthError((e) => (e?.key === "auth.error.acceptTerms" ? null : e));
      }}
      disabled={loading}
    />
  );

  const closed = (
    // The sentence is a paragraph INSIDE the block, never the block
    // itself: .block is a flex column, and <Trans> returns bare text runs
    // around the link, so each run would become a flex item of its own,
    // on its own line.
    <p className={styles.text}>
      <Trans
        k="auth.closedAlpha"
        nodes={{
          supportEmail: (
            <a href={`mailto:${SUPPORT_EMAIL}`} className={styles.mail}>
              {SUPPORT_EMAIL}
            </a>
          ),
        }}
      />
    </p>
  );

  const demo = (
    <>
      <button
        type="button"
        onClick={() => void handleDemo()}
        disabled={loading}
        aria-describedby="auth-demo-note"
        className={`${ui.secondary} ${button}`}
      >
        {loading ? t("auth.busy") : t("auth.tryDemo")}
      </button>
      {/* Shown, as the boards draw it, rather than hidden in a title
          tooltip that a phone never shows. */}
      <p id="auth-demo-note" className={styles.note}>{t("auth.demoTitle")}</p>
      <DialogError message={errorAt("demo")} />
    </>
  );

  if (step === "intro") {
    return (
      <section className={styles.panel}>
        <div className={styles.head}>
          <Mark size={48} />
          <LanguageSwitcher />
        </div>
        <h2 ref={titleRef} tabIndex={-1} className={styles.promise}>{t("intro.title")}</h2>
        <ol role="list" className={styles.steps}>
          <li>{t("intro.stepFridge")}</li>
          <li>{t("intro.stepPlan")}</li>
          <li>{t("intro.stepShopping")}</li>
        </ol>
        <div className={styles.choices}>
          {/* Not known yet reads as open: a button that came later would push
              the ones below it down under a finger. */}
          {registrationEnabled === false ? closed : (
            <button type="button" onClick={() => open("register")} className={`${ui.primary} ${button}`}>
              {t("auth.invite.submit")}
            </button>
          )}
          <button type="button" onClick={() => open("signIn")} className={`${ui.secondary} ${button}`}>
            {t("intro.haveAccount")}
          </button>
          {/* Last, because it comes when the server has said there is one. */}
          {demoEnabled && demo}
        </div>
      </section>
    );
  }

  const registering = step === "register";
  return (
    <section className={styles.panel}>
      {/* The switcher rides on the heading's own row rather than adding one, so
          it costs no vertical space and cannot shift the form below it. */}
      <div className={styles.head}>
        {step !== "all" && (
          <button
            type="button"
            onClick={() => window.history.back()}
            aria-label={t("settings.back")}
            className={ui.iconButton}
          >
            ‹
          </button>
        )}
        <h2 ref={titleRef} tabIndex={-1} className={styles.title}>{t(registering ? "auth.invite.title" : "auth.login")}</h2>
        {/* The app's intro, one step back, has it too. */}
        {step === "all" && <LanguageSwitcher />}
      </div>
      {invited && <p className={styles.text}>{t("auth.householdInvite")}</p>}

      {/* A real <form> so pressing Enter in either field submits (implicit
          submission only works inside a form). Sign In is the only submit
          button; Register and the demo sit outside the form, so Enter (or an
          accidental submit) can't trigger them. The fields say "username" and
          "current-password", so password managers fill this as the login it
          is. Register reuses them, so no manager suggests a new password
          there; the landing page's own sign-up form is where that works, and
          the phone app's own step, which is a form for a new account only. */}
      <form
        className={styles.form}
        onSubmit={e => { e.preventDefault(); void (registering ? handleRegister() : handleLogin()); }}
      >
        <input
          name="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          value={inputEmail}
          onChange={e => { setInputEmail(e.target.value); setAuthError(null); }}
          placeholder={t("auth.email")}
          className={`${ui.field} ${styles.input}`}
        />
        <input
          type="password"
          name={registering ? "new-password" : "current-password"}
          autoComplete={registering ? "new-password" : "current-password"}
          aria-describedby={registering ? "auth-password-rules" : undefined}
          value={inputPassword}
          onChange={e => { setInputPassword(e.target.value); setAuthError(null); }}
          placeholder={t("auth.password")}
          className={`${ui.field} ${styles.input}`}
        />
        {registering && <p id="auth-password-rules" className={styles.note}>{t("auth.password.rules")}</p>}
        {registering ? consent : (
          <button type="button" onClick={() => setShowForgot(true)} className={styles.link}>
            {t("auth.forgotPassword")}
          </button>
        )}
        <button type="submit" disabled={loading} className={`${ui.primary} ${button}`}>
          {loading ? t("auth.busy") : t(registering ? "auth.invite.submit" : "auth.signIn")}
        </button>
        <DialogError message={errorAt(registering ? "register" : "signIn")} />
      </form>

      {/* Only where an account can actually be created — the Register button is
          gated on the same flag, and a consent checkbox with nothing to consent
          to would just be clutter on a login form. */}
      {step === "all" && registrationEnabled && (
        <div className={styles.block}>
          {consent}
          <button
            type="button"
            onClick={() => void handleRegister()}
            disabled={loading}
            className={`${ui.secondary} ${button}`}
          >
            {loading ? t("auth.busy") : t("auth.register")}
          </button>
          <DialogError message={errorAt("register")} />
        </div>
      )}
      {step === "all" && registrationEnabled === false && <div className={styles.block}>{closed}</div>}

      {step === "all" && demoEnabled && <div className={styles.block}>{demo}</div>}

      {showForgot && (
        <ForgotPasswordModal
          onClose={() => setShowForgot(false)}
          initialEmail={inputEmail}
        />
      )}
    </section>
  );
}
