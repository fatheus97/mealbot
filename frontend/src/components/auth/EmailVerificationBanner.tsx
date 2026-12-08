import { useState } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { ChangeEmailModal } from "./ChangeEmailModal";
import { useI18n } from "../../i18n";
import { Trans } from "../../i18n/Trans";
import { InfoHint } from "../InfoHint";
import ui from "../../theme/ui.module.css";
import styles from "./EmailVerificationBanner.module.css";

/**
 * "Confirm your email" prompt for an unverified account.
 *
 * The server gates generation and checkout with a 403 (see
 * `deps.require_verified_email`), but that's the backstop — this banner is
 * what the user actually reacts to, driven off `email_verified` on the
 * profile, exactly as `SubscriptionBanner` is driven off `is_subscribed`
 * rather than off the 402.
 *
 * Renders nothing for verified users, logged-out visitors, and demo sessions
 * (a demo address is server-generated with no inbox to confirm — the profile
 * already reports those as verified).
 *
 * The shared banner on the accent skin, as a failed card is: it needs the
 * user. Token colours, so it follows light and dark.
 */
export function EmailVerificationBanner() {
  const { userId, email, emailVerified, resendVerification } = useAuth();
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [changing, setChanging] = useState(false);

  if (!userId || emailVerified) return null;

  async function resend(): Promise<void> {
    setState("sending");
    try {
      await resendVerification();
      setState("sent");
    } catch {
      setState("error");
    }
  }

  return (
    // The modal is a SIBLING of the banner, not a child. role="status" is an
    // ARIA live region: anything mounted inside it gets announced as a status
    // update, so nesting a dialog there would make a screen reader read the
    // whole form out as if it were a notification, and fight the dialog's own
    // announcement.
    <>
    <div role="status" className={`${ui.banner} ${ui.bannerWarn}`}>
      <span className={styles.text}>
        {/* Naming the address is the whole point: a user who mistyped it at
            sign-up cannot otherwise tell why the link never arrived, and
            "check your inbox" reads as advice to wait longer.

            Both bold runs are holes in ONE sentence rather than separate keys:
            Czech continues "…adresu, abyste mohli…", so the clause after the
            first <strong> is not a standalone phrase. */}
        <Trans
          k="verify.body"
          nodes={{
            title: <strong>{t("verify.title")}</strong>,
            email: <strong className={styles.email}>{email}</strong>,
          }}
        />
      </span>
      <span className={styles.actions}>
        {state === "sent" ? (
          // Deliberately not a disabled button: once sent, the useful thing to
          // say is "we sent it", and the 60s server cooldown would silently
          // swallow an immediate second press anyway.
          <span className={styles.sent}>{t("verify.sent")}</span>
        ) : (
          <button
            type="button"
            onClick={() => void resend()}
            disabled={state === "sending"}
            className={`${ui.primary} ${ui.bannerAction}`}
          >
            {state === "sending" ? t("verify.sending") : t("verify.resend")}
          </button>
        )}
        {/* aria-live="off": this banner is a polite live region, and the hint's
            bubble mounting inside it would otherwise be announced as a status
            update on top of its own aria-describedby reading. */}
        <span aria-live="off" className={styles.hint}>
          <InfoHint label={t("verify.resendHintLabel")} text={t("verify.resendHint")} />
        </span>
        {/* The escape hatch from the lockout: resending only ever re-mails the
            SAME address, so a user who mistyped it can press "Resend link" all
            day and never receive anything. Text-styled but a real <button>: it
            opens a dialog, not a navigation. */}
        <button type="button" onClick={() => setChanging(true)} className={styles.link}>
          {t("verify.wrongAddress")}
        </button>
      </span>
      {state === "error" && (
        // role=alert: the surrounding region is a polite role=status, so a
        // failure announced inside it can be missed entirely.
        <span role="alert" className={styles.error}>
          {t("verify.resendFailed")}
        </span>
      )}
    </div>
    {changing && <ChangeEmailModal onClose={() => setChanging(false)} />}
    </>
  );
}
