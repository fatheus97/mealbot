import { useAuth } from "../contexts/AuthContext";
import { ALLERGENS, DIET_TYPES, type Allergen, type DietType } from "../constants/dietary";
import type { EaterChoice } from "../hooks/useEaterChoice";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { useI18n } from "../i18n";
import type { HouseholdMember } from "../types";
import { InfoHint } from "./InfoHint";
import styles from "./EaterPicker.module.css";

const isDiet = (d: string): d is DietType => (DIET_TYPES as readonly string[]).includes(d);
const isAllergen = (a: string): a is Allergen => (ALLERGENS as readonly string[]).includes(a);

/**
 * Who a plan or a Cook Now recipe is cooked for, in a shared household, and
 * the union of their saved diets, allergies and ingredients to avoid, shown
 * before Generate (docs/household-design.md, "Diets, allergies and consent").
 * Renders nothing for someone alone in their household, or while households
 * are off: their plans keep today's behaviour, only the typed fields.
 *
 * A member whose consent is not current comes without their profile (the
 * server will not use it), so the summary leaves them out and a note names
 * them instead; for you, the form's consent box covers it.
 *
 * Its look is EaterPicker.module.css, token colours only.
 *
 * The members, the summary and the consent notes are other people's data:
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
  const { userId } = useAuth();
  const { t } = useI18n();
  const { members, eaters, pick } = choice;
  if (members.length < 2) return null;

  const ticked = members.filter((m) => eaters === null || eaters.includes(m.id));
  // Someone always stays ticked: an empty selection would send `eaters: []`,
  // a plan checked against nobody's saved allergies, and "cooking for nobody"
  // is never what an unticking click meant.
  const lastOne = ticked.length === 1 ? ticked[0].id : null;
  const toggle = (id: number) => {
    if (id === lastOne) return;
    const current = eaters ?? members.map((m) => m.id);
    pick(current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
  };

  const union = (field: (m: HouseholdMember) => string[]) => [
    ...new Set(ticked.flatMap((m) => (m.profile ? field(m) : []))),
  ];
  const diets = union((m) => m.profile?.diet_types ?? []).filter(isDiet);
  const allergens = union((m) => m.profile?.allergens ?? []).filter(isAllergen);
  const avoid = union((m) => m.profile?.avoid_ingredients ?? []);
  const flagged = ticked.filter((m) => m.needs_consent);
  const others = flagged.filter((m) => m.id !== userId);
  const nothing = diets.length === 0 && allergens.length === 0 && avoid.length === 0;

  return (
    <fieldset className={styles.picker}>
      <legend className={styles.legend}>
        {t("eaters.title")}
        <InfoHint
          label={t("eaters.hintLabel")}
          text={t(purpose === "repeat" ? "eaters.hintRepeat" : "eaters.hint")}
        />
      </legend>
      <div {...FEEDBACK_PRIVATE} className={styles.members}>
        {members.map((member) => (
          <label key={member.id} className={styles.member}>
            <input
              type="checkbox"
              className={styles.box}
              checked={eaters === null || eaters.includes(member.id)}
              disabled={member.id === lastOne}
              onChange={() => toggle(member.id)}
            />
            {member.id === userId ? t("eaters.you", { email: member.email }) : member.email}
          </label>
        ))}
      </div>
      <div {...FEEDBACK_PRIVATE} className={styles.summary}>
        {nothing ? (
          // Not while someone ticked has data the notes below name: that would
          // say they have nothing saved.
          flagged.length === 0 && <p className={styles.line}>{t("eaters.summaryNone")}</p>
        ) : (
          <>
            <p className={styles.line}>{t(purpose === "repeat" ? "eaters.summaryTitleRepeat" : "eaters.summaryTitle")}</p>
            {diets.length > 0 && (
              <p className={styles.line}>
                {t("eaters.summaryDiets", { list: diets.map((d) => t(`diet.${d}` as const)).join(", ") })}
              </p>
            )}
            {allergens.length > 0 && (
              <p className={styles.line}>
                {t("eaters.summaryAllergies", {
                  list: allergens.map((a) => t(`allergen.${a}` as const)).join(", "),
                })}
              </p>
            )}
            {avoid.length > 0 && <p className={styles.line}>{t("eaters.summaryAvoid", { list: avoid.join(", ") })}</p>}
          </>
        )}
        {diets.includes("baby_food") && <p className={styles.line}>{t("eaters.babyFood")}</p>}
      </div>
      {choice.youNeedConsent && (
        <p role="note" className={styles.note}>
          {t("eaters.needsYourConsent")}
        </p>
      )}
      {others.map((member) => (
        <p key={member.id} role="note" {...FEEDBACK_PRIVATE} className={styles.note}>
          {t("eaters.needsConsent", { email: member.email })}
        </p>
      ))}
    </fieldset>
  );
}
