import { useState } from "react";
import { ModalShell } from "./ModalShell";
import { DialogError } from "./DialogError";
import { useIsMobile } from "../hooks/useIsMobile";
import ui from "../theme/ui.module.css";
import styles from "./auth/AccountDialog.module.css";
import { requestPasswordReset } from "../api";
import { useI18n } from "../i18n";
import { Trans } from "../i18n/Trans";

/**
 * "Forgot your password?" flow. Enter an email → POST /auth/forgot-password.
 *
 * **Non-enumeration is a UI requirement, not just a backend one.** The endpoint
 * returns 204 for unknown and demo addresses exactly as it does for real ones,
 * and this component mirrors that: on success it shows a neutral "if an account
 * exists, we've sent a link" message that reveals nothing about whether the
 * address is registered. It must NOT be changed to say "sent!" vs "no such
 * user" — that would hand back the oracle the backend closes.
 *
 * The ui.dialog panel, as the account dialogs: token surface and text, so it
 * follows light and dark.
 */
export function ForgotPasswordModal({
  onClose,
  initialEmail = "",
}: {
  onClose: () => void;
  initialEmail?: string;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMobile = useIsMobile();
  const { t } = useI18n();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await requestPasswordReset(email);
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.genericError"));
    } finally {
      setPending(false);
    }
  };

  return (
    // busy: Escape and the backdrop wait for the answer, as Cancel already
    // does, so an error never lands on a dialog the user has just closed.
    <ModalShell onClose={onClose} busy={pending} ariaLabel={t("auth.forgot.title")} zIndex={1200}>
      <div className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}>
        <h3 className={ui.dialogTitle}>{t("auth.forgot.title")}</h3>

        {sent ? (
          <>
            <p className={styles.text}>
              {/* One key — the address is bolded MID-sentence, and Czech puts
                  it in a different position, so a prefix/suffix split would be
                  untranslatable. Still neutral about whether the account
                  exists; see the docstring. */}
              <Trans k="auth.forgot.sent" nodes={{ email: <strong>{email}</strong> }} />
            </p>
            <div className={ui.dialogActions}>
              <button type="button" onClick={onClose} className={ui.primary}>
                {t("auth.forgot.done")}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <p className={styles.text}>{t("auth.forgot.body")}</p>
            <input
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              placeholder={t("auth.emailPlaceholder")}
              autoFocus
              required
              autoComplete="email"
              className={`${ui.field} ${styles.field}`}
            />
            {/* Disabled buttons take their look from the shared :disabled rule. */}
            <div className={ui.dialogActions}>
              <button type="button" onClick={onClose} disabled={pending} className={ui.secondary}>
                {t("auth.forgot.cancel")}
              </button>
              <button type="submit" disabled={pending || email.length === 0} className={ui.primary}>
                {pending ? t("auth.forgot.sending") : t("auth.forgot.send")}
              </button>
            </div>
            <DialogError message={error} />
          </form>
        )}
      </div>
    </ModalShell>
  );
}
