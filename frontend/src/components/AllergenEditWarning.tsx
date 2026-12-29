import { useI18n } from "../i18n";
import { FloatingAlert } from "./FloatingAlert";
import type { Allergen } from "../constants/dietary";
import type { AllergenWarning } from "../types";

/** The allergens found, each named once: several ingredients can trip one. */
function useAllergenNames(warnings: AllergenWarning[]): string {
  const { t } = useI18n();
  return [...new Set(warnings.map((w) => t(`allergen.${w.allergen as Allergen}`)))].join(", ");
}

/** The foods and steps they were found in. Capped: a pathological recipe could
 *  trip dozens and push the dismiss button off-screen on a phone. */
function AllergenHits({ warnings }: { warnings: AllergenWarning[] }) {
  const { t } = useI18n();
  return (
    <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem", fontSize: "0.85rem" }}>
      {warnings.slice(0, 4).map((w, i) => (
        <li key={`${w.allergen}-${i}`}>
          {w.source === "step" ? t("planner.editAllergenInStep", { text: w.ingredient }) : w.ingredient}
        </li>
      ))}
    </ul>
  );
}

/** The server's `allergen` for food that is not for the age of the youngest child. */
const NOT_FOR_THE_CHILD = "child";

function byKind(warnings: AllergenWarning[]) {
  return {
    allergic: warnings.filter((w) => w.allergen !== NOT_FOR_THE_CHILD),
    forTheAge: warnings.filter((w) => w.allergen === NOT_FOR_THE_CHILD),
  };
}

/** Over a saved recipe: it holds something somebody in the household has saved as
 *  an allergy, perhaps long after the recipe was, or that is not for its youngest. */
export function AllergenRecipeNote({ warnings, className }: { warnings: AllergenWarning[]; className?: string }) {
  const { t } = useI18n();
  const { allergic, forTheAge } = byKind(warnings);
  const allergens = useAllergenNames(allergic);
  if (warnings.length === 0) return null;
  // A step only where no ingredient names that allergen: it repeats the rest.
  const inFoods = new Set(warnings.filter((w) => w.source !== "step").map((w) => w.allergen));
  const told = (hits: AllergenWarning[]) => hits.filter((w) => w.source !== "step" || !inFoods.has(w.allergen));
  return (
    <div role="note" className={className}>
      {allergic.length > 0 && (
        <>
          <strong>{t("cookbook.allergens", { allergens })}</strong>
          <AllergenHits warnings={told(allergic)} />
        </>
      )}
      {forTheAge.length > 0 && (
        <>
          <strong>{t("planner.notForTheChild")}</strong>
          <AllergenHits warnings={told(forTheAge)} />
        </>
      )}
    </div>
  );
}

/**
 * Tells the user their own edit reintroduced an allergen they declared, or put
 * in something that is not for the age of the youngest child who eats it.
 *
 * **Warns, never blocks.** By the time this renders the edit is already saved.
 * Withholding is right for the app's own output — generation fails closed — but
 * an edit is the user's recipe and their declared allergy, so blocking it would
 * be patronising, is trivially routed around, and would push people to keep a
 * "real" copy somewhere the app cannot check at all.
 *
 * `unchecked` (somebody the plan is for has diets and allergies the server may
 * not use, or lost them) says the edit was not checked for them: silence would
 * read as "all clear" (check-in Q12). On a Cook Now recipe (`recipe`) it says so when the
 * check itself failed.
 */
export function AllergenEditWarning({
  warnings,
  unchecked = false,
  recipe = false,
  onDismiss,
}: {
  warnings: AllergenWarning[];
  unchecked?: boolean;
  recipe?: boolean;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  const { allergic, forTheAge } = byKind(warnings);
  const allergens = useAllergenNames(allergic);
  if (warnings.length === 0 && !unchecked) return null;

  return (
    <FloatingAlert dismissLabel={t("planner.editAllergenDismiss")} onDismiss={onDismiss}>
      {warnings.length === 0 ? (
        <div style={{ flex: 1 }}>
          <strong>{t("planner.editUncheckedHeadline")}</strong>
          <div style={{ marginTop: "0.35rem", fontSize: "0.88rem" }}>
            {t(recipe ? "cookNow.editUncheckedBody" : "planner.editUncheckedBody")}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1 }}>
          {allergic.length > 0 && (
            <>
              <strong>{t("planner.editAllergenHeadline", { allergens })}</strong>
              <AllergenHits warnings={allergic} />
            </>
          )}
          {forTheAge.length > 0 && (
            <>
              <strong>{t("planner.notForTheChild")}</strong>
              <AllergenHits warnings={forTheAge} />
            </>
          )}
          <div style={{ marginTop: "0.5rem", fontSize: "0.88rem" }}>
            {t(recipe ? "cookNow.editAllergenRecipe" : "planner.editAllergenPlan")} {t("planner.editAllergenSaved")}
          </div>
          {unchecked && <div style={{ marginTop: "0.35rem", fontSize: "0.88rem" }}>{t("planner.editUncheckedAlso")}</div>}
        </div>
      )}
    </FloatingAlert>
  );
}
