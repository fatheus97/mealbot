import { useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { HealthConsentStaleError } from "../api";
import { useI18n } from "../i18n";
import { Trans } from "../i18n/Trans";
import { legalHref } from "../i18n/localeFormat";
import styles from "./HealthConsentCheckbox.module.css";

/**
 * Explicit consent (GDPR Art. 9(2)(a)) to process the diets, allergens and
 * ingredients to avoid the user just entered, shown above Generate only while
 * the form carries any of them and the user has not consented yet.
 *
 * Ticking it IS the consent: it records it on the server right away
 * (POST /users/health-consent), unticked by default, never bundled with the
 * Terms checkbox. The parent keeps Generate disabled until `healthConsent`
 * turns true; the server refuses such a request anyway (403), so this is the
 * proactive surface and the 403 the backstop. Withdrawing lives in Settings.
 *
 * Its look is HealthConsentCheckbox.module.css, token colours only.
 */
export function HealthConsentCheckbox({ active, id = "health-consent" }: {
  /** Whether the form currently carries diets, allergens or ingredients to avoid. */
  active: boolean;
  /** Distinct id when two forms can be mounted at once. */
  id?: string;
}) {
  const { t, locale } = useI18n();
  const { healthConsent, grantHealthConsent } = useAuth();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!active || healthConsent) return null;

  const handleChange = async (checked: boolean) => {
    if (!checked || saving) return;
    setSaving(true);
    setError(null);
    try {
      await grantHealthConsent();
    } catch (err) {
      setError(t(err instanceof HealthConsentStaleError ? "healthConsent.stale" : "healthConsent.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.wrap}>
      {/* Beside the consent, not a part of it: HEALTH_CONSENT_VERSION covers the
          label only. The privacy policy says the same of names and addresses. */}
      <p className={styles.why}>{t("healthConsent.why")}</p>
      <label htmlFor={id} className={styles.row}>
        <input
          id={id}
          type="checkbox"
          // Shows the tick while the grant is in flight; on success the whole
          // control unmounts, on failure it unticks with the error below.
          checked={saving}
          disabled={saving}
          onChange={(e) => void handleChange(e.target.checked)}
          className={styles.box}
        />
        <span>
          <Trans
            k="healthConsent.label"
            nodes={{
              privacy: (
                <a href={legalHref(locale, "privacy")} target="_blank" rel="noopener noreferrer" className={styles.link}>
                  {t("healthConsent.privacyLink")}
                </a>
              ),
            }}
          />
        </span>
      </label>
      <p className={styles.note}>{t("healthConsent.note")}</p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
