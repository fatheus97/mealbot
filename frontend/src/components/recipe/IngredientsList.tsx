import type { IngredientAmount } from "../../types";
import { formatRecipeAmount } from "../../utils/pieces";
import { useShowPieces } from "../../contexts/AuthContext";
import { useI18n } from "../../i18n";
import styles from "./Recipe.module.css";

interface Props {
  ingredients: IngredientAmount[];
  /** Multiplies every shown quantity, e.g. for a cookbook serving adjuster.
   *  Display only — the caller's own copy of `ingredients` is never mutated,
   *  so nothing that reads `quantity_grams` for real (fridge debit, shopping
   *  list) is affected. Defaults to 1 (unscaled). */
  scale?: number;
}

// Shared ingredient renderer, in the new look's rows: name left, amount right,
// a hairline under each (docs/visual-remake-inventory.md, "Ingredient rows").
// Spices are sorted to the end and italicized; quantities are rounded for
// display (the underlying gram value stays exact).
//
// With the "show pieces" preference on, a countable ingredient reads "2 pcs"
// instead of "120 g" — see utils/pieces.ts. The exact grams are always kept in
// the `title`, because the count is derived from a typical piece weight and the
// grams are the real stored quantity. Small amounts of oil, sugar and the like
// read "2 tbsp (30 g)", as the steps say them.
export function IngredientsList({ ingredients, scale = 1 }: Props) {
  const showPieces = useShowPieces();
  const i18n = useI18n();
  const sorted = [...ingredients].sort(
    (a, b) => (a.is_spice ? 1 : 0) - (b.is_spice ? 1 : 0),
  );

  const amount = (ing: IngredientAmount) =>
    formatRecipeAmount(ing.quantity_grams * scale, ing, showPieces, i18n);

  return (
    <ul className={styles.rows}>
      {sorted.map((ing, i) => {
        const a = amount(ing);
        return (
          <li key={i} className={styles.row}>
            <span className={ing.is_spice ? styles.spice : undefined}>{ing.name}</span>
            {!ing.is_spice && (
              <span className={styles.amount} title={a.isPieces ? a.exactGrams : undefined}>
                {a.text}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
