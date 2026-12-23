import { useEffect, useState } from "react";
import { ModalShell } from "./ModalShell";
import { DialogError } from "./DialogError";
import { useIsMobile } from "../hooks/useIsMobile";
import ui from "../theme/ui.module.css";
import styles from "./auth/AccountDialog.module.css";
import { ForgotPasswordModal } from "./ForgotPasswordModal";
import { resetPassword } from "../api";
import { useAuth } from "../contexts/AuthContext";
import { ResetLinkDeadError } from "../contexts/authErrors";
import { useI18n } from "../i18n";
import { loginErrorKey, SUPPORT_EMAIL } from "../utils/loginError";
import { passwordProblem } from "../utils/passwordRules";

/**
 * Reset-link landing. The emailed link is `/?reset_token=<token>` (a query
 * param, because the SPA is state-routed with no router — same shape as
 * `?billing=success`). This is mounted globally at the app root and renders
 * nothing unless that param is present.
 *
 * The token is read once on mount and **immediately stripped from the URL**
 * (like BillingReturnHandler) — it's a single-use credential, so it must not
 * linger in the address bar, browser history, or a copy-pasted link.
 *
 * On success the reset itself logs nobody in, and the server does not say whose
 * link it was: whoever holds only a leaked link stays outside. So the dialog
 * asks for the address and signs in with the password just chosen, which it
 * still holds. It dispatches `mealbot:logout` to drop any stale logged-in UI:
 * the reset revoked every session server-side, so this browser's cookie, if
 * any, is already dead.
 *
 * A dead link offers a new one in place: it would otherwise ask for something
 * that is two screens away.
 *
 * The ui.dialog panel, as the account dialogs: token surface and text, so it
 * follows light and dark.
 */
export function ResetPasswordModal() {
  // Read + strip the token exactly once, on first render.
  const [token, setToken] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("reset_token");
  });

  useEffect(() => {
    if (token === null) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("reset_token")) return;
    params.delete("reset_token");
    const qs = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash,
    );
    // token stays in component state; only the URL is scrubbed.
  }, [token]);

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [email, setEmail] = useState("");
  const [dead, setDead] = useState(false);
  const [askNew, setAskNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { login } = useAuth();
  const isMobile = useIsMobile();
  const { t } = useI18n();

  const problem = passwordProblem(password);
  const mismatch = confirm.length > 0 && confirm !== password;
  // One line of guidance at a time: the first unmet rule, else the mismatch.
  const hint = password.length > 0 && problem ? problem : mismatch ? "auth.password.mismatch" : null;

  if (token === null) return null;

  // Mounted for as long as the app is, so the password does not go by itself.
  const close = () => {
    setToken(null);
    setPassword("");
    setConfirm("");
  };

  if (askNew) return <ForgotPasswordModal onClose={close} />;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // An empty confirm is not a match: the second field is the only typo
    // check on a password the user cannot see, as in ChangePasswordModal.
    if (problem || confirm !== password) return;
    setPending(true);
    setError(null);
    try {
      await resetPassword(token, password);
      setDone(true);
      // Every session was just revoked server-side; clear any stale UI state.
      window.dispatchEvent(new Event("mealbot:logout"));
    } catch (err) {
      setDead(err instanceof ResetLinkDeadError);
      setError(err instanceof Error ? err.message : t("auth.genericError"));
    } finally {
      setPending(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await login(email, password);
      close();
    } catch (err) {
      setError(t(loginErrorKey(err, "auth.reset.wrongEmail"), { supportEmail: SUPPORT_EMAIL }));
    } finally {
      setPending(false);
    }
  };

  const title = t(done ? "auth.login" : dead ? "auth.forgot.title" : "auth.reset.title");
  return (
    // busy: a reset cannot be called back once sent. Closing mid-request
    // hid the outcome: the password changed and every session ended with no
    // word, or the error landed on a closed dialog whose token was already
    // scrubbed from the URL. Escape and the backdrop wait, as Cancel does.
    <ModalShell onClose={close} busy={pending} ariaLabel={title} zIndex={1300}>
      <div className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}>
        <h3 className={ui.dialogTitle}>{title}</h3>

        {done ? (
          <form onSubmit={handleSignIn}>
            <p role="status" className={styles.text}>{t("auth.reset.done")}</p>
            <input
              type="email"
              name="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              placeholder={t("auth.emailPlaceholder")}
              aria-label={t("auth.email")}
              autoFocus
              required
              autoComplete="username"
              className={`${ui.field} ${styles.field}`}
            />
            {/* For password managers only: they save the address and the new
                password together from a form that holds both. */}
            <input
              type="password"
              name="current-password"
              value={password}
              readOnly
              tabIndex={-1}
              aria-hidden="true"
              autoComplete="current-password"
              className={ui.srOnly}
            />
            <div className={ui.dialogActions}>
              <button type="button" onClick={close} disabled={pending} className={ui.secondary}>
                {t("auth.reset.close")}
              </button>
              <button type="submit" disabled={pending || email.length === 0} className={ui.primary}>
                {pending ? t("auth.busy") : t("auth.reset.signIn")}
              </button>
            </div>
            <DialogError message={error} />
          </form>
        ) : dead ? (
          <>
            <DialogError message={error} />
            <div className={ui.dialogActions}>
              <button type="button" onClick={close} className={ui.secondary}>
                {t("auth.reset.cancel")}
              </button>
              <button type="button" autoFocus onClick={() => setAskNew(true)} className={ui.primary}>
                {t("auth.reset.newLink")}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <input
              type="password"
              name="new-password"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(null); }}
              placeholder={t("auth.reset.newPassword")}
              autoFocus
              autoComplete="new-password"
              className={`${ui.field} ${styles.field}`}
            />
            <input
              type="password"
              name="confirm-password"
              value={confirm}
              onChange={(e) => { setConfirm(e.target.value); setError(null); }}
              placeholder={t("auth.reset.confirmPassword")}
              autoComplete="new-password"
              className={`${ui.field} ${styles.field}`}
            />
            {/* Reserved: a rule hint that appears as the user types must not
                push the buttons down (CLS, .claude/rules/frontend.md). Each
                rule is a complete sentence of its own; see utils/passwordRules
                for why it cannot be a fragment. */}
            <p aria-live="polite" className={`${styles.note} ${styles.hint}`}>
              {hint ? t(hint) : null}
            </p>
            {/* Disabled buttons take their look from the shared :disabled rule. */}
            <div className={ui.dialogActions}>
              <button type="button" onClick={close} disabled={pending} className={ui.secondary}>
                {t("auth.reset.cancel")}
              </button>
              <button
                type="submit"
                disabled={pending || password.length === 0 || problem !== null || confirm !== password}
                className={ui.primary}
              >
                {pending ? t("auth.reset.saving") : t("auth.reset.submit")}
              </button>
            </div>
            <DialogError message={error} />
          </form>
        )}
      </div>
    </ModalShell>
  );
}
