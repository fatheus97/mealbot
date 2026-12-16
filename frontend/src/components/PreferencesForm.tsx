import { useEffect, useMemo, useState } from "react";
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

interface PreferencesFormProps {
  initialValues: PreferencesFormValues;
  onSubmit: (values: PreferencesFormValues) => void;
  /** Any edit, including the day layout's buttons, which fire no change event. */
  onEdit?: () => void;
  submitLabel: string;
  loading?: boolean;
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

export function PreferencesForm({ initialValues, onSubmit, onEdit, submitLabel, loading }: PreferencesFormProps) {
  const { t, locale } = useI18n();
  const [country, setCountry] = useState(initialValues.country);
  const [language, setLanguage] = useState(initialValues.language);
  const [variability, setVariability] = useState<Variability>(initialValues.variability);
  const [measurementSystem, setMeasurementSystem] = useState<MeasurementSystem>(
    initialValues.measurement_system,
  );
  const [includeSpices, setIncludeSpices] = useState(initialValues.include_spices);
  const [showPieces, setShowPieces] = useState(initialValues.show_pieces);
  const [showNutrition, setShowNutrition] = useState(initialValues.show_nutrition);
  const [trackSnacks, setTrackSnacks] = useState(initialValues.track_snacks);
  const [needToUseEnabled, setNeedToUseEnabled] = useState(initialValues.need_to_use_enabled);
  const [wasteTrackingEnabled, setWasteTrackingEnabled] = useState(
    initialValues.waste_tracking_enabled,
  );
  const [defaultDayLayout, setDefaultDayLayout] = useState<MealType[]>(
    initialValues.default_day_layout,
  );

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
  const countryValid =
    !countriesLoaded || country === "" || countries.some((c) => c.name === country);
  const languageValid =
    !languagesLoaded || languages.some((l) => l.name === language);

  const canSubmit = !loading && countryValid && languageValid;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({
      country,
      language,
      variability,
      measurement_system: measurementSystem,
      include_spices: includeSpices,
      show_pieces: showPieces,
      show_nutrition: showNutrition,
      track_snacks: trackSnacks,
      need_to_use_enabled: needToUseEnabled,
      waste_tracking_enabled: wasteTrackingEnabled,
      default_day_layout: defaultDayLayout,
    });
  };

  // One switch per on/off preference, grouped as the board groups them.
  const switches = (
    rows: [string, boolean, (on: boolean) => void, TranslationKey, TranslationKey][],
  ) =>
    rows.map(([id, checked, set, label, hint]) => (
      <label key={id} className={newForm.row}>
        <span className={styles.switchText}>
          <span className={styles.strong}>{t(label)}</span>
          <span className={styles.note}>{t(hint)}</span>
        </span>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => set(e.target.checked)}
          className={newForm.switch}
        />
      </label>
    ));

  return (
    <form onSubmit={handleSubmit} onChange={onEdit} className={styles.form}>
      <fieldset className={styles.fieldset}>
        <legend className={`${ui.eyebrow} ${styles.legend}`}>{t("prefs.groupRecipes")}</legend>
        <WhitelistSelect
          label={t("prefs.country")}
          hint={t("prefs.countryHint")}
          value={country}
          onChange={setCountry}
          options={countryOptions}
          emptyLabel={t("prefs.countryNone")}
          error={countryValid ? undefined : t("prefs.countryInvalid")}
        />
        <WhitelistSelect
          label={t("prefs.language")}
          hint={t("prefs.languageHint")}
          value={language}
          onChange={setLanguage}
          options={languageOptions}
          error={languageValid ? undefined : t("prefs.languageInvalid")}
        />
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend className={`${ui.eyebrow} ${styles.legend}`}>{t("prefs.cuisineStyle")}</legend>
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
                checked={variability === value}
                onChange={() => setVariability(value)}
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
        <legend className={`${ui.eyebrow} ${styles.legend}`}>{t("prefs.units")}</legend>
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
                checked={measurementSystem === value}
                onChange={() => setMeasurementSystem(value)}
                className={ui.srOnly}
              />
              <span className={styles.choiceTitle}>{t(label)}</span>
              <span className={styles.choiceHint}>{t(hint)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend className={`${ui.eyebrow} ${styles.legend}`}>{t("prefs.groupFridge")}</legend>
        <div>
          {switches([
            ["spices", includeSpices, setIncludeSpices, "prefs.includeSpices", "prefs.includeSpicesHint"],
            ["pieces", showPieces, setShowPieces, "prefs.showPieces", "prefs.showPiecesHint"],
            ["snacks", trackSnacks, setTrackSnacks, "prefs.trackSnacks", "prefs.trackSnacksHint"],
            ["soon", needToUseEnabled, setNeedToUseEnabled, "prefs.needToUseEnabled", "prefs.needToUseEnabledHint"],
            ["waste", wasteTrackingEnabled, setWasteTrackingEnabled, "prefs.wasteTracking", "prefs.wasteTrackingHint"],
          ])}
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend className={`${ui.eyebrow} ${styles.legend}`}>{t("prefs.groupPlan")}</legend>
        <div>
          {switches([
            ["nutrition", showNutrition, setShowNutrition, "prefs.showNutrition", "prefs.showNutritionHint"],
          ])}
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend className={`${ui.eyebrow} ${styles.legend}`}>{t("prefs.dayLayout")}</legend>
        <p className={styles.note}>{t("prefs.dayLayoutHint")}</p>
        <DayLayoutEditor
          value={defaultDayLayout}
          onChange={(next) => {
            setDefaultDayLayout(next);
            onEdit?.();
          }}
          disabled={loading}
          ariaLabel={t("prefs.dayLayout")}
        />
      </fieldset>

      {/* Disabled only for input it cannot send. While a save runs it stays
          focusable (aria-disabled, and handleSubmit ignores it): a disabled
          button loses the focus, which then falls to the page. */}
      <button
        type="submit"
        disabled={!countryValid || !languageValid}
        aria-disabled={loading || undefined}
        className={`${ui.primary} ${styles.submit}`}
      >
        {loading ? t("prefs.saving") : submitLabel}
      </button>
    </form>
  );
}
