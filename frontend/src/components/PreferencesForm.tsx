import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { MeasurementSystem, Variability } from "../types";
import type { MealType } from "../constants/mealTypes";
import { authFetch } from "../api.ts";
import { DayLayoutEditor } from "./DayLayoutEditor";
import { useI18n, type TranslationKey } from "../i18n";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import styles from "./Settings.module.css";

export interface PreferencesFormValues {
  country: string;
  language: string;
  variability: Variability;
  measurement_system: MeasurementSystem;
  include_spices: boolean;
  show_pieces: boolean;
  show_nutrition: boolean;
  track_snacks: boolean;
  need_to_use_enabled: boolean;
  waste_tracking_enabled: boolean;
  // [] means "no default set" (the backend clears the column); a populated
  // list is stored verbatim and used as the per-day shape in Phase 3.
  default_day_layout: MealType[];
}

export type PreferenceField = keyof PreferencesFormValues;

interface PreferencesFormProps {
  initialValues: PreferencesFormValues;
  /** First run: every value at once, from a submit button labelled `submitLabel`. */
  onSubmit?: (values: PreferencesFormValues) => void;
  submitLabel?: string;
  loading?: boolean;
  /** Settings: each change as it is made (the changed fields only, and every
   *  value the form now shows). No button. */
  onChange?: (change: Partial<PreferencesFormValues>, values: PreferencesFormValues) => void;
  /** A save's state, shown beside the heading of the group holding `statusAt`. */
  status?: ReactNode;
  statusAt?: PreferenceField | null;
}

/** A whitelist entry: `name` is the canonical English value PATCH stores and
 *  the prompt reads; `code` (ISO 3166-1 / 639-1) only names it for the reader. */
interface WhitelistEntry {
  code: string;
  name: string;
}

// Fetch a canonical whitelist from the backend. Returns [entries, loaded]:
// `loaded` stays false on network failure so the form falls back to
// server-side validation instead of locking the user out.
function useWhitelist(path: string): [WhitelistEntry[], boolean] {
  const [list, setList] = useState<WhitelistEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    Promise.resolve(authFetch(path))
      .then((r) => (r?.ok ? r.json() : null))
      .then((data: { entries?: unknown } | null) => {
        if (Array.isArray(data?.entries)) {
          setList(data.entries as WhitelistEntry[]);
          setLoaded(true);
        }
      })
      .catch(() => { /* keep loaded=false → skip client-side gate */ });
  }, [path]);
  return [list, loaded];
}

interface Option {
  value: string;
  label: string;
}

/**
 * The entries as options named in the UI language ("Česko", "čeština"),
 * sorted the way that language sorts. The value stays the English name.
 * Intl names nothing it has no data for, and throws on a malformed code: both
 * fall back to the English name rather than an empty row.
 */
function localizedOptions(
  entries: WhitelistEntry[],
  type: "region" | "language",
  locale: string,
): Option[] {
  const names = new Intl.DisplayNames([locale], { type, fallback: "none" });
  const label = ({ code, name }: WhitelistEntry): string => {
    try {
      return names.of(code) ?? name;
    } catch {
      return name;
    }
  };
  const collator = new Intl.Collator(locale);
  return entries
    .map((entry) => ({ value: entry.name, label: label(entry) }))
    .sort((a, b) => collator.compare(a.label, b.label));
}

interface WhitelistSelectProps {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  /** Label of a leading "" option, for a field that may stay blank. */
  emptyLabel?: string;
  /** Shown, and the field marked invalid, when set. */
  error?: string;
}

function WhitelistSelect({ label, hint, value, onChange, options, emptyLabel, error }: WhitelistSelectProps) {
  // A value the list lacks (it failed to load, or the value predates it) is
  // still shown as itself: a select would otherwise show its first option
  // while the form keeps, and sends, the other value, and picking that first
  // option would fire no change.
  const known =
    options.some((o) => o.value === value) || (value === "" && emptyLabel !== undefined);
  return (
    <label className={styles.labelled}>
      <span className={styles.strong}>{label}</span>
      <span className={styles.note}>{hint}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error !== undefined}
        className={ui.field}
      >
        {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
        {!known && <option value={value}>{value}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error !== undefined && <span className={styles.error}>{error}</span>}
    </label>
  );
}

/** One field's change, typed by its field. */
function changeOf<K extends PreferenceField>(field: K, value: PreferencesFormValues[K]): Partial<PreferencesFormValues> {
  const change: Partial<PreferencesFormValues> = {};
  change[field] = value;
  return change;
}

type SwitchField =
  | "include_spices"
  | "show_pieces"
  | "track_snacks"
  | "need_to_use_enabled"
  | "waste_tracking_enabled"
  | "show_nutrition";

export function PreferencesForm({
  initialValues,
  onSubmit,
  submitLabel,
  loading,
  onChange,
  status,
  statusAt,
}: PreferencesFormProps) {
  const { t, locale } = useI18n();
  const [values, setValues] = useState(initialValues);
  const update = (change: Partial<PreferencesFormValues>) => {
    const next = { ...values, ...change };
    setValues(next);
    onChange?.(change, next);
  };

  const [countries, countriesLoaded] = useWhitelist("/countries");
  const [languages, languagesLoaded] = useWhitelist("/languages");

  const countryOptions = useMemo(
    () => localizedOptions(countries, "region", locale),
    [countries, locale],
  );
  const languageOptions = useMemo(
    () => localizedOptions(languages, "language", locale),
    [languages, locale],
  );

  // Country is optional (stored NULL when blank). Language is required — the
  // backend column is NOT NULL with a default, and the LLM needs a value.
  // Both selects offer only whitelisted values, so a change can never be an
  // invalid one; these flag a STORED value the list no longer has. Settings
  // sends only the fields that changed, so such a value is never sent along
  // with another change.
  const countryValid =
    !countriesLoaded || values.country === "" || countries.some((c) => c.name === values.country);
  const languageValid =
    !languagesLoaded || languages.some((l) => l.name === values.language);

  const canSubmit = !loading && countryValid && languageValid;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit?.(values);
  };

  // A group's heading. The save state sits beside it while the last change was
  // one of the group's own fields, so it shows next to the control, wherever
  // the page is scrolled. Hidden from the group's name: the live region below
  // announces it.
  const legend = (label: TranslationKey, fields: PreferenceField[]) => (
    <legend className={`${ui.eyebrow} ${styles.legend}`}>
      {t(label)}
      {statusAt && fields.includes(statusAt) && (
        <span aria-hidden="true" className={styles.legendStatus}>
          {status}
        </span>
      )}
    </legend>
  );

  // One switch per on/off preference, grouped as the board groups them.
  const switches = (rows: [SwitchField, TranslationKey, TranslationKey][]) =>
    rows.map(([field, label, hint]) => (
      <label key={field} className={newForm.row}>
        <span className={styles.switchText}>
          <span className={styles.strong}>{t(label)}</span>
          <span className={styles.note}>{t(hint)}</span>
        </span>
        <input
          type="checkbox"
          checked={values[field]}
          onChange={(e) => update(changeOf(field, e.target.checked))}
          className={newForm.switch}
        />
      </label>
    ));

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      {onChange && (
        <p role="status" className={ui.srOnly}>
          {status}
        </p>
      )}
      <fieldset className={styles.fieldset}>
        {legend("prefs.groupRecipes", ["country", "language"])}
        <WhitelistSelect
          label={t("prefs.country")}
          hint={t("prefs.countryHint")}
          value={values.country}
          onChange={(country) => update({ country })}
          options={countryOptions}
          emptyLabel={t("prefs.countryNone")}
          error={countryValid ? undefined : t("prefs.countryInvalid")}
        />
        <WhitelistSelect
          label={t("prefs.language")}
          hint={t("prefs.languageHint")}
          value={values.language}
          onChange={(language) => update({ language })}
          options={languageOptions}
          error={languageValid ? undefined : t("prefs.languageInvalid")}
        />
      </fieldset>

      <fieldset className={styles.fieldset}>
        {legend("prefs.cuisineStyle", ["variability"])}
        <div className={styles.choices}>
          {([
            ["traditional", "prefs.traditional", "prefs.traditionalHint"],
            ["experimental", "prefs.experimental", "prefs.experimentalHint"],
          ] as const).map(([value, label, hint]) => (
            <label key={value} className={styles.choice}>
              <input
                type="radio"
                name="variability"
                value={value}
                checked={values.variability === value}
                onChange={() => update({ variability: value })}
                className={ui.srOnly}
              />
              <span className={styles.choiceTitle}>{t(label)}</span>
              <span className={styles.choiceHint}>{t(hint)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {/* Backend column, prompt variable and PATCH validation for this have
          existed since the first migration; it just had no control, so every
          user sat on the "metric" default. Affects recipe STEPS only; the
          structured ingredient amounts are always grams. */}
      <fieldset className={styles.fieldset}>
        {legend("prefs.units", ["measurement_system"])}
        <div className={styles.choices}>
          {([
            ["metric", "prefs.unitsMetric", "prefs.unitsMetricHint"],
            ["imperial", "prefs.unitsImperial", "prefs.unitsImperialHint"],
            ["none", "prefs.unitsNone", "prefs.unitsNoneHint"],
          ] as const).map(([value, label, hint]) => (
            <label key={value} className={styles.choice}>
              <input
                type="radio"
                name="measurement_system"
                value={value}
                checked={values.measurement_system === value}
                onChange={() => update({ measurement_system: value })}
                className={ui.srOnly}
              />
              <span className={styles.choiceTitle}>{t(label)}</span>
              <span className={styles.choiceHint}>{t(hint)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        {legend("prefs.groupFridge", [
          "include_spices",
          "show_pieces",
          "track_snacks",
          "need_to_use_enabled",
          "waste_tracking_enabled",
        ])}
        <div>
          {switches([
            ["include_spices", "prefs.includeSpices", "prefs.includeSpicesHint"],
            ["show_pieces", "prefs.showPieces", "prefs.showPiecesHint"],
            ["track_snacks", "prefs.trackSnacks", "prefs.trackSnacksHint"],
            ["need_to_use_enabled", "prefs.needToUseEnabled", "prefs.needToUseEnabledHint"],
            ["waste_tracking_enabled", "prefs.wasteTracking", "prefs.wasteTrackingHint"],
          ])}
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        {legend("prefs.groupPlan", ["show_nutrition"])}
        <div>{switches([["show_nutrition", "prefs.showNutrition", "prefs.showNutritionHint"]])}</div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        {legend("prefs.dayLayout", ["default_day_layout"])}
        <p className={styles.note}>{t("prefs.dayLayoutHint")}</p>
        <DayLayoutEditor
          value={values.default_day_layout}
          onChange={(default_day_layout) => update({ default_day_layout })}
          disabled={loading}
          ariaLabel={t("prefs.dayLayout")}
        />
      </fieldset>

      {/* Disabled only for input it cannot send. While a save runs it stays
          focusable (aria-disabled, and handleSubmit ignores it): a disabled
          button loses the focus, which then falls to the page. */}
      {onSubmit && (
        <button
          type="submit"
          disabled={!countryValid || !languageValid}
          aria-disabled={loading || undefined}
          className={`${ui.primary} ${styles.submit}`}
        >
          {loading ? t("prefs.saving") : submitLabel}
        </button>
      )}
    </form>
  );
}
