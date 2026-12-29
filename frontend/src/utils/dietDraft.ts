import { ALLERGENS, DIET_TYPES, isAllergen, type Allergen, type DietType } from "../constants/dietary";
import type { DietaryProfile, DietaryProfileBody } from "../types";

/** Diets, allergies and ingredients to avoid while somebody edits them. */
export interface DietDraft {
  dietTypes: DietType[];
  allergens: Allergen[];
  avoid: string[];
  /** Even traces of the allergens matter. One tick for all of them. */
  traces: boolean;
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
    traces: tracesOf([saved]).length > 0,
  };
}

/** The allergens somebody of these must avoid even in traces, each once. */
export const tracesOf = (saved: ({ traces?: string[] } | null | undefined)[]): Allergen[] =>
  [...new Set(saved.flatMap((s) => s?.traces ?? []))].filter(isAllergen);

export const dietBody = (draft: DietDraft): DietaryProfileBody => ({
  diet_types: draft.dietTypes,
  allergens: draft.allergens,
  avoid_ingredients: draft.avoid,
  traces: draft.traces ? draft.allergens : [],
});

export const toggled = <T,>(list: T[], value: T): T[] =>
  list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

export const carriesHealthData = (draft: DietDraft) =>
  draft.dietTypes.length > 0 || draft.allergens.length > 0 || draft.avoid.length > 0;
