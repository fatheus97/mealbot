import { useId } from "react";
import { InfoHint } from "./InfoHint";

import { ALLERGENS, DIET_TYPES } from "../constants/dietary";
import { useI18n } from "../i18n";
import type { Allergen, DietType } from "../constants/dietary";
import ui from "../theme/ui.module.css";
import styles from "./DietarySelector.module.css";

// Controlled multi-select for combinable diets + structured allergens (dietary
// differentiator slice 5). Reusable by both the Plan-Ahead form (store-backed
// state) and the Cook-Now form (local state) — it owns no state, only renders.
// Its look is DietarySelector.module.css: token colours only, so it follows
// the scheme on whatever surface holds it.

interface Props {
  /** Fewer diets than there are, where one follows from something else. */
  diets?: readonly DietType[];
  dietTypes: DietType[];
  allergens: Allergen[];
  onToggleDiet: (diet: DietType) => void;
  onToggleAllergen: (allergen: Allergen) => void;
  /** Even traces of the allergens matter. */
  traces: boolean;
  onTraces: (next: boolean) => void;
  disabled?: boolean;
  /** False when the caller shows the disclaimer itself, outside a panel
   *  that may be closed (DietChoice). */
  disclaimer?: boolean;
}

export function Chip({
  label,
  about,
  selected,
  onClick,
  disabled,
}: {
  label: string;
  /** What the label is about, where many chips say the same: the day of a meal. */
  about?: string;
  selected: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      aria-label={about && `${label}, ${about}`}
      className={styles.chip}
    >
      {label}
    </button>
  );
}

export function DietarySelector({
  diets = DIET_TYPES,
  dietTypes,
  allergens,
  onToggleDiet,
  onToggleAllergen,
  traces,
  onTraces,
  disabled,
  disclaimer = true,
}: Props) {
  const { t } = useI18n();
  const tracesNoteId = useId();
  return (
    <div className={styles.groups}>
      <div className={styles.group}>
        <div className={ui.eyebrow}>{t("diet.sectionDiets")}</div>
        <div className={styles.chips}>
          {diets.map((d) => (
            <Chip
              key={d}
              label={t(`diet.${d}` as const)}
              selected={dietTypes.includes(d)}
              onClick={() => onToggleDiet(d)}
              disabled={disabled}
            />
          ))}
        </div>
        <p className={styles.disclaimer}>{t("diet.askDoctor")}</p>
      </div>

      <div className={styles.group}>
        <div className={ui.eyebrow}>{t("diet.sectionAllergies")}</div>
        <div className={styles.chips}>
          {ALLERGENS.map((a) => {
            const chip = (
              <Chip
                key={a}
                label={t(`allergen.${a}` as const)}
                selected={allergens.includes(a)}
                onClick={() => onToggleAllergen(a)}
                disabled={disabled}
              />
            );
            // Sulphites are the one allergen with NO deterministic screen:
            // whether they must be declared depends on the SO2 left in the
            // finished product, which cannot be computed from a recipe
            // (allergen_screen.py drops them from the screenable set).
            //
            // Deliberately still offered rather than removed — declaring it
            // still instructs the model to avoid wine, vinegar and dried
            // fruit, and dropping the chip would take away the only protection
            // these users get. Transparency, not endorsement: keep it, and say
            // at the point of choice how it differs. An inline hint rather than
            // a conditional line, so selecting it shifts no layout.
            if (a !== "sulphites") return chip;
            return (
              <span key={a} className={styles.withHint}>
                {chip}
                <InfoHint
                  label={t("diet.sulphiteHintLabel")}
                  text={t("diet.sulphiteHintText")}
                />
              </span>
            );
          })}
        </div>
        {allergens.length > 0 && (
          <>
            <label className={styles.traces}>
              <input
                type="checkbox"
                checked={traces}
                onChange={(e) => onTraces(e.target.checked)}
                disabled={disabled}
                aria-describedby={tracesNoteId}
              />
              {t("diet.traces")}
            </label>
            <p id={tracesNoteId} className={styles.disclaimer}>{t("diet.tracesNote")}</p>
          </>
        )}
        {/* Transparency, never a guarantee — mirrors the backend liability rule
            (docs/dietary-reference.md Part 4). Never say "safe". */}
        {disclaimer && (
          <p className={styles.disclaimer}>{t("diet.screeningDisclaimer")}</p>
        )}
      </div>
    </div>
  );
}
