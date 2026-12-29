import { useId, useRef, useState, type ReactNode } from "react";
import type { IngredientAmount, PlannedMeal } from "../../types";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useI18n, useMealTypeLabel } from "../../i18n";
import ui from "../../theme/ui.module.css";
import styles from "./MealEditor.module.css";

interface Props {
  meal: PlannedMeal;
  // Receives the fully-edited meal with meal_type / meal_type_label carried
  // through unchanged. The parent decides persistence: the Plan Ahead view
  // PATCHes it to the server; Cook Now just updates local state.
  onSave: (updated: PlannedMeal) => void;
  onCancel: () => void;
  saving?: boolean;
  error?: string | null;
  // Rendered beside the "Ingredients" legend. A slot, not built in here: the
  // editor is shared by the plan view and Cook Now, and what an ingredient edit
  // does to the fridge differs between them (Cook Now debits the edited recipe),
  // so only the caller can say it truthfully.
  ingredientsHint?: ReactNode;
}

// Rows carry a stable `_key` so React keys survive add/remove. With index
// keys, removing a middle row makes React reuse DOM nodes by position, which
// yanks focus to the wrong input. `_key` is stripped before onSave.
type IngredientRow = IngredientAmount & { _key: number };
type StepRow = { _key: number; value: string };

// Editable form for a single meal's content (name, time, ingredients, steps).
// Reusable across the Plan Ahead result view and the Cook Now preview.
// meal_type / meal_type_label are NOT editable — the backend edit endpoint
// preserves the slot, so we carry them through untouched.
export function MealEditor({ meal, onSave, onCancel, saving = false, error = null, ingredientsHint }: Props) {
  const { t } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const isMobile = useIsMobile();
  const ingredientsLegendId = useId();
  const [name, setName] = useState(meal.name);
  const [time, setTime] = useState<string>(
    meal.total_time_minutes != null ? String(meal.total_time_minutes) : "",
  );
  // Seed row keys from index (deterministic — no ref read during render). New
  // rows draw from a monotonic counter bumped only in the add handlers (event
  // context). Keys need only be unique within each list, and the counter starts
  // past both seed ranges, so a new row can't collide with an existing key.
  const [ingredients, setIngredients] = useState<IngredientRow[]>(() =>
    meal.ingredients.map((ing, idx) => ({ ...ing, _key: idx })),
  );
  const [steps, setSteps] = useState<StepRow[]>(() =>
    meal.steps.map((s, idx) => ({ _key: idx, value: s })),
  );
  const nextKey = useRef(Math.max(meal.ingredients.length, meal.steps.length));

  const setIngredientAt = (key: number, patch: Partial<IngredientAmount>) =>
    setIngredients((prev) => prev.map((ing) => (ing._key === key ? { ...ing, ...patch } : ing)));
  const removeIngredient = (key: number) =>
    setIngredients((prev) => prev.filter((ing) => ing._key !== key));
  const addIngredient = () => {
    const _key = nextKey.current++;
    setIngredients((prev) => [...prev, { _key, name: "", quantity_grams: 0, is_spice: false }]);
  };

  const setStepAt = (key: number, value: string) =>
    setSteps((prev) => prev.map((s) => (s._key === key ? { ...s, value } : s)));
  const removeStep = (key: number) => setSteps((prev) => prev.filter((s) => s._key !== key));
  const addStep = () => {
    const _key = nextKey.current++;
    setSteps((prev) => [...prev, { _key, value: "" }]);
  };

  const nameTrimmed = name.trim();
  // The server's _keep_english_keys rule, which a Cook Now recipe never
  // reaches: an ingredient whose name is unchanged keeps the model's English
  // keys (cook-mode temperature lines and pieces read them); a renamed or new
  // one gets none, or "voda" renamed to "mléko" would still read as water.
  // A planned meal's edit is re-keyed on the server, which ignores these.
  const nameKey = (s: string) => s.trim().normalize("NFC").toLowerCase();
  const byName = new Map(meal.ingredients.map((i) => [nameKey(i.name), i] as const));
  const cleanedIngredients: IngredientAmount[] = ingredients
    .map((i) => {
      const name = i.name.trim();
      const same = byName.get(nameKey(name));
      return {
        name,
        quantity_grams: i.quantity_grams,
        is_spice: i.is_spice,
        ...(same?.name_en ? { name_en: same.name_en } : {}),
        ...(same?.canonical_name ? { canonical_name: same.canonical_name } : {}),
        ...(same?.tin ? { tin: same.tin } : {}),
      };
    })
    .filter((i) => i.name.length > 0);
  // Backend requires quantity_grams > 0 for every ingredient (spices included).
  // Block the save client-side so the user gets an inline message instead of a
  // 422 from the server.
  const hasBadQuantity = cleanedIngredients.some((i) => !(i.quantity_grams > 0));
  const canSave = nameTrimmed.length > 0 && !hasBadQuantity && !saving;

  const handleSave = () => {
    const cleanedSteps = steps.map((s) => s.value.trim()).filter((s) => s.length > 0);
    const parsed = time.trim() === "" ? null : Number(time);
    const total_time_minutes =
      parsed != null && Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
    onSave({
      ...meal, // preserves meal_type + meal_type_label
      name: nameTrimmed,
      ingredients: cleanedIngredients,
      steps: cleanedSteps,
      total_time_minutes,
    });
  };

  return (
    <div className={styles.editor}>
      <div className={styles.header}>
        {t("editor.header", {
          mealType: mealTypeLabel(meal.meal_type, meal.meal_type_label),
        })}
      </div>

      <label className={styles.label}>
        {t("editor.nameLabel")}
        <input
          type="text"
          value={name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          className={styles.input}
          aria-label={t("editor.name")}
        />
      </label>

      <label className={styles.label}>
        {t("editor.totalTime")}
        <input
          type="number"
          value={time}
          min={1}
          max={600}
          onChange={(e) => setTime(e.target.value)}
          className={`${styles.input} ${styles.time}`}
          aria-label={t("editor.totalTimeLabel")}
        />
      </label>

      {/* Named by the legend TEXT only: a hint inside <legend> would otherwise join the
          group's accessible name (its button label always, its bubble text while open). */}
      <fieldset
        aria-labelledby={ingredientsLegendId}
        className={styles.fieldset}
      >
        <legend className={styles.legend}>
          <span id={ingredientsLegendId}>{t("editor.ingredients")}</span>
          {ingredientsHint && <> {ingredientsHint}</>}
        </legend>
        {ingredients.map((ing, idx) => (
          <div
            key={ing._key}
            className={isMobile ? `${styles.ingredientRow} ${styles.wrap}` : styles.ingredientRow}
          >
            <input
              type="text"
              value={ing.name}
              maxLength={100}
              placeholder={t("editor.ingredient")}
              onChange={(e) => setIngredientAt(ing._key, { name: e.target.value })}
              className={isMobile ? `${styles.input} ${styles.ingredientName} ${styles.ingredientNameFull}` : `${styles.input} ${styles.ingredientName}`}
              aria-label={t("editor.ingredientName", { n: idx + 1 })}
            />
            <input
              type="number"
              value={ing.quantity_grams}
              min={0}
              placeholder={t("editor.grams")}
              onChange={(e) => setIngredientAt(ing._key, { quantity_grams: Number(e.target.value) })}
              className={`${styles.input} ${styles.grams}`}
              aria-label={t("editor.ingredientGrams", { n: idx + 1 })}
            />
            <label className={styles.spice}>
              <input
                type="checkbox"
                checked={ing.is_spice ?? false}
                onChange={(e) => setIngredientAt(ing._key, { is_spice: e.target.checked })}
                aria-label={t("editor.ingredientSpice", { n: idx + 1 })}
              />
              {t("editor.spice")}
            </label>
            <button
              type="button"
              onClick={() => removeIngredient(ing._key)}
              className={`${styles.small} ${styles.remove}`}
              aria-label={t("editor.removeIngredient", { n: idx + 1 })}
            >
              ✕
            </button>
          </div>
        ))}
        <button type="button" onClick={addIngredient} className={styles.small}>
          {t("editor.addIngredient")}
        </button>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>
          {t("editor.steps")}
        </legend>
        {steps.map((step, idx) => (
          <div
            key={step._key}
            className={styles.stepRow}
          >
            <span className={styles.stepNo}>{idx + 1}.</span>
            <textarea
              value={step.value}
              maxLength={1000}
              rows={2}
              onChange={(e) => setStepAt(step._key, e.target.value)}
              className={`${styles.input} ${styles.stepText}`}
              aria-label={t("editor.step", { n: idx + 1 })}
            />
            <button
              type="button"
              onClick={() => removeStep(step._key)}
              className={`${styles.small} ${styles.remove}`}
              aria-label={t("editor.removeStep", { n: idx + 1 })}
            >
              ✕
            </button>
          </div>
        ))}
        <button type="button" onClick={addStep} className={styles.small}>
          {t("editor.addStep")}
        </button>
      </fieldset>

      {hasBadQuantity && (
        <div role="alert" className={styles.error}>
          {t("editor.needsPositiveAmount")}
        </div>
      )}
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}

      <div className={styles.buttons}>
        <button
          type="button"
          onClick={handleSave}
          disabled={!canSave}
          className={ui.primary}
        >
          {saving ? t("editor.saving") : t("editor.save")}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className={ui.secondary}
        >
          {t("editor.cancel")}
        </button>
      </div>
    </div>
  );
}
