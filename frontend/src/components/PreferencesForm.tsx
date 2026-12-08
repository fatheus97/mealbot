import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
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

// Fetch a canonical whitelist from the backend. Returns [list, loaded]:
// `loaded` stays false on network failure so the form falls back to
// server-side validation instead of locking the user out.
function useWhitelist(path: string, key: string): [string[], boolean] {
  const [list, setList] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    Promise.resolve(authFetch(path))
      .then((r) => (r?.ok ? r.json() : null))
      .then((data: Record<string, unknown> | null) => {
        const entries = data?.[key];
        if (Array.isArray(entries)) {
          setList(entries as string[]);
          setLoaded(true);
        }
      })
      .catch(() => { /* keep loaded=false → skip client-side gate */ });
  }, [path, key]);
  return [list, loaded];
}

// Tab/Enter → complete the input to the first case-insensitive prefix match
// from `list`. If the current value is already a canonical entry or nothing
// matches, leave the default behaviour alone (Enter may submit, Tab may move
// focus). Also canonicalizes case: typing "italy" + Tab → "Italy".
function completeOnKey(
  list: string[],
  value: string,
  setValue: (v: string) => void,
): (e: KeyboardEvent<HTMLInputElement>) => void {
  return (e) => {
    if (e.key !== "Tab" && e.key !== "Enter") return;
    const raw = value.trim();
    if (!raw) return;
    if (list.includes(raw)) return; // already canonical
    const lower = raw.toLowerCase();
    const match = list.find((item) => item.toLowerCase().startsWith(lower));
    if (!match) return;
    e.preventDefault();
    setValue(match);
  };
}

export function PreferencesForm({ initialValues, onSubmit, onEdit, submitLabel, loading }: PreferencesFormProps) {
  const { t } = useI18n();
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

  const [countries, countriesLoaded] = useWhitelist("/countries", "countries");
  const [languages, languagesLoaded] = useWhitelist("/languages", "languages");

  const countrySet = useMemo(() => new Set(countries), [countries]);
  const languageSet = useMemo(() => new Set(languages), [languages]);

  // Country is optional (stored NULL when blank). Language is required — the
  // backend column is NOT NULL with a default, and the LLM needs a value.
  const countryValid =
    !countriesLoaded || country.trim() === "" || countrySet.has(country.trim());
  const languageValid =
    !languagesLoaded || (language.trim() !== "" && languageSet.has(language.trim()));

  const canSubmit = !loading && countryValid && languageValid;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({
      country: country.trim(),
      language: language.trim(),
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
        <label className={styles.labelled}>
          <span className={styles.strong}>{t("prefs.country")}</span>
          <span className={styles.note}>{t("prefs.countryHint")}</span>
          <input
            list="country-list"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            onKeyDown={completeOnKey(countries, country, setCountry)}
            placeholder={t("prefs.countryPlaceholder")}
            aria-invalid={!countryValid}
            className={styles.field}
          />
          <datalist id="country-list">
            {countries.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          {!countryValid && <span className={styles.error}>{t("prefs.countryInvalid")}</span>}
        </label>

        <label className={styles.labelled}>
          <span className={styles.strong}>{t("prefs.language")}</span>
          <span className={styles.note}>{t("prefs.languageHint")}</span>
          <input
            list="language-list"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            onKeyDown={completeOnKey(languages, language, setLanguage)}
            placeholder={t("prefs.languagePlaceholder")}
            aria-invalid={!languageValid}
            className={styles.field}
          />
          <datalist id="language-list">
            {languages.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
          {!languageValid && <span className={styles.error}>{t("prefs.languageInvalid")}</span>}
        </label>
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
