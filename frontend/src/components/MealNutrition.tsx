import { useI18n, type TranslationKey } from "../i18n";
import { Trans } from "../i18n/Trans";
import { formatNumber } from "../i18n/localeFormat";
import { formatISODate } from "../utils/planDates";
import type { Locale } from "../store/useLocaleStore";
import type { DayNutrition, MealNutrition, NutrientValues, SourceAttribution } from "../types";
import styles from "./MealNutrition.module.css";

// The per-meal nutrition chip and its inline panel (docs/nutrition-design.md,
// "What the user sees"). Both render inside MealCard; each sets its own
// background AND colour (MealNutrition.module.css, brand tokens), so neither
// depends on where it lands.
//
// Rounding is display-only (the API sends unrounded values so the maths can be
// redone). An approximate figure rounds to the nearest 10 kcal and 1 g, with
// "<10" / "<1" for a trace. An "at least" figure rounds DOWN, because rounding
// a lower bound up would state a minimum the meal does not reach. The
// provenance table keeps whole kcal, because its job is to let anyone redo the
// sum.

function roundedKcal(kcal: number, locale: Locale, atLeast: boolean): string {
  if (atLeast) return formatNumber(Math.floor(kcal / 10) * 10, locale);
  if (kcal > 0 && kcal < 5) return `<${formatNumber(10, locale)}`;
  return formatNumber(Math.round(kcal / 10) * 10, locale);
}

function roundedGrams(grams: number, locale: Locale, atLeast: boolean): string {
  if (atLeast) return formatNumber(Math.floor(grams), locale);
  if (grams > 0 && grams < 0.5) return `<${formatNumber(1, locale)}`;
  return formatNumber(Math.round(grams), locale);
}


export function NutritionChip({
  figure,
  expanded,
  panelId,
  isMobile,
  onToggle,
}: {
  figure: MealNutrition;
  expanded: boolean;
  panelId: string;
  isMobile: boolean;
  onToggle: () => void;
}) {
  const { t, locale } = useI18n();
  let label = t("nutrition.chipNoData");
  if (figure.per_serving) {
    const kcal = roundedKcal(figure.per_serving.kcal, locale, !figure.complete);
    const key: TranslationKey = figure.complete
      ? isMobile ? "nutrition.chipShort" : "nutrition.chip"
      : isMobile ? "nutrition.chipAtLeastShort" : "nutrition.chipAtLeast";
    label = t(key, { kcal });
  }
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      // Only while open: the panel is not in the DOM otherwise, and a
      // reference to a missing id is an ARIA error.
      aria-controls={expanded ? panelId : undefined}
      className={styles.chip}
    >
      {label}
    </button>
  );
}

/** The chip's box, invisible, held while the figures load so the header row
 *  does not grow (and push the card down) when they arrive. A real disabled
 *  button, so it gets exactly the chip's size, mobile min-height included. */
export function NutritionChipPlaceholder({ isMobile }: { isMobile: boolean }) {
  const { t, locale } = useI18n();
  return (
    <button type="button" disabled tabIndex={-1} aria-hidden="true" className={`${styles.chip} ${styles.hidden}`}>
      {t(isMobile ? "nutrition.chipShort" : "nutrition.chip", { kcal: formatNumber(1000, locale) })}
    </button>
  );
}

// The day header's own look: the date beside it uses the same size and weight.
// No colour of its own: it inherits the header's, like the "Day 1" next to it.
// An inline-block, because nothing between the date and "≈" is a place to
// break: when the line does not fit beside the date (a Czech "Nejméně" day
// just above the phone breakpoint), it moves to its own row as one piece, and
// wraps only at the " · " separators (the keys hold number and unit together
// with no-break spaces).

/** The per-person day total in the day header (design decision 10): one
 *  serving of each meal that day, added up. The server sends it only when
 *  every meal of the day has a figure, and marks it partial when any meal is
 *  an "at least". Descriptive only: no targets, no colours. */
/** `block` drops the gap that sets it beside a date: Today puts it on its own line. */
export function DayNutritionLine({ day, isMobile, block = false }: { day: DayNutrition; isMobile: boolean; block?: boolean }) {
  const { t, locale } = useI18n();
  const values = day.per_person;
  if (!values) return null;
  const atLeast = day.partial;
  const kcal = roundedKcal(values.kcal, locale, atLeast);
  const text = isMobile
    ? t(atLeast ? "nutrition.dayTotalAtLeastShort" : "nutrition.dayTotalShort", { kcal })
    : t(atLeast ? "nutrition.dayTotalAtLeast" : "nutrition.dayTotal", {
        kcal,
        protein: roundedGrams(values.protein, locale, atLeast),
        fat: roundedGrams(values.fat, locale, atLeast),
        carbohydrate: roundedGrams(values.carbohydrate, locale, atLeast),
      });
  return <span className={block ? `${styles.dayLine} ${styles.dayLineBlock}` : styles.dayLine}>{text}</span>;
}

/** The day line's box, invisible, held while the figures load, so the header
 *  does not reflow when they arrive. */
export function DayNutritionPlaceholder({ isMobile, block = false }: { isMobile: boolean; block?: boolean }) {
  const { t, locale } = useI18n();
  const n = formatNumber(100, locale);
  const text = isMobile
    ? t("nutrition.dayTotalShort", { kcal: formatNumber(1000, locale) })
    : t("nutrition.dayTotal", { kcal: formatNumber(1000, locale), protein: n, fat: n, carbohydrate: n });
  const line = block ? `${styles.dayLine} ${styles.dayLineBlock}` : styles.dayLine;
  return <span aria-hidden="true" className={`${line} ${styles.hidden}`}>{text}</span>;
}

// The Open Food Facts attribution (docs/nutrition-design.md, "Open Food Facts
// label rows"). Fixed text, so it lives here and not in the API. ODbL 4.3 asks
// for the notice wherever a figure from it is shown, 4.6 for an offer of the
// rows themselves: the public folder.
const OFF_DATABASE_URL = "https://world.openfoodfacts.org";
const ODBL_URL = "https://opendatacommons.org/licenses/odbl/1-0/";
const USDA_URL = "https://fdc.nal.usda.gov";
const MVT_URL = "https://www.matvaretabellen.no";
const CC_BY_URL = "https://creativecommons.org/licenses/by/4.0";
const OFF_ROWS_URL = "https://github.com/fatheus97/mealbot/tree/main/backend/data/nutrition/off";

function PerServing({ values, complete }: { values: NutrientValues; complete: boolean }) {
  const { t, locale } = useI18n();
  const atLeast = !complete;
  const g = t("editor.grams");
  const macros: [TranslationKey, number][] = [
    ["nutrition.protein", values.protein],
    ["nutrition.fat", values.fat],
    ["nutrition.carbohydrate", values.carbohydrate],
  ];
  return (
    <table className={styles.table}>
      <caption className={styles.caption}>
        {t(complete ? "nutrition.perServing" : "nutrition.perServingAtLeast")}
      </caption>
      <tbody>
        <tr className={styles.row}>
          <th scope="row" className={styles.th}>{t("nutrition.energy")}</th>
          <td className={styles.num}>
            {roundedKcal(values.kcal, locale, atLeast)} {t("nutrition.kcalUnit")}{" "}
            <small className={styles.small}>
              ({roundedKcal(values.kj, locale, atLeast)} {t("nutrition.kjUnit")})
            </small>
          </td>
        </tr>
        {macros.map(([key, grams]) => (
          <tr key={key} className={styles.row}>
            <th scope="row" className={styles.th}>{t(key)}</th>
            <td className={styles.num}>{roundedGrams(grams, locale, atLeast)} {g}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Provenance({ figure }: { figure: MealNutrition }) {
  const { t, tn, locale } = useI18n();
  const rows = figure.ingredients.filter(
    (ing) =>
      (ing.status === "counted" || ing.status === "seasoning") && (ing.alim_code !== null || ing.off_id !== null || ing.usda_id || ing.mvt_id),
  );
  if (rows.length === 0) return null;
  // Closed at first: people come for the serving, and the sum behind it is six
  // columns with the source's own English food names. The source and the notices
  // stay outside, always visible.
  return (
    <details>
      <summary className={styles.summary}>{t("nutrition.provenanceLabel")}</summary>
      {/* Six columns do not fit 375px; the table scrolls inside the panel.
          The recipe card around it sets overflow-wrap: anywhere (the plan list
          once set word-break: break-word), which lets every cell break between
          any two letters, so the table squeezed into the box ("ho/us/ko/vý")
          and never scrolled. normal, for both, breaks only between words.
          The box holds no focusable element, so it takes focus itself:
          Safari does not make a scroller focusable, and without this a
          keyboard user there could not reach the clipped columns. */}
      <div
        role="region"
        aria-label={t("nutrition.provenanceLabel")}
        tabIndex={0}
        className={styles.scroller}
      >
        <table className={styles.wideTable}>
          <thead>
            <tr className={styles.headRow}>
              <th scope="col" className={styles.th}>{t("nutrition.colIngredient")}</th>
              <th scope="col" className={`${styles.th} ${styles.right}`}>{t("nutrition.colGrams")}</th>
              <th scope="col" className={styles.th}>{t("nutrition.colFood")}</th>
              <th scope="col" className={`${styles.th} ${styles.right}`}>{t("nutrition.colPer100")}</th>
              <th scope="col" className={`${styles.th} ${styles.right}`}>{t("nutrition.colDish")}</th>
              <th scope="col" className={styles.th}>{t("nutrition.colConfidence")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((ing, i) => (
              <tr key={i} className={styles.row}>
                <td className={styles.td}>{ing.name}</td>
                {/* A seasoning is a "to taste" placeholder: the recipe gives no
                    amount, so neither does the table, and it adds 0. */}
                <td className={styles.num}>
                  {ing.status === "seasoning"
                    ? t("nutrition.toTaste")
                    : `${roundedGrams(ing.grams, locale, false)} ${t("editor.grams")}`}
                  {/* On a line of its own: the column does not wrap. */}
                  {ing.eaten_grams ? <>{" "}<br />{t("nutrition.withoutBone", { grams: roundedGrams(ing.eaten_grams, locale, false) })}</> : null}
                </td>
                <td className={styles.td}>
                  {ing.source_name} ({ing.alim_code ?? ing.off_id ?? (ing.usda_id ?? ing.mvt_id)?.replace("usda:", "USDA ").replace("mvt:", "Matvaretabellen ")}){ing.matched_by_ai && "*"}
                </td>
                <td className={styles.num}>{ing.per_100g ? formatNumber(ing.per_100g.kcal, locale) : ""}</td>
                <td className={styles.num}>{ing.contribution ? formatNumber(ing.contribution.kcal, locale) : ""}</td>
                {/* Ciqual's own letter, or for a label median the number of
                    products behind it: a letter derived from counts would read
                    as Ciqual's rating. The other two give no such rating. */}
                <td className={styles.td}>
                  {ing.label_products !== null ? tn("nutrition.labelMedian", ing.label_products) : ing.usda_id ? "USDA" : ing.mvt_id ? "Matvaretabellen" : ing.confidence}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Outside the scroll box: anything that pops out of it (an InfoHint
          bubble) is clipped, since overflow-x:auto makes overflow-y auto too.
          Each hint explains a kind of row the table lists. */}
      {rows.some((ing) => ing.alim_code !== null) && <p className={styles.muted}>{t("nutrition.confidenceHint")}</p>}
      {rows.some((ing) => ing.off_id !== null) && <p className={styles.muted}>{t("nutrition.labelMedianHint")}</p>}
      {rows.some((ing) => ing.matched_by_ai) && <p className={styles.muted}>{t("nutrition.matchedByAiHint")}</p>}
    </details>
  );
}

const externalLink = (href: string, text: string) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className={styles.link}>
    {text}
  </a>
);

/** The ODbL 4.3 notice and the 4.6 offer of the rows. Visible text, never only
 *  inside a hint, on every surface that shows an Open Food Facts value. The
 *  two names are proper names, so they stay untranslated. */
function OffNotice() {
  const { t } = useI18n();
  return (
    <p className={`${styles.muted} ${styles.last}`}>
      <Trans
        k="nutrition.offNotice"
        nodes={{
          off: externalLink(OFF_DATABASE_URL, "Open Food Facts"),
          odbl: externalLink(ODBL_URL, "Open Database License (ODbL)"),
        }}
      />{" "}
      <Trans
        k="nutrition.offRows"
        nodes={{ folder: externalLink(OFF_ROWS_URL, t("nutrition.offRows.folderLink")) }}
      />
    </p>
  );
}

/** The USDA asks to be named as the source; its name stays untranslated. */
function UsdaNotice() {
  return (
    <p className={`${styles.muted} ${styles.last}`}>
      <Trans k="nutrition.usdaNotice" nodes={{ usda: externalLink(USDA_URL, "FoodData Central (USDA)") }} />
    </p>
  );
}

/** CC BY 4.0 asks for the name, the licence and whether anything was changed. */
function MvtNotice() {
  return (
    <p className={`${styles.muted} ${styles.last}`}>
      <Trans
        k="nutrition.mvtNotice"
        nodes={{
          mvt: externalLink(MVT_URL, "Matvaretabellen 2026"),
          licence: externalLink(CC_BY_URL, "CC BY 4.0"),
        }}
      />
    </p>
  );
}

export function NutritionPanel({
  id,
  figure,
  source,
}: {
  id: string;
  figure: MealNutrition;
  source: SourceAttribution;
}) {
  const { t, tn } = useI18n();
  const usesOff = figure.sources.includes("off");
  const notCounted = figure.ingredients
    .filter((ing) => ing.status === "not_counted" && ing.reason !== null)
    .map((ing) => `${ing.name} (${t(`nutritionReason.${ing.reason}` as TranslationKey)})`);
  return (
    <div id={id} className={styles.panel}>
      {figure.per_serving ? (
        <>
          <PerServing values={figure.per_serving} complete={figure.complete} />
          <p className={styles.muted}>
            {figure.by_age ? t("nutrition.servingByAge") : `${tn("nutrition.servings", figure.servings)} ${t("nutrition.servingNote")}`}
          </p>
        </>
      ) : (
        <p className={styles.plain}>{t("nutrition.notEnoughData")}</p>
      )}
      {figure.leftover_of && <p className={styles.muted}>{t("nutrition.leftoverNote")}</p>}
      {notCounted.length > 0 && (
        <p className={styles.plain}>{t("nutrition.notCounted", { names: notCounted.join(", ") })}</p>
      )}
      <Provenance figure={figure} />
      <p className={styles.muted}>
        {t("nutrition.captionCalculated")} {usesOff && `${t("nutrition.captionLabels")} `}
        {t("nutrition.captionRealValues")} {t("nutrition.captionNotAdvice")}
      </p>
      {/* Rendered here, inside the panel, so no surface can show a figure
          without its attribution (Etalab 2.0: grantor and update date; ODbL
          4.3 for a label median). `sources` is set even below the coverage
          floor, where provenance still lists per-100 g values, and a leftover
          copies its source dish's. */}
      <SourceLine source={source} />
      {usesOff && <OffNotice />}
      {figure.sources.includes("usda") && <UsdaNotice />}
      {figure.sources.includes("mvt") && <MvtNotice />}
    </div>
  );
}

function SourceLine({ source }: { source: SourceAttribution }) {
  const { locale } = useI18n();
  return (
    <p className={`${styles.muted} ${styles.last}`}>
      <Trans
        k="nutrition.source"
        nodes={{
          source: (
            <a href={`https://doi.org/${source.doi}`} target="_blank" rel="noopener noreferrer" className={styles.link}>
              {source.name} ({source.publisher})
            </a>
          ),
        }}
        vars={{ date: formatISODate(source.published, locale) }}
      />
    </p>
  );
}

/** The plan's own source line (docs/nutrition-design.md, "Open Food Facts
 *  label rows", OFF 1). A chip and a day total show figures with no room for
 *  an attribution, and a panel carries it only while open, so the end of the
 *  plan carries it once while any meal has a figure, with the Open Food Facts
 *  notice when any meal used a label median (OFF 3), and the American and the
 *  Norwegian one the same way. It sets the panel's own
 *  surface and colour, like the panel, so it does not depend on the plan
 *  block it lands in. */
export function NutritionSources({ days, source }: { days: DayNutrition[]; source: SourceAttribution }) {
  const { t } = useI18n();
  const meals = days.flatMap((day) => day.meals);
  if (!meals.some((meal) => meal.per_serving !== null)) return null;
  return (
    <div className={`${styles.panel} ${styles.sources}`}>
      <p className={`${styles.muted} ${styles.first}`}>{t("nutrition.captionNotAdvice")}</p>
      <SourceLine source={source} />
      {meals.some((meal) => meal.sources.includes("off")) && <OffNotice />}
      {meals.some((meal) => meal.sources.includes("usda")) && <UsdaNotice />}
      {meals.some((meal) => meal.sources.includes("mvt")) && <MvtNotice />}
    </div>
  );
}
