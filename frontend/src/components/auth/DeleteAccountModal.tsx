import { type FormEvent, useState } from "react";
import { ModalShell } from "../ModalShell";
import { useIsMobile } from "../../hooks/useIsMobile";
import ui from "../../theme/ui.module.css";
import styles from "./AccountDialog.module.css";
import { DialogError } from "../DialogError";
import { manageAtApple, mayLinkTo } from "../../appstore/mealbotStore";
import { useAuth } from "../../contexts/AuthContext";
import { useHousehold } from "../../hooks/useServerState";
import { deleteAccount } from "../../api";
import { useI18n } from "../../i18n";
import { Trans } from "../../i18n/Trans";
import { hasLiveSubscription, SHOP } from "../billing/subscriptionView";

/**
 * "Delete my account" modal.
 *
 * The privacy policy used to say there was no such button and to email us —
 * i.e. every erasure request was a manual job. This is that button.
 *
 * Password-gated, like ChangeEmailModal and for the same reason: a valid access
 * token must not be enough to destroy an account. No second "type DELETE to
 * confirm" field — the admin bulk path has one because it acts on OTHER
 * people's accounts and has no password to ask for; here the password IS the
 * deliberate step, and stacking two only teaches people to click through both.
 *
 * What the copy must not do is soften it. The list is deliberately specific
 * about the things people are surprised by afterwards: the subscription ends
 * immediately with no refund for the rest of the period, one bought through the
 * App Store does not end at all (only the customer can cancel it, at Apple),
 * and the invoice records survive because tax law says so.
 *
 * The ui.dialog panel: token surface and text, so it follows light and dark.
 * Delete is ui.danger, the accent outline every destructive action uses.
 */
export function DeleteAccountModal({ onClose }: { onClose: () => void }) {
  const auth = useAuth();
  const { userId, householdsEnabled } = auth;
  // Only someone sharing a kitchen leaves anything behind in it. Until the
  // household has loaded, the dialog does not know which sentence is true, so
  // deleting waits. If it cannot load, the household sentence stands: saying
  // something stays that is in fact deleted harms less than the reverse.
  const { data: household, isLoading: checking, isError } = useHousehold(
    userId,
    householdsEnabled,
  );
  const shared = household ? household.members.length > 1 : isError;
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { t } = useI18n();
  const isMobile = useIsMobile();

  async function onSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await deleteAccount(password, {
        rateLimited: t("auth.deleteAccount.rateLimited"),
        fallback: t("auth.deleteAccount.failed"),
      });
      // The SAME signal authFetch raises when a refresh dies: clear local UI
      // state ONLY. Calling logout() would POST /auth/logout for a session the
      // server just destroyed — a guaranteed 401 and a console warning, for a
      // revocation that has already happened. AuthProvider's listener unmounts
      // this tree, so there is nothing to close afterwards.
      window.dispatchEvent(new Event("mealbot:logout"));
      window.dispatchEvent(new Event("mealbot:account-deleted"));
    } catch (err) {
      // Verbatim: the three server answers need three different responses from
      // the user. 401 is a typo in the password, 403 says this account type
      // cannot self-delete, and 503 means the subscription could not be
      // cancelled so NOTHING was deleted and retrying is the right move.
      setError(err instanceof Error ? err.message : t("auth.deleteAccount.failed"));
      setBusy(false);
    }
  }

  return (
    // busy: a deletion cannot be called back once sent. Closing mid-request
    // would let the user believe they cancelled it.
    <ModalShell
      onClose={onClose}
      busy={busy}
      ariaLabel={t("auth.deleteAccount.title")}
      zIndex={1200}
    >
      <div
        className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}
      >
        <form onSubmit={(e) => void onSubmit(e)}>
          <h3 className={ui.dialogTitle}>{t("auth.deleteAccount.title")}</h3>
          <p className={styles.text}>{t("auth.deleteAccount.body")}</p>
          <ul className={styles.list}>
            <li>{t(shared ? "auth.deleteAccount.pointHousehold" : "auth.deleteAccount.pointData")}</li>
            {shared && auth.peopleEnabled && <li>{t("auth.deleteAccount.pointPeople")}</li>}
            {shared && auth.isSubscribed && !auth.householdAccessEmail && (
              <li>{t("auth.deleteAccount.pointCovering")}</li>
            )}
            {(hasLiveSubscription(auth) || auth.googleSubscription) && <li>{t("auth.deleteAccount.pointSubscription")}</li>}
            {auth.appleSubscription?.will_renew && (
              <li>
                <Trans
                  k="auth.deleteAccount.pointApple"
                  nodes={{
                    cancel: mayLinkTo("apple") ? (
                      <a
                        href={SHOP.apple.subscriptionsUrl}
                        onClick={manageAtApple}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.link}
                      >
                        {t("auth.deleteAccount.pointAppleCancel")}
                      </a>
                    ) : (
                      t("auth.deleteAccount.pointAppleCancel")
                    ),
                  }}
                />
              </li>
            )}
            <li>{t("auth.deleteAccount.pointInvoices")}</li>
            <li>{t("auth.deleteAccount.pointBackups")}</li>
          </ul>
          <p className={styles.text}>{t("auth.deleteAccount.exportFirst")}</p>

          <label className={styles.label}>
            {t("auth.deleteAccount.currentPassword")}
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

          {/* Disabled buttons take their look from the shared :disabled rule. */}
          <div className={ui.dialogActions}>
            <button type="button" onClick={onClose} disabled={busy} className={ui.secondary}>
              {t("auth.deleteAccount.cancel")}
            </button>
            <button
              type="submit"
              disabled={busy || password.length === 0 || checking}
              className={ui.danger}
            >
              {busy ? t("auth.deleteAccount.deleting") : t("auth.deleteAccount.submit")}
            </button>
          </div>

          <DialogError message={error} />
        </form>
      </div>
    </ModalShell>
  );
}
