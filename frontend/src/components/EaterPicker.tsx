import { useAuth } from "../contexts/AuthContext";
import { isAllergen, isDiet } from "../constants/dietary";
import { isBaby, isSmallChild, isTooYoung, type Eater, type EaterChoice } from "../hooks/useEaterChoice";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { useI18n, type I18n } from "../i18n";
import { openSettings } from "../navigation/view";
import type { DietaryProfile } from "../types";
import { InfoHint } from "./InfoHint";
import newForm from "./NewForm.module.css";
import styles from "./EaterPicker.module.css";

/** What the people given must avoid, as the app names it, each thing once. */
function savedAbout(eaters: Eater[], t: I18n["t"]) {
  const union = (field: (p: DietaryProfile) => string[]) => [
    ...new Set(eaters.flatMap((e) => (e.profile ? field(e.profile) : []))),
  ];
  const diets = union((p) => p.diet_types).filter(isDiet);
  return {
    babyFood: diets.includes("baby_food"),
    diets: diets.map((d) => t(`diet.${d}` as const)),
    allergens: union((p) => p.allergens).filter(isAllergen).map((a) => t(`allergen.${a}` as const)),
    avoid: union((p) => p.avoid_ingredients),
  };
}

/**
 * Who a plan or a Cook Now recipe is cooked for: the household's members and the
 * people saved without an account (docs/who-we-cook-for.md), and the union of
 * what they must avoid, shown before Generate. Renders nothing while you cook
 * only for yourself, or while households are off: those plans keep only the
 * typed fields.
 *
 * Somebody whose data may not be used comes without it (the server will not use
 * it), so the summary leaves them out and a note names them instead, as it
 * names somebody nobody has said anything about: the server refuses the plan.
 * Where it is your consent that is missing, the form's consent box covers it.
 *
 * Its look is EaterPicker.module.css, token colours only.
 *
 * The people, the summary and the notes are other people's data:
 * FEEDBACK_PRIVATE keeps them out of a feedback report's picture and pointing.
 */
export function EaterPicker({
  choice,
  purpose = "cook",
}: {
  choice: EaterChoice;
  /** "repeat": above the plan list, where nothing is picked below and the
   *  copy is checked against the union rather than cooked from it. */
  purpose?: "cook" | "repeat";
}) {
  const { t } = useI18n();
  const { all, toggle } = choice;
  if (all.length === 0) return null;

  const ticked = all.filter((e) => e.ticked);
  // Someone always stays ticked: "cooking for nobody" is never what an
  // unticking click meant, and it would be checked against nobody's allergies.
  const lastOne = ticked.length === 1 ? ticked[0].key : null;
  const { diets, allergens, avoid, babyFood } = savedAbout(ticked, t);
  const stopped = ticked.filter((e) => e.stops !== null);
  const nothing = diets.length === 0 && allergens.length === 0 && avoid.length === 0;
  const baby = babyFood || ticked.some(isBaby);

  const noteAbout = (e: Eater): string | null => {
    if (isTooYoung(e)) return t("eaters.tooYoung", { name: e.name });
    if (!e.ticked) return isBaby(e) ? t(purpose === "repeat" ? "eaters.babyRepeat" : "eaters.baby", { name: e.name }) : null;
    if (e.stops === "unknown") return t("eaters.unknown", { name: e.name });
    if (e.stops === "yours") return e.isYou ? t("eaters.needsYourConsent") : t("eaters.needsYourConsentFor", { name: e.name });
    if (e.stops === "others") return e.isPerson ? t("eaters.needsConsentFor", { name: e.name }) : t("eaters.needsConsent", { email: e.name });
    return null;
  };

  return (
    <fieldset className={styles.picker}>
      <legend className={styles.legend}>
        {t(purpose === "repeat" ? "eaters.titleRepeat" : "eaters.title")}
        <InfoHint
          label={t("eaters.hintLabel")}
          text={t(purpose === "repeat" ? "eaters.hintRepeat" : "eaters.hint")}
        />
      </legend>
      <div {...FEEDBACK_PRIVATE} className={styles.members}>
        {all.map((eater) => (
          <label key={eater.key} className={styles.member}>
            <input
              type="checkbox"
              className={styles.box}
              checked={eater.ticked}
              disabled={eater.key === lastOne || isTooYoung(eater)}
              onChange={() => toggle(eater)}
            />
            {eater.isYou ? t("eaters.you", { email: eater.name }) : eater.name}
          </label>
        ))}
      </div>
      <div {...FEEDBACK_PRIVATE} className={styles.summary}>
        {nothing ? (
          // Not while someone ticked has data the notes below name: that would
          // say they have nothing saved.
          stopped.length === 0 && <p className={styles.line}>{t("eaters.summaryNone")}</p>
        ) : (
          <>
            <p className={styles.line}>{t(purpose === "repeat" ? "eaters.summaryTitleRepeat" : "eaters.summaryTitle")}</p>
            {diets.length > 0 && <p className={styles.line}>{t("eaters.summaryDiets", { list: diets.join(", ") })}</p>}
            {allergens.length > 0 && <p className={styles.line}>{t("eaters.summaryAllergies", { list: allergens.join(", ") })}</p>}
            {avoid.length > 0 && <p className={styles.line}>{t("eaters.summaryAvoid", { list: avoid.join(", ") })}</p>}
          </>
        )}
        {baby && <p className={styles.line}>{t("eaters.babyFood")}</p>}
        {!baby && ticked.some(isSmallChild) && <p className={styles.line}>{t("eaters.smallChild")}</p>}
      </div>
      {all.map((eater) => {
        const note = noteAbout(eater);
        return note && (
          <p key={eater.key} role="note" {...FEEDBACK_PRIVATE} className={styles.note}>
            {note}
          </p>
        );
      })}
    </fieldset>
  );
}

/** The picker in a form, and the way to the people without an account, who are
 *  saved in Settings. */
export function WhoEats({ choice }: { choice: EaterChoice }) {
  const { peopleEnabled } = useAuth();
  const { t } = useI18n();
  if (choice.all.length === 0 && !peopleEnabled) return null;
  return (
    <div className={newForm.block}>
      <EaterPicker choice={choice} />
      {peopleEnabled && (
        <button type="button" className={`${newForm.link} ${styles.toPeople}`} onClick={() => openSettings("household")}>
          {t("eaters.people")}
        </button>
      )}
    </div>
  );
}

/** Beside Generate: who is left out although it would change the food. The
 *  device keeps an untick, and one meant for an evening must not go unseen. */
export function NotCookedFor({ choice }: { choice: EaterChoice }) {
  const { t } = useI18n();
  const missed = choice.all.filter((e) => !e.ticked).flatMap((e) => {
    const { diets, allergens, avoid } = savedAbout([e], t);
    const what = [...allergens, ...diets, ...avoid];
    if (what.length > 0) return [`${e.name} (${what.join(", ")})`];
    return e.stops === "yours" || e.stops === "others" || isSmallChild(e) ? [e.name] : [];
  });
  if (missed.length === 0) return null;
  return (
    <p {...FEEDBACK_PRIVATE} className={newForm.note}>
      {t("eaters.notCookedFor", { list: missed.join("; ") })}
    </p>
  );
}
