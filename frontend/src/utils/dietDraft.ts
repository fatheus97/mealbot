import { ALLERGENS, DIET_TYPES, type Allergen, type DietType } from "../constants/dietary";
import type { DietaryProfile, DietaryProfileBody } from "../types";

/** Diets, allergies and ingredients to avoid while somebody edits them. */
export interface DietDraft {
  dietTypes: DietType[];
  allergens: Allergen[];
  avoid: string[];
}

/** What is saved, as an editor shows it. A value a later release dropped from
 *  the lists is left out, so saving drops it too. */
export function dietDraft(saved: DietaryProfile | null | undefined): DietDraft {
  return {
    dietTypes: (saved?.diet_types ?? []).filter((d): d is DietType =>
      (DIET_TYPES as readonly string[]).includes(d),
    ),
    allergens: (saved?.allergens ?? []).filter((a): a is Allergen =>
      (ALLERGENS as readonly string[]).includes(a),
    ),
    avoid: saved?.avoid_ingredients ?? [],
  };
}

export const dietBody = (draft: DietDraft): DietaryProfileBody => ({
  diet_types: draft.dietTypes,
  allergens: draft.allergens,
  avoid_ingredients: draft.avoid,
});

export const toggled = <T,>(list: T[], value: T): T[] =>
  list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

export const carriesHealthData = (draft: DietDraft) =>
  draft.dietTypes.length > 0 || draft.allergens.length > 0 || draft.avoid.length > 0;
