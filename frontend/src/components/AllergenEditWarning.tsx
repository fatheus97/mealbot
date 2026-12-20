import { useI18n } from "../i18n";
import { FloatingAlert } from "./FloatingAlert";
import type { Allergen } from "../constants/dietary";
import type { AllergenWarning } from "../types";

/**
 * Tells the user their own edit reintroduced an allergen they declared.
 *
 * **Warns, never blocks.** By the time this renders the edit is already saved.
 * Withholding is right for the app's own output — generation fails closed — but
 * an edit is the user's recipe and their declared allergy, so blocking it would
 * be patronising, is trivially routed around, and would push people to keep a
 * "real" copy somewhere the app cannot check at all.
 *
 * `unchecked` (no warnings, in a shared household whose plan lost its diets and
 * allergies) says the edit could not be checked: silence would read as "all
 * clear" (check-in Q12). On a Cook Now recipe (`recipe`) it says so when the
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
  if (warnings.length === 0 && !unchecked) return null;

  // De-duplicated: several ingredients can trip the same allergen, and the
  // headline should name each one once.
  const labels = [...new Set(warnings.map((w) => t(`allergen.${w.allergen as Allergen}`)))];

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
          <strong>{t("planner.editAllergenHeadline", { allergens: labels.join(", ") })}</strong>
          <div style={{ marginTop: "0.35rem", fontSize: "0.88rem" }}>
            {t(recipe ? "cookNow.editAllergenRecipe" : "planner.editAllergenPlan")} {t("planner.editAllergenSaved")}
          </div>
          <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem", fontSize: "0.85rem" }}>
            {/* Capped: a pathological edit could trip dozens and push the dismiss
                button off-screen on a phone. */}
            {warnings.slice(0, 4).map((w, i) => (
              <li key={`${w.allergen}-${i}`}>
                {w.source === "step" ? t("planner.editAllergenInStep", { text: w.ingredient }) : w.ingredient}
              </li>
            ))}
          </ul>
        </div>
      )}
    </FloatingAlert>
  );
}
