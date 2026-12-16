import { useEffect, useState } from "react";
import { ModalShell } from "./ModalShell";
import { DialogError } from "./DialogError";
import { useAuth } from "../contexts/AuthContext";
import { AutoLoginAfterRegisterError } from "../contexts/authErrors";
import { TermsConsent } from "./auth/TermsConsent";
import { useIsMobile } from "../hooks/useIsMobile";
import ui from "../theme/ui.module.css";
import styles from "./auth/AccountDialog.module.css";
import { useI18n } from "../i18n";
import { passwordProblem } from "../utils/passwordRules";

/**
 * Invite-link landing. An admin-generated link is `/?invite=<token>` (a query
 * param, because the SPA is state-routed with no router — same shape as
 * `?reset_token=`). Mounted globally at the app root; renders nothing unless the
 * param is present, so it works logged-in or out and is independent of AuthBar
 * and the `registrationEnabled` flag (the whole point — self-register while
 * public registration is closed).
 *
 * The token is read once on mount and **immediately stripped from the URL** (like
 * ResetPasswordModal) — it's a single-use credential, so it must not linger in
 * the address bar, browser history, or a copy-pasted link. On success the invitee
 * is auto-logged-in, so the modal just closes and the app renders the
 * authenticated UI.
 *
 * The ui.dialog panel, as the password dialogs: token surface and text, so it
 * follows light and dark.
 */
export function InviteRegisterModal() {
  const { registerViaInvite } = useAuth();

  // Read + strip the token exactly once, on first render.
  const [token, setToken] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("invite"),
  );

  useEffect(() => {
    if (token === null) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("invite")) return;
    params.delete("invite");
    const qs = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash,
    );
    // token stays in component state; only the URL is scrubbed.
  }, [token]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const isMobile = useIsMobile();
  const { t } = useI18n();

  const problem = passwordProblem(password);
  const mismatch = confirm.length > 0 && confirm !== password;
  const emailOk = /.+@.+\..+/.test(email);
  // One line of guidance at a time: the first unmet rule, else the mismatch.
  const hint = password.length > 0 && problem ? problem : mismatch ? "auth.password.mismatch" : null;

  if (token === null) return null;

  const close = () => setToken(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // An empty confirm is not a match: the second field is the only typo
    // check on a password the user cannot see, as in ChangePasswordModal.
    if (problem || confirm !== password || !emailOk || !acceptTerms) return;
    setPending(true);
    setError(null);
    try {
      await registerViaInvite(token, email.trim(), password, acceptTerms);
      // Auto-logged-in — close; the app now renders the authenticated UI.
      setToken(null);
    } catch (err) {
      if (err instanceof AutoLoginAfterRegisterError) {
        // Account created but the auto-login leg failed — send them to sign in
        // rather than letting them retry and hit a 409 on a taken email.
        setNeedsSignIn(true);
      } else {
        setError(err instanceof Error ? err.message : t("auth.genericError"));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    // busy: the invite is single-use and spent by this request. Closing
    // mid-request hid the outcome: an account made whose automatic sign-in
    // failed, or an error, landed on a closed dialog whose token was already
    // scrubbed from the URL. Escape and the backdrop wait, as Cancel does.
    <ModalShell onClose={close} busy={pending} ariaLabel={t("auth.invite.title")} zIndex={1300}>
      <div className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}>
        <h3 className={ui.dialogTitle}>{t("auth.invite.title")}</h3>

        {needsSignIn ? (
          <>
            <p className={styles.text}>{t("auth.invite.needsSignIn")}</p>
            <div className={ui.dialogActions}>
              <button type="button" onClick={close} className={ui.primary}>
                {t("auth.invite.signIn")}
              </button>
            </div>
          </>
        ) : (
          // A sign-up form as password managers read it (web.dev, Chromium's
          // password-form guidance): the account field says "username", both
          // password fields "new-password", and every field has a name, the
          // key Chrome files its knowledge of a form under. Chrome may still
          // list saved logins on the e-mail field, as it does on any account
          // field; the strong-password suggestion sits on the password field.
          <form onSubmit={handleSubmit}>
            <p className={styles.text}>{t("auth.invite.body")}</p>
            <input
              type="email"
              name="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              placeholder={t("auth.invite.email")}
              autoFocus
              autoComplete="username"
              className={`${ui.field} ${styles.field}`}
            />
            <input
              type="password"
              name="new-password"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(null); }}
              placeholder={t("auth.invite.password")}
              autoComplete="new-password"
              className={`${ui.field} ${styles.field}`}
            />
            <input
              type="password"
              name="confirm-password"
              value={confirm}
              onChange={(e) => { setConfirm(e.target.value); setError(null); }}
              placeholder={t("auth.invite.confirmPassword")}
              autoComplete="new-password"
              className={`${ui.field} ${styles.field}`}
            />
            {/* Reserved: a rule hint that appears as the user types must not
                push the terms box and the buttons down (CLS,
                .claude/rules/frontend.md). Each rule is a complete sentence of
                its own; see utils/passwordRules for why it cannot be a
                fragment. */}
            <p aria-live="polite" className={`${styles.note} ${styles.hint}`}>
              {hint ? t(hint) : null}
            </p>
            <div className={styles.consent}>
              <TermsConsent
                id="invite-accept-terms"
                checked={acceptTerms}
                onChange={(next) => { setAcceptTerms(next); setError(null); }}
                disabled={pending}
              />
            </div>
            {/* Disabled buttons take their look from the shared :disabled rule. */}
            <div className={ui.dialogActions}>
              <button type="button" onClick={close} disabled={pending} className={ui.secondary}>
                {t("auth.invite.cancel")}
              </button>
              <button
                type="submit"
                disabled={pending || !emailOk || password.length === 0 || problem !== null || confirm !== password || !acceptTerms}
                className={ui.primary}
              >
                {pending ? t("auth.invite.creating") : t("auth.invite.submit")}
              </button>
            </div>
            <DialogError message={error} />
          </form>
        )}
      </div>
    </ModalShell>
  );
}
