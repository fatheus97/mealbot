import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { AgainIcon } from "./AgainIcon";
import { AllergenRecipeNote } from "./AllergenEditWarning";
import { FavoriteHeart } from "./FavoriteHeart";
import { InfoHint } from "./InfoHint";
import { NutritionChip, NutritionChipPlaceholder, NutritionPanel } from "./MealNutrition";
import { IngredientsList } from "./recipe/IngredientsList";
import { RecipeSteps } from "./recipe/RecipeSteps";
import { MealEditor } from "./recipe/MealEditor";
import { CookMode } from "./recipe/CookMode";
import { useReopenTarget } from "../contexts/CookTimerContext";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import type { DishAgainState } from "../hooks/useServerState";
import { useI18n, useMealTypeLabel } from "../i18n";
import type { LeftoverStorage, MealEntrySummary, MealNutrition, PlannedMeal, SourceAttribution } from "../types";
import { LEFTOVER_KEEP_KEY } from "../utils/leftovers";
import { formatDuration } from "../utils/duration";
import { TracesNote } from "./TracesNote";
import ui from "../theme/ui.module.css";
import styles from "./MealCard.module.css";

// One meal of a plan as a recipe article (boards P-Recipe, D-Today): meta
// line, name, the ingredients and steps (or the inline editor), the actions,
// and the fullscreen cooking overlay.
//
// All plan state stays in the parent; this component is presentational and
// takes pre-bound callbacks, so it never needs to know its own day/meal
// indices. Styled by MealCard.module.css with the brand tokens, so it sets its
// own surface and reads on any ground.
interface MealCardProps {
  meal: PlannedMeal;
  // The persisted meal row; null pre-confirm (entries only exist once the
  // plan is confirmed). Its presence gates cook/favorite affordances.
  entry: MealEntrySummary | null;
  isCooked: boolean;
  isEditing: boolean;
  isCooking: boolean;
  isConfirmed: boolean;
  isFinished: boolean;
  // Resolved provenance for a leftover, e.g.
  // "Sun Jul 19 · Hot dinner — Chicken curry". null for an ordinary meal AND
  // for a leftover whose source can't be resolved — the card degrades to a
  // bare marker rather than breaking.
  leftoverSource?: string | null;
  // Where leftover portions wait: for a leftover, its own link's; for a meal
  // that later meals reheat, theirs; null otherwise. Picks the keep-and-
  // reheat line on the leftover card and on cook mode's last step.
  leftoverStorage?: LeftoverStorage | null;
  // Drives the compact badge; the full label stays in `title`.
  isMobile?: boolean;
  // localStorage key for cook-mode progress, owned by the parent so the
  // plan/day/meal coordinates stay in one place.
  cookStorageKey: string;
  // This meal's entry from GET /plan/{id}/nutrition, and the source to
  // attribute it to. null while the setting is off, the figures are loading,
  // or the plan has none. Handed down like leftoverSource, so the card stays
  // presentational (no query of its own) and never needs its own indices.
  nutrition?: MealNutrition | null;
  nutritionSource?: SourceAttribution | null;
  // The figures are being fetched: hold the chip's place so the header row
  // does not grow when they arrive.
  nutritionPending?: boolean;
  // The plan's traces (TracesNote).
  traces?: string[];
  /** For how many people the amounts are, and for how many meals: with leftovers more than one. */
  people?: number | null;
  meals?: number;

  // Deliberately two flags, not one: the Cook/Cooked toggle disables while
  // EITHER direction is in flight, but cook-mode's "Mark as cooked" button
  // only ever fires the cook mutation. Collapsing them would disable the
  // overlay's button during an unrelated uncook.
  cookTogglePending: boolean;
  cookPending: boolean;
  favoritePending: boolean;
  savePending: boolean;
  saveError: string | null;
  cookFailed: boolean;
  uncookFailed: boolean;

  /** Of a draft's dish: another one in its place, and how the last tap went. */
  onAgain?: () => void;
  again?: DishAgainState;
  onCookToggle: () => void;
  /** Of a cooked meal: "Something's left". */
  rest?: ReactNode;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: (updated: PlannedMeal) => void;
  /** "Something's missing"; left out where it cannot be asked. */
  onMissing?: () => void;
  /** Opens "Not cooking today" for this meal. */
  onMove?: () => void;
  /** Opens "Not in the mood for this": another dish in its place. */
  onAnother?: () => void;
  /** The meal is planned for today. */
  isToday?: boolean;
  onStartCooking: () => void;
  onStopCooking: () => void;
  onFinishCooking: () => void;
  onFavoriteToggle: (next: boolean) => void;
}

export function MealCard({
  meal,
  entry,
  isCooked,
  isEditing,
  isCooking,
  isConfirmed,
  isFinished,
  leftoverSource = null,
  leftoverStorage = null,
  isMobile = false,
  cookStorageKey,
  nutrition = null,
  nutritionSource = null,
  nutritionPending = false,
  traces,
  people,
  meals = 1,
  cookTogglePending,
  cookPending,
  favoritePending,
  savePending,
  saveError,
  cookFailed,
  uncookFailed,
  onAgain,
  again,
  onCookToggle,
  rest,
  onStartEdit,
  onCancelEdit,
  onSave,
  onMissing,
  onMove,
  onAnother,
  isToday = false,
  onStartCooking,
  onStopCooking,
  onFinishCooking,
  onFavoriteToggle,
}: MealCardProps) {
  const { t, tn } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  // A leftover is identified by the LINK, never by an empty ingredient list —
  // an ordinary meal could legitimately have no ingredients.
  const isLeftover = meal.leftover_of != null;
  // Leftovers were cooked with their source meal: the same tick says eaten.
  const done = isLeftover ? "meal.eaten" : "meal.cooked";

  // Whether cook mode may be entered for this meal at all. Named because the
  // floating timer bubble routes back in through the SAME gate: a timer can
  // outlive the state that allowed it (mark the meal cooked, or finish the
  // plan, while it counts down), and the bubble must not reopen cook mode for
  // a meal that no longer offers "Start cooking".
  const canStartCooking =
    isConfirmed && !isFinished && !!entry && !isCooked && !isLeftover && (meal.steps?.length ?? 0) > 0;
  useReopenTarget(cookStorageKey, onStartCooking, canStartCooking);

  // A chip for a figure or for "not enough data". A meal written before the
  // weight rule (withheld "legacy") and a leftover whose source is gone show
  // nothing: neither has anything the panel could explain.
  const nutritionShown =
    nutrition !== null &&
    nutritionSource !== null &&
    (nutrition.per_serving !== null || nutrition.withheld_reason === "coverage");
  // Open for THIS meal object only. A dish made again keeps the card mounted (it is
  // keyed by position) but hands down a new meal, and an edit replaces it too,
  // so the panel never opens by itself on a dish nobody clicked. The editor
  // replaces the panel's branch, so it cannot show while editing; Cancel hands
  // back the same meal, and the panel returns as it was.
  const [openFor, setOpenFor] = useState<PlannedMeal | null>(null);
  const nutritionOpen = nutritionShown && openFor === meal;
  const nutritionPanelId = useId();

  const wide = !isMobile;
  const away: CSSProperties = wide ? { visibility: "hidden" } : { display: "none" };
  const showCookToggle = isConfirmed && !isFinished && !!entry && !isCooking;
  // None on a leftover: it follows the meal it comes from.
  const showAgain = !isConfirmed && !isLeftover && !isEditing && onAgain !== undefined;
  const making = again?.status === "pending";
  const showEdit = !isEditing && !isFinished && !isCooking;
  const showStart = canStartCooking && !isEditing && !isCooking;

  return (
    <article className={wide ? `${styles.article} ${styles.wide}` : styles.article}>
      <p className={styles.meta}>
        <span>{mealTypeLabel(meal.meal_type, meal.meal_type_label)}</span>
        {meal.total_time_minutes != null && (
          <span>· {formatDuration(meal.total_time_minutes)}</span>
        )}
        {/* A dish that feeds leftovers too has the amounts of all its portions. */}
        {!!people && <span>· {meals > 1 ? tn("rests.portions", people * meals) : tn("meal.people", people)}</span>}
        {isLeftover && (
          // Short form on a phone: the full label eats a whole line at 375px.
          <span
            title={leftoverSource ? t("meal.leftoversFromTitle", { source: leftoverSource }) : t("meal.leftovers")}
            className={ui.tag}
          >
            {isMobile || !leftoverSource
              ? t("meal.leftoversShort")
              : t("meal.leftoversFromBadge", { source: leftoverSource })}
          </span>
        )}
        {meal.from_cookbook && <span className={ui.tag}>{t("meal.fromCookbook")}</span>}
      </p>

      <div className={styles.titleRow}>
        {/* Today's day and the draft's recipe screen are h2. */}
        <h3 className={wide ? `${styles.title} ${styles.titleWide}` : styles.title}>{meal.name}</h3>
        {entry && !meal.from_cookbook && (
          // Not on a dish from the cookbook: it is saved there already, and a
          // heart would save it a second time.
          // Disabled, not hidden, on a leftover. The backend 422s a favorite on
          // one (a content-free "reheat of X" in the RAG corpus would be served
          // back as a proven recipe), so an enabled heart would never work.
          <FavoriteHeart
            isFavorite={entry.is_favorite}
            onToggle={onFavoriteToggle}
            disabled={favoritePending || isLeftover}
            title={isLeftover ? t("meal.leftoverFavoriteTitle") : undefined}
          />
        )}
      </div>

      {isFinished && entry && (
        <p className={styles.state}>{isCooked ? `✓ ${t(done)}` : t(isLeftover ? "meal.notEaten" : "meal.notCooked")}</p>
      )}

      {!isEditing && <AllergenRecipeNote warnings={entry?.allergen_warnings ?? []} className={styles.notice} />}

      {/* The placeholder holds the chip's size while the figures load, so
          nothing below moves when they arrive. Hidden while editing. */}
      {!isEditing && nutritionShown && nutrition && (
        <div className={styles.chipRow}>
          <NutritionChip
            figure={nutrition}
            expanded={nutritionOpen}
            panelId={nutritionPanelId}
            isMobile={isMobile}
            onToggle={() => setOpenFor((open) => (open === meal ? null : meal))}
          />
        </div>
      )}
      {!isEditing && !nutrition && nutritionPending && (
        <div className={styles.chipRow}>
          <NutritionChipPlaceholder isMobile={isMobile} />
        </div>
      )}

      {isEditing ? (
        <MealEditor
          meal={meal}
          onSave={onSave}
          onCancel={onCancelEdit}
          saving={savePending}
          error={saveError}
          // Plan-only claim. A draft's meals feed its own list (B9), a
          // confirmed meal the household's (Q86), both worked out on every
          // read; an uncooked confirmed meal's food follows its recipe.
          // Cook Now's editor gets no hint, since there the edited recipe IS
          // what "Mark as cooked" debits.
          ingredientsHint={
            <InfoHint
              text={t(isConfirmed ? "meal.editIngredientsHintConfirmed" : "meal.editIngredientsHint")}
              label={t("meal.editIngredientsHintLabel")}
            />
          }
        />
      ) : (
        <>
          {/* A leftover has no ingredients of its own (they were bought and
              cooked with the source meal), so an empty list would read as a
              bug. Say where the food came from instead. */}
          {isLeftover && (
            <p className={styles.note}>
              {leftoverSource ? t("meal.leftoverFrom", { source: leftoverSource }) : t("meal.leftoverFromUnknown")}
            </p>
          )}
          {/* Under the chip, in flow, opened only by the chip: what it pushes
              down is this recipe's own text, never a control. */}
          {nutritionOpen && nutrition && nutritionSource && (
            <NutritionPanel id={nutritionPanelId} figure={nutrition} source={nutritionSource} />
          )}
          <div className={wide && !isLeftover ? styles.columns : undefined}>
            {!isLeftover && (
              <section>
                <h4 className={styles.sectionLabel}>{t("editor.ingredients")}</h4>
                <IngredientsList ingredients={meal.ingredients ?? []} />
                <TracesNote traces={traces} className={styles.notice} />
                {/* When it does not go to plan. Where the ingredients are
                    checked before cooking. Cooked, one line says in their
                    place what happened. On a phone Cooked sits in the bar at
                    the bottom; when wide it is under this, so the room stays. */}
                {showCookToggle && (
                  <div className={styles.aside}>
                    <div className={styles.missing} style={isCooked ? away : undefined}>
                      {onAnother && (
                        <button type="button" data-used="swap" onClick={onAnother} className={ui.secondary}>{t("addMeal.another")}</button>
                      )}
                      {onMissing && meal.ingredients.length > 0 && (
                        <button type="button" data-used="missing" onClick={onMissing} className={ui.secondary}>
                          {t("missing.button")}
                        </button>
                      )}
                      {onMove && (
                        <button type="button" data-used="move_meal" onClick={onMove} className={ui.secondary}>
                          {t(isToday ? "move.today" : "move.other")}
                        </button>
                      )}
                    </div>
                    <p className={`${styles.note} ${styles.cookedNote}`} style={isCooked ? undefined : away}>{t("meal.cookedNote")}</p>
                  </div>
                )}
              </section>
            )}
            <section>
              <h4 className={styles.sectionLabel}>{t("editor.steps")}</h4>
              <RecipeSteps steps={meal.steps ?? []} timerLabel={meal.name} reopenKey={cookStorageKey} />
            </section>
          </div>
          {/* Rendered from i18n, never written into the steps: the stored
              reheat step is an identity key (leftovers.leftover_steps). */}
          {isLeftover && leftoverStorage && <p className={styles.note}>{t(LEFTOVER_KEEP_KEY[leftoverStorage])}</p>}
        </>
      )}

      {(showStart || showCookToggle || showAgain || showEdit || rest) && (
        <div className={wide ? styles.actions : `${styles.actions} ${styles.footer}`}>
          {/* Gated on isLeftover EXPLICITLY (inside canStartCooking), not on
              steps.length: a leftover has a reheat step, and cook mode would
              write progress for a meal that is not being cooked. */}
          {showStart && (
            <button
              type="button"
              data-used="cook_mode"
              onClick={onStartCooking}
              title={t("meal.startCookingTitle")}
              className={wide ? `${ui.primary} ${styles.grow}` : `${ui.primary} ${ui.tall} ${styles.grow}`}
            >
              {t("meal.startCooking")}
            </button>
          )}
          {showCookToggle && (
            <button
              type="button"
              data-used="cooked"
              onClick={onCookToggle}
              disabled={cookTogglePending}
              aria-pressed={isCooked}
              title={t(
                isLeftover
                  ? isCooked ? "meal.markNotEaten" : "meal.markEaten"
                  : isCooked ? "meal.markNotCooked" : "meal.markCooked",
              )}
              className={showStart ? ui.toggle : `${ui.toggle} ${styles.grow}`}
            >
              {/* One word either way, the state in aria-pressed and the tick:
                  a verb here read as a second "Start cooking". */}
              {isCooked && <span aria-hidden="true">✓ </span>}
              {t(done)}
            </button>
          )}
          {!isCooking && rest}
          {showAgain && (
            <button
              type="button"
              // Not `disabled`: it would lose the focus in the middle of the wait.
              data-used="draft_again"
              aria-disabled={making}
              onClick={() => { if (!making) onAgain(); }}
              className={`${ui.secondary} ${styles.again}`}
            >
              <AgainIcon turning={making} />
              {t(making ? "draft.making" : "meal.again")}
            </button>
          )}
          {showEdit && (
            <button type="button" data-used="edit_recipe" onClick={onStartEdit} disabled={!isConfirmed && making} title={t("meal.editTitle")} className={ui.secondary}>
              {t("meal.edit")}
            </button>
          )}
          {showAgain && again?.status === "error" && <p role="alert" {...FEEDBACK_PRIVATE} className={styles.error}>{again.error?.message}</p>}
          {showCookToggle && (isCooked ? uncookFailed : cookFailed) && (
            <p role="alert" className={styles.error}>{t(isLeftover ? "meal.eatenFailed" : isCooked ? "meal.uncookFailed" : "meal.cookFailed")}</p>
          )}
        </div>
      )}

      {/* Fullscreen cooking overlay (portals to <body>). */}
      {isCooking && entry && (
        <CookMode
          meal={meal}
          storageKey={cookStorageKey}
          mealEntryId={entry.id}
          onDone={onFinishCooking}
          onClose={onStopCooking}
          doneLabel={t("meal.markCooked")}
          note={
            !isLeftover && leftoverStorage
              ? `${t("cook.leftoversNote")} ${t(LEFTOVER_KEEP_KEY[leftoverStorage])}`
              : null
          }
          donePending={cookPending}
          doneError={cookFailed ? t("meal.cookFailed") : null}
        />
      )}
    </article>
  );
}
