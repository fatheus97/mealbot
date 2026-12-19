import { useEffect, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  AutoLoginAfterRegisterError,
  LoginFailedError,
  RegisterFailedError,
} from "../contexts/authErrors";
import { ForgotPasswordModal } from "./ForgotPasswordModal";
import { DialogError } from "./DialogError";
import { TermsConsent } from "./auth/TermsConsent";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useI18n, type TranslationKey } from "../i18n";
import { passwordProblem } from "../utils/passwordRules";
import { Trans } from "../i18n/Trans";
import ui from "../theme/ui.module.css";
import styles from "./AuthBar.module.css";

const SUPPORT_EMAIL = "info@trymealbot.com";

/**
 * Login failures that deserve their own sentence.
 *
 * An allow-list, not a catch-all: a status only earns an entry when there is
 * something specific and useful to say. Everything else — 5xx, a 422, a
 * network drop that never produced a status at all — falls back to the generic
 * message. That fallback is imperfect (it guesses at credentials for what may
 * be a dropped connection) and it stays the default anyway, because the
 * alternative is inventing a diagnosis we do not have.
 */
const LOGIN_STATUS_MESSAGES: Partial<Record<number, TranslationKey>> = {
  403: "auth.error.accountDisabled",
  429: "auth.error.tooManyAttempts",
};

const loginStatus = (error: unknown): number =>
  error instanceof LoginFailedError ? error.status : 0;

/** Which button's request failed: its error goes right under that button. */
type ErrorAt = "signIn" | "register" | "demo";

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
  const [inputEmail, setInputEmail] = useState(email);
  const [inputPassword, setInputPassword] = useState("");
  const [loading, setLoading] = useState(false);
  // The landing pages' own dialog has no reset form: it sends people here.
  const [showForgot, setShowForgot] = useState(() => new URLSearchParams(window.location.search).has("forgot"));
  useEffect(() => {
    // Once: a reload, or the login after a later logout, must not ask again.
    const params = new URLSearchParams(window.location.search);
    if (!params.has("forgot")) return;
    params.delete("forgot");
    const rest = params.toString(); // the campaign tags, read after this
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, []);
  // The KEY, not the sentence. Storing `t(...)` output would freeze the message
  // in whatever language it was raised in: switching to Czech re-renders every
  // other label here but cannot reach a string that was already translated, and
  // this one persists until a keystroke clears it. Translate at render instead —
  // the same store-intent-not-output shape EmailVerificationBanner uses.
  const [authError, setAuthError] = useState<{ key: TranslationKey; at: ErrorAt } | null>(null);
  const [acceptTerms, setAcceptTerms] = useState(false);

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
      setAuthError({ key: LOGIN_STATUS_MESSAGES[loginStatus(error)] ?? "auth.error.login", at: "signIn" });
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
        setAuthError({ key: "auth.error.accountCreated", at: "register" });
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

  return (
    <section className={styles.panel}>
      {/* The switcher rides on the heading's own row rather than adding one, so
          it costs no vertical space and cannot shift the form below it. */}
      <div className={styles.head}>
        <h2 className={styles.title}>{t("auth.login")}</h2>
        <LanguageSwitcher />
      </div>

      {/* A real <form> so pressing Enter in either field submits (implicit
          submission only works inside a form). Sign In is the only submit
          button; Register and the demo sit outside the form, so Enter (or an
          accidental submit) can't trigger them. The fields say "username" and
          "current-password", so password managers fill this as the login it
          is. Register reuses them, so no manager suggests a new password
          there; the landing page's own sign-up form is where that works. */}
      <form
        className={styles.form}
        onSubmit={e => { e.preventDefault(); void handleLogin(); }}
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
          name="current-password"
          autoComplete="current-password"
          value={inputPassword}
          onChange={e => { setInputPassword(e.target.value); setAuthError(null); }}
          placeholder={t("auth.password")}
          className={`${ui.field} ${styles.input}`}
        />
        <button type="button" onClick={() => setShowForgot(true)} className={styles.link}>
          {t("auth.forgotPassword")}
        </button>
        <button type="submit" disabled={loading} className={`${ui.primary} ${button}`}>
          {loading ? t("auth.busy") : t("auth.signIn")}
        </button>
        <DialogError message={errorAt("signIn")} />
      </form>

      {/* Only where an account can actually be created — the Register button is
          gated on the same flag, and a consent checkbox with nothing to consent
          to would just be clutter on a login form. */}
      {registrationEnabled && (
        <div className={styles.block}>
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
      {registrationEnabled === false && (
        // The sentence is a paragraph INSIDE the block, never the block
        // itself: .block is a flex column, and <Trans> returns bare text runs
        // around the link, so each run would become a flex item of its own,
        // on its own line.
        <div className={styles.block}>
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
        </div>
      )}

      {demoEnabled && (
        <div className={styles.block}>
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
        </div>
      )}

      {showForgot && (
        <ForgotPasswordModal
          onClose={() => setShowForgot(false)}
          initialEmail={inputEmail}
        />
      )}
    </section>
  );
}
