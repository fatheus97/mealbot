import { useMemo, useState, type ReactNode } from "react";
import type { MeasurementSystem, Tastes, Variability } from "../types";
import type { MealType } from "../constants/mealTypes";
import { useCountries, type Country } from "../hooks/useServerState";
import { DayLayoutEditor } from "./DayLayoutEditor";
import { QuickPicker, TastePicker } from "./Tastes";
import { weekdayLabels } from "../utils/planDates";
import { NO_QUICK, QUICK_MEALS, TASTE_FIELDS, quickOrNull } from "../utils/tastes";
import { useI18n, type TranslationKey } from "../i18n";
import { countryNamer } from "../i18n/localeFormat";
import type { Locale } from "../store/useLocaleStore";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import styles from "./Settings.module.css";

export interface PreferencesFormValues {
  country: string;
  variability: Variability;
  measurement_system: MeasurementSystem;
  include_spices: boolean;
  show_pieces: boolean;
  track_snacks: boolean;
  need_to_use_enabled: boolean;
  waste_tracking_enabled: boolean;
  // [] means "no default set" (the backend clears the column); a populated
  // list is stored verbatim and used as the per-day shape in Phase 3.
  default_day_layout: MealType[];
  // Nothing in any of the lists clears the column.
  tastes: Tastes;
}

export type PreferenceField = keyof PreferencesFormValues;

interface PreferencesFormProps {
  initialValues: PreferencesFormValues;
  /** Each change as it is made (the changed fields only, and every value the
   *  form now shows). No button: Settings saves every change. */
  onChange: (change: Partial<PreferencesFormValues>, values: PreferencesFormValues) => void;
  /** A save's state, shown beside the heading of the group holding `statusAt`. */
  status?: ReactNode;
  statusAt?: PreferenceField | null;
}

interface Option {
  value: string;
  label: string;
}

/** The countries as options named in the UI language, sorted the way that
 *  language sorts. The value stays the English name. */
function localizedOptions(countries: Country[], locale: Locale): Option[] {
  const label = countryNamer(locale);
  const collator = new Intl.Collator(locale);
  return countries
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

// One empty list, so the memo below sees the same one until the list loads.
const NONE: Country[] = [];

type SwitchField =
  | "include_spices"
  | "show_pieces"
  | "track_snacks"
  | "need_to_use_enabled"
  | "waste_tracking_enabled";

export function PreferencesForm({
  initialValues,
  onChange,
  status,
  statusAt,
}: PreferencesFormProps) {
  const { t, locale } = useI18n();
  const [values, setValues] = useState(initialValues);
  const quick = values.tastes.quick ?? NO_QUICK;
  const weekdays = weekdayLabels(locale, "short", 1);
  const update = (change: Partial<PreferencesFormValues>) => {
    const next = { ...values, ...change };
    setValues(next);
    onChange(change, next);
  };

  // Not loaded (or failed): no client-side check, the server's validation is
  // all there is, so a failed list never locks the user out.
  const { data: countries = NONE, isSuccess: countriesLoaded } = useCountries();

  const countryOptions = useMemo(
    () => localizedOptions(countries, locale),
    [countries, locale],
  );

  // Optional (stored NULL when blank). The select offers only whitelisted
  // values, so a change can never be an invalid one; this flags a STORED value
  // the list no longer has. Settings sends only the fields that changed, so
  // such a value is never sent along with another change.
  const countryValid =
    !countriesLoaded || values.country === "" || countries.some((c) => c.name === values.country);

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
    <form onSubmit={(e) => e.preventDefault()} className={styles.form}>
      <p role="status" className={ui.srOnly}>
        {status}
      </p>
      <fieldset className={styles.fieldset}>
        {legend("prefs.groupRecipes", ["country"])}
        <WhitelistSelect
          label={t("prefs.country")}
          hint={t("prefs.countryHint")}
          value={values.country}
          onChange={(country) => update({ country })}
          options={countryOptions}
          emptyLabel={t("prefs.countryNone")}
          error={countryValid ? undefined : t("prefs.countryInvalid")}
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

      <fieldset className={styles.fieldset}>
        {legend("prefs.tastes", ["tastes"])}
        <p className={styles.note}>{t("prefs.tastesHint")}</p>
        <div>
          {TASTE_FIELDS.map((field) => (
            // Closed: four open lists would push every other setting off a phone.
            <details key={field} className={styles.tastes}>
              <summary>
                <span className={styles.strong}>{t(`tastes.${field}.title`)}</span>{" "}
                <span className={styles.note}>{values.tastes[field].join(", ") || t("tastes.none")}</span>
              </summary>
              <TastePicker
                field={field}
                value={values.tastes[field]}
                onChange={(list) => update({ tastes: { ...values.tastes, [field]: list } })}
                label={t(`tastes.${field}.title`)}
              />
            </details>
          ))}
          <details className={styles.tastes}>
            <summary>
              <span className={styles.strong}>{t("tastes.quick.title")}</span>{" "}
              <span className={styles.note}>
                {QUICK_MEALS.filter((meal) => quick[meal].length).map((meal) => (
                  `${t(`tastes.quick.${meal}`)}: ${quick[meal].map((day) => weekdays[day - 1]).join(", ")}`
                )).join("; ") || t("tastes.none")}
              </span>
            </summary>
            <p className={styles.note}>{t("tastes.quick.lead")}</p>
            <QuickPicker value={quick} onChange={(next) => update({ tastes: { ...values.tastes, quick: quickOrNull(next) } })} />
          </details>
        </div>
        <p className={styles.note}>{t("tastes.dietsElsewhere")}</p>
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
        {legend("prefs.dayLayout", ["default_day_layout"])}
        <p className={styles.note}>{t("prefs.dayLayoutHint")}</p>
        <DayLayoutEditor
          value={values.default_day_layout}
          onChange={(default_day_layout) => update({ default_day_layout })}
          ariaLabel={t("prefs.dayLayout")}
        />
      </fieldset>
    </form>
  );
}
