import { type FormEvent, useState } from "react";
import { ModalShell } from "../ModalShell";
import { useIsMobile } from "../../hooks/useIsMobile";
import ui from "../../theme/ui.module.css";
import styles from "./AccountDialog.module.css";
import { changePassword } from "../../api";
import { useAuth } from "../../contexts/AuthContext";
import { useI18n } from "../../i18n";
import { passwordProblem } from "../../utils/passwordRules";

/**
 * "Change password" modal, for POST /auth/password.
 *
 * Same shape as ChangeEmailModal (opened from Settings, reserved error slot,
 * the ui.dialog panel). What the copy has to get right is the session
 * outcome: the server revokes every session and mints a fresh one for THIS
 * device, so the user stays signed in here while every other device is signed
 * out. Nothing needs refreshing afterwards; the profile has not changed.
 *
 * The new password is checked against the same rules as the server
 * (`passwordProblem`) and against the confirmation before the request is
 * allowed, so the only server errors left to show are the ones that need the
 * server: a wrong current password (401) and "same as the current one" (400).
 */
export function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const { t } = useI18n();
  const { email } = useAuth();
  const isMobile = useIsMobile();

  const problem = passwordProblem(next);
  const mismatch = confirm.length > 0 && confirm !== next;
  const hint = next.length > 0 && problem ? problem : mismatch ? "auth.password.mismatch" : null;
  const canSubmit = current.length > 0 && problem === null && confirm === next;

  function edit(set: (v: string) => void) {
    return (e: { target: { value: string } }) => {
      set(e.target.value);
      setError(null);
    };
  }

  async function onSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!canSubmit || busy) return;
    setError(null);
    setBusy(true);
    try {
      await changePassword(current, next, {
        rateLimited: t("auth.changePassword.rateLimited"),
        fallback: t("auth.changePassword.failed"),
      });
      setDone(true);
    } catch (err) {
      // Verbatim: the server's 401 and 400 details are already localized and
      // each asks for a different fix (retype the current one, pick another).
      setError(err instanceof Error ? err.message : t("auth.changePassword.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    // busy: the request cannot be called back once sent, and a 204 means every
    // other device is already signed out. Closing mid-request would hide that,
    // so Cancel, Escape and a backdrop click all wait for the answer.
    <ModalShell
      onClose={onClose}
      busy={busy}
      ariaLabel={t("auth.changePassword.title")}
      zIndex={1200}
    >
      <div
        className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}
      >
        {done ? (
          <>
            <h3 className={ui.dialogTitle}>{t("auth.changePassword.doneTitle")}</h3>
            <p className={styles.text}>{t("auth.changePassword.doneBody")}</p>
            <div className={styles.actions}>
              <button type="button" onClick={onClose} className={ui.primary}>
                {t("auth.changePassword.done")}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => void onSubmit(e)}>
            <h3 className={ui.dialogTitle}>{t("auth.changePassword.title")}</h3>
            <p className={styles.text}>{t("auth.changePassword.body")}</p>

            {/* Not shown: password managers read it to file the new password
                under the right saved login (Chromium's change-password form
                guidance). Without it they guess, or save a login with no
                username. */}
            <input
              type="text"
              autoComplete="username"
              value={email}
              readOnly
              hidden
            />

            <label className={styles.label}>
              {t("auth.changePassword.currentPassword")}
              <input
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={edit(setCurrent)}
                required
                className={ui.field}
              />
            </label>
            <label className={styles.label}>
              {t("auth.changePassword.newPassword")}
              <input
                type="password"
                autoComplete="new-password"
                value={next}
                onChange={edit(setNext)}
                required
                className={ui.field}
              />
            </label>
            <label className={styles.label}>
              {t("auth.changePassword.confirmPassword")}
              <input
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={edit(setConfirm)}
                required
                className={ui.field}
              />
            </label>

            {/* Reserved, like the error slot below: a rule hint that appears as
                the user types must not push the buttons down (CLS,
                .claude/rules/frontend.md). */}
            <p aria-live="polite" className={`${styles.note} ${styles.hint}`}>
              {hint ? t(hint) : null}
            </p>

            {/* Disabled buttons take their look from the shared :disabled rule. */}
            <div className={styles.actions}>
              <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>
                {t("auth.changePassword.cancel")}
              </button>
              <button type="submit" disabled={busy || !canSubmit} className={ui.primary}>
                {busy ? t("auth.changePassword.changing") : t("auth.changePassword.submit")}
              </button>
            </div>

            {/* Always in the layout, contents swap: ModalShell centres the
                panel, so growing it would move the buttons (see ChangeEmailModal). */}
            <div className={styles.errorSlot}>
              {error && (
                <div role="alert" className={ui.alert}>
                  {error}
                </div>
              )}
            </div>
          </form>
        )}
      </div>
    </ModalShell>
  );
}
