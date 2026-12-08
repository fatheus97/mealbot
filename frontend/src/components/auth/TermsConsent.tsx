import { useI18n } from "../../i18n";
import { Trans } from "../../i18n/Trans";
import { legalHref } from "../../i18n/localeFormat";
import styles from "./TermsConsent.module.css";

/**
 * The "I accept the Terms and Privacy Policy" checkbox shown at account creation.
 *
 * The published Terms are browsewrap — "these are the terms you agree to by
 * using Mealbot" — which is the weakest form of assent, on a paid service. This
 * is the affirmative act the server records (`terms_accepted_at` /
 * `terms_version`), so it has to be a real, unticked-by-default checkbox: a
 * pre-ticked box is not consent, and the server rejects a signup without it
 * (422) rather than defaulting the field.
 *
 * The links follow the UI language (`legalHref`), as the footer's and the
 * paywall's do: both editions are equally authoritative (terms §13), and a
 * Czech signup should not hand the reader the English contract.
 *
 * Both documents open in a NEW TAB. Navigating away from a half-filled signup
 * form to read the terms — and losing the form — is the reason nobody reads
 * them.
 *
 * THEME: colours only through the brand tokens, so it reads on the login
 * screen's ground and inside the invite dialog's panel in both schemes.
 */
export function TermsConsent({
  checked,
  onChange,
  disabled,
  id = "accept-terms",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** Distinct id when more than one instance can be mounted at once. */
  id?: string;
}) {
  const { t, locale } = useI18n();

  return (
    <label htmlFor={id} className={styles.row}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className={styles.box}
      />
      {/* One sentence, two link-shaped holes — NOT "I accept the" + link + "and"
          + link. Fragments would pin English word order, and the Czech labels
          are inflected to follow "Souhlasím s", so neither link text has a
          correct translation on its own. See i18n/Trans.tsx. */}
      <span>
        <Trans
          k="auth.acceptTerms"
          nodes={{
            terms: (
              <a href={legalHref(locale, "terms")} target="_blank" rel="noopener noreferrer" className={styles.link}>
                {t("auth.acceptTerms.termsLink")}
              </a>
            ),
            privacy: (
              <a href={legalHref(locale, "privacy")} target="_blank" rel="noopener noreferrer" className={styles.link}>
                {t("auth.acceptTerms.privacyLink")}
              </a>
            ),
          }}
        />
      </span>
    </label>
  );
}
