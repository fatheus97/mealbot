import { useId, useState } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { TermsVersionStaleError } from "../../api";
import { useI18n } from "../../i18n";
import { Trans } from "../../i18n/Trans";
import { legalHref } from "../../i18n/localeFormat";
import ui from "../../theme/ui.module.css";
import styles from "./TermsUpdateBanner.module.css";

/**
 * "We've changed our Privacy Policy and Terms" for a user who has not accepted
 * the latest MATERIAL change (`terms_update` on the profile, server-computed).
 *
 * Non-dismissable on purpose: no close button, it stays until "I agree", and the
 * server records that click (its clock, its version). But it is a BANNER, not a
 * blocking modal. The remedy the Terms offer for disagreeing is to cancel or
 * delete the account, and both live behind UI a modal would cover. Making
 * someone agree before they can reach the exit is the dark pattern this avoids.
 *
 * The summary is server text (app.core.legal.CHANGE_SUMMARY, shared with the
 * notice email), shown in the UI locale with English as the fallback.
 *
 * The neutral banner skin on a block of text: token colours, so it follows
 * light and dark.
 *
 * `open` says whether this screen shows the whole text. On a phone it is most
 * of the page, so every screen but Today starts with the headline alone, one
 * tap from the rest. The headline itself never goes away before "I agree".
 */
export function TermsUpdateBanner({ open }: { open: boolean }) {
  const { userId, termsUpdate, acceptTerms } = useAuth();
  const { t, locale } = useI18n();
  const titleId = useId();
  const [state, setState] = useState<"idle" | "saving" | "failed" | "stale">("idle");

  if (!userId || !termsUpdate) return null;
  const summary = termsUpdate.summary[locale] ?? termsUpdate.summary.en;

  async function agree(version: string): Promise<void> {
    setState("saving");
    try {
      // On success the profile comes back with terms_update null and this
      // component unmounts, so there is no "done" state to set.
      await acceptTerms(version);
    } catch (err) {
      setState(err instanceof TermsVersionStaleError ? "stale" : "failed");
    }
  }

  return (
    <section aria-labelledby={titleId} className={`${styles.banner} ${ui.bannerPlain}`}>
      {/* The key: each screen starts its own way, whatever was folded on the last. */}
      <details key={String(open)} open={open}>
        <summary id={titleId} className={styles.title}>
          {t("termsUpdate.title")}
        </summary>
        {summary && <p className={styles.para}>{summary}</p>}
        <p className={styles.para}>
          <Trans
            k="termsUpdate.readFull"
            nodes={{
              privacy: (
                <a href={legalHref(locale, "privacy")} target="_blank" rel="noopener noreferrer" className={styles.link}>
                  {t("termsUpdate.readFull.privacy")}
                </a>
              ),
              terms: (
                <a href={legalHref(locale, "terms")} target="_blank" rel="noopener noreferrer" className={styles.link}>
                  {t("termsUpdate.readFull.terms")}
                </a>
              ),
            }}
          />
        </p>
        <p className={styles.para}>
          {t("termsUpdate.continuing")} {t("termsUpdate.disagree")}
        </p>
        <button
          type="button"
          onClick={() => void agree(termsUpdate.version)}
          disabled={state === "saving"}
          className={ui.primary}
        >
          {state === "saving" ? t("termsUpdate.saving") : t("termsUpdate.agree")}
        </button>
        {(state === "failed" || state === "stale") && (
          <span role="alert" className={styles.error}>
            {state === "stale" ? t("termsUpdate.stale") : t("termsUpdate.failed")}
          </span>
        )}
      </details>
    </section>
  );
}
