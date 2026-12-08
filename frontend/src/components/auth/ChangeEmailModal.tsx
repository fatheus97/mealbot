import { type FormEvent, useState } from "react";
import { ModalShell } from "../ModalShell";
import { useIsMobile } from "../../hooks/useIsMobile";
import ui from "../../theme/ui.module.css";
import styles from "./AccountDialog.module.css";
import { useAuth } from "../../contexts/AuthContext";
import { changeEmail } from "../../api";
import { useI18n } from "../../i18n";
import { Trans } from "../../i18n/Trans";

/**
 * "Change your email address" modal.
 *
 * Exists because a typo at registration used to be unrecoverable: the
 * confirmation link goes to an address the user does not own, "resend" only
 * re-mails that same wrong address, and the server then 403s every feature
 * behind `require_verified_email`. Reached from the confirm-your-email banner
 * (the locked-out case) and from Settings (a verified user who lost access to
 * their inbox has the same problem and no banner to click).
 *
 * A MODAL rather than an inline expander on purpose: the banner sits above the
 * whole page, so expanding a form in flow would shove everything down under the
 * user's cursor — the CLS trap in .claude/rules/frontend.md. A fixed-position
 * overlay shifts nothing.
 *
 * The ui.dialog panel: token surface and text, so it follows light and dark.
 */
export function ChangeEmailModal({ onClose }: { onClose: () => void }) {
  const { email, refreshProfile } = useAuth();
  const isMobile = useIsMobile();
  const [newEmail, setNewEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const { t } = useI18n();

  const unchanged = newEmail.trim().toLowerCase() === (email ?? "").trim().toLowerCase();
  const canSubmit = newEmail.trim().length > 0 && password.length > 0 && !unchanged;

  async function onSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const target = newEmail.trim();
    try {
      await changeEmail(password, target, {
        invalidEmail: t("auth.changeEmail.invalidEmail"),
        rateLimited: t("auth.changeEmail.rateLimited"),
        fallback: t("auth.changeEmail.failed"),
      });
      // The server rotated this device's cookies and cleared email_verified, so
      // the cached profile is now wrong in two ways. Refresh before showing the
      // confirmation, or the banner keeps naming the old address.
      await refreshProfile();
      setDone(target);
    } catch (err) {
      // Surfaced verbatim. err.message is a server `detail` or one of the
      // translated sentences passed in above: invalidEmail on a 422,
      // rateLimited on a 429, fallback on a network failure or an ended
      // session, and fallback plus the status code on a body with no detail.
      // The server's three ("Current password is incorrect", "Email already
      // registered", "That is already the email address on your account") are
      // LocalizedHTTPException, and each needs a different response from the
      // user, so they must not be collapsed into one generic message.
      setError(err instanceof Error ? err.message : t("auth.changeEmail.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell
      onClose={onClose}
      busy={busy}
      ariaLabel={t("auth.changeEmail.title")}
      zIndex={1200}
    >
      <div
        className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}
      >
        {done ? (
          <>
            <h3 className={ui.dialogTitle}>{t("auth.changeEmail.doneTitle")}</h3>
            <p className={styles.text}>
              <Trans k="auth.changeEmail.doneBody" nodes={{ email: <strong>{done}</strong> }} />
            </p>
            <div className={styles.actions}>
              <button type="button" onClick={onClose} className={ui.primary}>
                {t("auth.changeEmail.done")}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={(e) => void onSubmit(e)}>
            <h3 className={ui.dialogTitle}>{t("auth.changeEmail.title")}</h3>
            <p className={styles.text}>{t("auth.changeEmail.body")}</p>

            <label className={styles.label}>
              {t("auth.changeEmail.newEmail")}
              <input
                type="email"
                autoComplete="email"
                value={newEmail}
                onChange={(e) => {
                  setNewEmail(e.target.value);
                  setError(null);
                }}
                placeholder={t("auth.emailPlaceholder")}
                maxLength={128}
                required
                className={ui.field}
              />
            </label>

            <label className={styles.label}>
              {t("auth.changeEmail.currentPassword")}
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                required
                className={ui.field}
              />
            </label>
            <p className={styles.note}>{t("auth.changeEmail.why")}</p>

            {/* Disabled buttons take their look from the shared :disabled rule. */}
            <div className={styles.actions}>
              <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>
                {t("auth.changeEmail.cancel")}
              </button>
              <button
                type="submit"
                disabled={busy || !canSubmit}
                title={unchanged && newEmail ? t("auth.changeEmail.unchanged") : undefined}
                className={ui.primary}
              >
                {busy ? t("auth.changeEmail.changing") : t("auth.changeEmail.submit")}
              </button>
            </div>

            {/* The slot is ALWAYS in the layout; only its contents appear. Being
                below the buttons is not enough on its own here: ModalShell
                centres the panel vertically, so growing it downward pushes the
                whole panel UP by half the added height and the buttons move out
                from under the cursor anyway. Reserving the space is what
                actually holds them still (.claude/rules/frontend.md, CLS). */}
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
