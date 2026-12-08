import { useI18n } from "../i18n";
import {
  useLocaleStore,
  UI_LOCALES,
  LOCALE_NAMES,
  type Locale,
} from "../store/useLocaleStore";
import ui from "../theme/ui.module.css";
import styles from "./LanguageSwitcher.module.css";

/**
 * UI language picker.
 *
 * ─── Why a <select> and not flags ──────────────────────────────────────────
 * A flag is a COUNTRY, and a country is not a language. English has no flag
 * that is not wrong for most of the people who speak it — picking the US or UK
 * one tells a reader in Ireland, India or Australia that this menu is not for
 * them, and the same trap waits for German (DE/AT/CH) and Portuguese (PT/BR).
 * Flags also carry political weight no settings control should be asserting.
 *
 * The native <select> costs nothing and brings keyboard support, screen-reader
 * announcement, and the platform's own picker on mobile — all of which a
 * custom flag dropdown would have to reimplement. It also stays legible as the
 * list grows past the point where a row of flags fits.
 *
 * Each language is named IN ITSELF ("Čeština", not "Czech"): someone who needs
 * this control is, by definition, the person least able to read the current
 * language.
 *
 * ─── Deliberately dependency-free ──────────────────────────────────────────
 * No auth, no react-query, no profile fetch. It reads and writes one zustand
 * value, so it can be mounted anywhere — including logged-out screens and,
 * later, the static landing page — without dragging providers along.
 */
export function LanguageSwitcher() {
  const { t, locale } = useI18n();
  const setLocale = useLocaleStore((s) => s.setLocale);

  return (
    <label className={styles.wrap}>
      {/* Visually hidden rather than absent: an unlabelled <select> announces
          only its current value, so a screen-reader user hears "English" with
          no indication of what it controls. */}
      <span className={ui.srOnly}>{t("lang.label")}</span>
      <span aria-hidden="true" className={styles.globe}>
        🌐
      </span>
      <select
        value={locale}
        onChange={(e) => setLocale(e.target.value as Locale)}
        className={styles.select}
      >
        {UI_LOCALES.map((code) => (
          <option key={code} value={code}>
            {LOCALE_NAMES[code]}
          </option>
        ))}
      </select>
    </label>
  );
}
