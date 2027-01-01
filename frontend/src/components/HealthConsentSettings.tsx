import { useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useI18n } from "../i18n";
import { formatDate } from "../i18n/localeFormat";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";

/**
 * The "Diet and allergy data" section of Settings, the diet/allergy consent: when it was given, and a
 * one-step-plus-confirm way to withdraw it, as easy as giving it (GDPR
 * Art. 7(3)). Withdrawal is offered for ANY consent on record, including one
 * to an older consent text the server no longer counts as current. Without a
 * consent it offers the same checkbox as the forms, so consenting never
 * depends on what the planner form happens to hold.
 *
 * The confirm REPLACES the button in place instead of opening below it, so
 * nothing the user might click moves (CLS, .claude/rules/frontend.md).
 */
export function HealthConsentSettings() {
  const { t, locale } = useI18n();
  const { healthConsent, healthConsentAt, peopleEnabled, withdrawHealthConsent } = useAuth();
  const onRecord = healthConsent || healthConsentAt !== null;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleWithdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await withdrawHealthConsent();
      setConfirming(false);
    } catch {
      setError(t("settings.healthConsent.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.stack}>
      <p>
        {onRecord
          ? healthConsentAt
            ? t("settings.healthConsent.givenOn", { date: formatDate(healthConsentAt, locale) })
            : t("settings.healthConsent.given")
          : t("settings.healthConsent.none")}
      </p>
      <p>
        {t("settings.healthConsent.where")} {peopleEnabled && t("settings.healthConsent.wherePeople")}
      </p>
      {onRecord && !healthConsent && <p>{t("settings.healthConsent.changed")}</p>}
      {!healthConsent && <HealthConsentCheckbox active id="health-consent-settings" />}
      {onRecord && !confirming && (
        <div>
          <button type="button" onClick={() => setConfirming(true)} className={ui.secondary}>
            {t("settings.healthConsent.withdraw")}
          </button>
        </div>
      )}
      {onRecord && confirming && (
        <div className={styles.stack}>
          {peopleEnabled && <p>{t("settings.healthConsent.confirmPeople")}</p>}
          <p>{t("settings.healthConsent.confirm")}</p>
          <div className={styles.inline}>
            <button type="button" onClick={() => void handleWithdraw()} disabled={busy} className={ui.danger}>
              {busy ? t("settings.healthConsent.withdrawing") : t("settings.healthConsent.confirmButton")}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className={ui.secondary}>
              {t("settings.healthConsent.cancel")}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
