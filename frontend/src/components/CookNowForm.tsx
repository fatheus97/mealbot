import { useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useAuth } from "../contexts/AuthContext";
import { useReopenTarget } from "../contexts/CookTimerContext";
import { useIsMobile, useIsWide } from "../hooks/useIsMobile";
import { useUseUpChips } from "../hooks/useUseUpChips";
import { useView } from "../navigation/view";
import { formatDuration } from "../utils/duration";
import {
  useFridge,
  useGenerateRecipe,
  useCheckEditedRecipe,
  useCookRecipe,
  useFavoriteRecipe,
  useRemoveFromCookbook,
} from "../hooks/useServerState";
import { IngredientChipInput } from "./IngredientChipInput";
import { InfoHint } from "./InfoHint";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { FavoriteHeart } from "./FavoriteHeart";
import { AllergenEditWarning } from "./AllergenEditWarning";
import { FloatingAlert } from "./FloatingAlert";
import { IngredientsList } from "./recipe/IngredientsList";
import { RecipeSteps } from "./recipe/RecipeSteps";
import { MealEditor } from "./recipe/MealEditor";
import { MissingIngredients } from "./MissingIngredients";
import { missingFromRecipe } from "../api";
import { CookMode } from "./recipe/CookMode";
import {
  MEAL_TYPES,
  type MealType,
} from "../constants/mealTypes";
import { useEnoughAtHome } from "./EnoughAtHome";
import { RestButton } from "./Rests";
import { DietChoice, MoreWishes, Stepper, SwitchRow } from "./NewFormParts";
import { TastesLink } from "./Tastes";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import card from "./MealCard.module.css";
import { NotCookedFor, WhoEats } from "./EaterPicker";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { headCount, savedAbout, useEaterChoice } from "../hooks/useEaterChoice";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { Generating, type AskedRow } from "./Generating";
import { useWaitScreen } from "../hooks/useWait";
import { useI18n, useMealTypeLabel } from "../i18n";
import { plannableNames } from "../utils/expiry";
import { PaywallError } from "../utils/httpError";
import { parseList, usePreferencesStore } from "../store/usePreferencesStore";
import type {
  CookRecipeRequest,
  PlannedMeal,
  SingleRecipeRequest,
} from "../types";
import { TracesNote } from "./TracesNote";
import { tracesOf } from "../utils/dietDraft";

// Cook Now has a single transient recipe on screen, so one fixed cook-mode
// storage key is enough — it's cleared whenever a new recipe is generated or
// once a cook succeeds.
const COOKNOW_COOK_KEY = "cookmode:cooknow";

// Cook Now: one-shot single-recipe generator. The saved recipe carries its
// full PlannedMeal through /recipe/cook so the server doesn't re-invoke the
// LLM on the cook action — it just persists + debits fridge + marks cooked.
export function CookNowForm() {
  const { t, tn, locale } = useI18n();
  // Fields whose label is not their parent bind by htmlFor.
  const avoidId = useId();
  const featureId = useId();
  const mealTypeId = useId();
  const tastesId = useId();
  const noteId = useId();
  const mealTypeLabel = useMealTypeLabel();
  const { userId, healthConsent } = useAuth();
  // Who this recipe is for (EaterPicker).
  const eaterChoice = useEaterChoice();
  const isMobile = useIsMobile();
  const isWide = useIsWide();
  const view = useView();
  const { data: fridgeItems } = useFridge(userId);
  const generateMutation = useGenerateRecipe();
  const generateRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const introRef = useRef<HTMLParagraphElement>(null);
  const wait = useWaitScreen(generateMutation, generateRef, titleRef);
  const checkEditMutation = useCheckEditedRecipe();
  const cookMutation = useCookRecipe();
  const favoriteRecipeMutation = useFavoriteRecipe();
  const removeFromCookbookMutation = useRemoveFromCookbook();

  const fridgeSuggestions = useMemo(() => plannableNames(fridgeItems), [fridgeItems]);

  const [mealType, setMealType] = useState<MealType>("main_course");
  // Shared with Plan ahead: an allergy ticked there and missing here would be
  // left out of this recipe without a word.
  const {
    dietTypes, allergens, toggleDietType, toggleAllergen, avoidTraces, setAvoidTraces, avoidIngredients, setAvoidIngredients,
  } = usePreferencesStore();
  // Set by hand, and for whom (headCount).
  const [byHand, setByHand] = useState<{ count: number; who: string | null }>({ count: 2, who: null });
  const peopleCount = headCount(eaterChoice, byHand.count, byHand.who);
  const [tastePreferences, setTastePreferences] = useState("");
  const [note, setNote] = useState("");
  const [stockOnly, setStockOnly] = useState(false);

  const [recipe, setRecipe] = useState<PlannedMeal | null>(null);
  // The app's language when it was asked for: the one it is written in.
  const [writtenIn, setWrittenIn] = useState(locale);
  // Inline editor open on the generated recipe. Only offered before the recipe
  // is cooked or saved — editing local state after either would silently
  // diverge from the persisted MealEntry.
  const [editing, setEditing] = useState(false);
  // "Something's missing" open on it, offered as long as Edit is.
  const [missing, setMissing] = useState(false);
  // Real-time cooking checklist open on the generated recipe.
  const [cooking, setCooking] = useState(false);
  // Nové is the form, its wait, then the recipe in the form's place
  // (docs/visual-remake-inventory.md); New recipe goes back to the form.
  const [showResult, setShowResult] = useState(false);
  // Prefilled from the fridge's use-soon food (B6); the right panel's "+"
  // adds here while the form is on screen.
  const { chips: ingredientsToUse, setChips: setIngredientsToUse, soon } = useUseUpChips(
    "cook_now",
    view === "new" && !wait.shown && !showResult,
  );
  // Registered only while this form is mounted. It lives behind a tab
  // (`{effectiveMode === "cook_now" && <CookNowForm />}`), so switching to Plan
  // Ahead unmounts it — after which the bubble must stop offering a way back
  // rather than rendering a button whose handler is bound to a dead instance.
  useReopenTarget(COOKNOW_COOK_KEY, () => {
    setShowResult(true);
    setCooking(true);
  }, recipe != null);
  // Track the request that produced `recipe` so /recipe/cook and /recipe/favorite
  // record the context the recipe actually came from rather than live form state.
  // The server does NOT re-validate that they agree — it used to reject a
  // recipe whose meal_type differed from the requested one, which broke every
  // generation where the model picked its own slot (#418). Keeping them aligned
  // is now purely about recording an honest request, so it is on us.
  // Resetting the form while a recipe is on screen keeps the old pendingRequest
  // until a new generate.
  const [pendingRequest, setPendingRequest] = useState<SingleRecipeRequest | null>(null);
  // The machine_generation id for the recipe on screen. Echoed back on
  // cook/favorite so the server can link any edits to what was generated.
  // Stays fixed across inline edits — the edit IS the delta we want to capture.
  const [generationId, setGenerationId] = useState<number | null>(null);
  // Fridge rows the server left out of this recipe's stock (past their date).
  const [pastDatedLeftOut, setPastDatedLeftOut] = useState(0);
  const [cookedEntry, setCookedEntry] = useState<{ id: number; name: string } | null>(null);
  // Once the user stars a generated recipe, the server returns a meal_entry_id
  // and we treat the recipe as "saved." Subsequent star toggles route through
  // the plan-side /favorite endpoint by id rather than re-creating a row.
  const [savedEntry, setSavedEntry] = useState<{ id: number; isFavorite: boolean } | null>(null);

  // Marking as cooked swaps the actions for the Cooked line, and the button
  // that had the focus goes with them; the line takes it, unless the user has
  // already moved on.
  const cookedRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (cookedEntry && (active === null || active === document.body)) cookedRef.current?.focus();
  }, [cookedEntry]);

  const atHome = useEnoughAtHome({ on: stockOnly, people: peopleCount, asked: 1 });

  if (!userId) return null;

  const tasteCount = parseList(tastePreferences).length;
  const avoid = parseList(avoidIngredients);
  // Same consent rule as the planner (HealthConsentCheckbox).
  const carriesHealthData =
    dietTypes.length > 0 || allergens.length > 0 || avoid.length > 0;
  const needsConsent = carriesHealthData || eaterChoice.youNeedConsent;

  const buildRequest = (): SingleRecipeRequest => ({
    meal_type: mealType,
    diet_types: dietTypes,
    allergens,
    traces: avoidTraces ? allergens : [],
    people_count: peopleCount,
    taste_preferences: parseList(tastePreferences),
    avoid_ingredients: avoid,
    ingredients_to_use: ingredientsToUse,
    stock_only: stockOnly,
    note: note.trim() ? note.trim() : null,
    ...eaterChoice.request,
  });

  const handleGenerate = () => {
    const req = buildRequest();
    setRecipe(null);
    setGenerationId(null);
    setPastDatedLeftOut(0);
    setCookedEntry(null);
    setSavedEntry(null);
    setEditing(false);
    setCooking(false);
    // The star alert lives in the recipe card, which survives a re-generate —
    // without this, a failure on the previous recipe would still be on screen
    // under the new one, blaming it for something that never happened to it.
    // (Same reasoning as the `cookMutation.reset()` on entering cook mode.)
    favoriteRecipeMutation.reset();
    removeFromCookbookMutation.reset();
    checkEditMutation.reset();
    // Drop any half-finished checklist from a previous recipe.
    try {
      localStorage.removeItem(COOKNOW_COOK_KEY);
    } catch {
      // ignore — storage unavailable
    }
    setPendingRequest(req);
    setWrittenIn(locale);
    generateMutation.mutate(req, {
      onSuccess: (data) => {
        setRecipe(data.recipe);
        setGenerationId(data.generation_id);
        setPastDatedLeftOut(data.past_dated_left_out ?? 0);
        setShowResult(true);
      },
    });
  };

  // The form comes back as it was left, read from its top. Committed first,
  // so the intro is on screen to take the focus.
  const backToForm = () => {
    flushSync(() => setShowResult(false));
    introRef.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };

  const handleSaveEdit = (updated: PlannedMeal) => {
    setRecipe(updated);
    setEditing(false);
    checkForAllergens(updated);
  };

  const checkForAllergens = (updated: PlannedMeal) => {
    // Nothing to check against, and "not checked" would alarm for nothing.
    if (!pendingRequest) return;
    const { meal_type, diet_types, allergens, eaters, people } = pendingRequest;
    if (!allergens?.length && !diet_types?.length && eaterChoice.all.length === 0) return;
    checkEditMutation.mutate({ meal_type, diet_types, allergens, eaters, people, recipe: updated });
  };

  const handleCook = () => {
    if (!recipe || !pendingRequest) return;
    const payload: CookRecipeRequest = { ...pendingRequest, recipe, generation_id: generationId };
    cookMutation.mutate(payload, {
      onSuccess: (entry) => {
        setCookedEntry({ id: entry.id, name: entry.name });
        // Cooking creates its own MealEntry (kind="cook_now"). If the user
        // already starred (and we have a savedEntry), the cooked row is a
        // separate entry — the saved one keeps its own state.
        if (!savedEntry) {
          setSavedEntry({ id: entry.id, isFavorite: entry.is_favorite });
        }
        // Close cook mode + drop its saved checklist only now that the server
        // confirmed — a failed cook leaves the overlay open for a retry.
        setCooking(false);
        try {
          localStorage.removeItem(COOKNOW_COOK_KEY);
        } catch {
          // ignore
        }
      },
    });
  };

  // Cookbook toggle on the in-memory Cook Now recipe.
  //
  //  * First star → POST /recipe/favorite creates the MealEntry, returns id.
  //  * Un-star    → DELETE /cookbook/{id} clears the bit + embedding.
  //  * Re-star    → POST /recipe/favorite again, which is a fresh insert.
  //                 We accept that "star → unstar → star" produces a new
  //                 row rather than reviving the old one; the cookbook
  //                 listing dedupes nothing, but the user paid for both
  //                 stars deliberately so it's their cookbook.
  const handleFavoriteToggle = (next: boolean) => {
    if (!recipe || !pendingRequest) return;
    if (next) {
      // meal_type and people_count come from `pendingRequest` — the frozen
      // request that produced `recipe` — NOT from live form state. The form
      // stays editable while the recipe is on screen, so reading `mealType`
      // here meant touching the select after generating sent a meal_type the
      // recipe disagreed with, and the server's `recipe.meal_type must match
      // meal_type` guard 400'd. handleCook has always spread pendingRequest;
      // this is the same rule. `people_count` is the quiet half of the same
      // bug: no 400, just the wrong servings stored on the cookbook row.
      favoriteRecipeMutation.mutate(
        {
          meal_type: pendingRequest.meal_type,
          people_count: pendingRequest.people_count,
          recipe,
          generation_id: generationId,
        },
        { onSuccess: (entry) => setSavedEntry({ id: entry.id, isFavorite: true }) },
      );
    } else if (savedEntry) {
      // Clear savedEntry entirely (not just isFavorite:false). The DELETE only
      // clears is_favorite (the row stays, see api/cookbook.py), but this card
      // no longer has anything to diverge from: clearing restores the Edit
      // affordance, and saving again creates a fresh row.
      removeFromCookbookMutation.mutate(savedEntry.id, {
        onSuccess: () => setSavedEntry(null),
      });
    }
  };

  const isFavorited = savedEntry?.isFavorite ?? false;
  const favoritePending = favoriteRecipeMutation.isPending || removeFromCookbookMutation.isPending;

  // What was sent, read from the request itself rather than the form.
  const sent = wait.shown ? generateMutation.variables : undefined;
  const asked = (req: SingleRecipeRequest): AskedRow[] => {
    // The server adds what is saved about whoever eats.
    const saved = savedAbout(eaterChoice.all.filter((e) => e.ticked), t);
    const diets = [...new Set([
      ...(req.diet_types ?? []).map((d) => t(`diet.${d}` as const)), ...saved.diets,
      ...(req.allergens ?? []).map((a) => t(`allergen.${a}` as const)), ...saved.allergens,
    ])];
    return [
      { label: t("cookNow.mealType"), value: t(`mealType.${req.meal_type}` as const) },
      { label: t("cookNow.people"), value: String(req.people_count) },
      ...(req.ingredients_to_use.length > 0
        ? [{ label: t("cookNow.feature"), value: req.ingredients_to_use.join(", ") }]
        : []),
      { label: t("generating.fridgeOnly"), value: t(req.stock_only ? "generating.yes" : "generating.no") },
      { label: t("form.dietTitle"), value: diets.length > 0 ? diets.join(", ") : t("form.dietNone") },
    ];
  };

  return (
    <div className={newForm.screen}>
      {/* Hidden, not unmounted: a failed run comes back to the form
          exactly as it was, folds and half-typed chips included. */}
      <div hidden={sent !== undefined || showResult}>
        <div className={newForm.screen}>
          <p ref={introRef} tabIndex={-1} className={newForm.intro}>{t("cookNow.intro")}</p>

          <div className={isMobile ? newForm.fields : `${newForm.fields} ${newForm.panel}`}>
            <div className={newForm.column}>
              <div className={newForm.row}>
                <label htmlFor={mealTypeId} className={newForm.rowLabel}>
                  {t("cookNow.mealType")}
                </label>
                <select
                  id={mealTypeId}
                  className={`${newForm.field} ${newForm.inline}`}
                  value={mealType}
                  onChange={(e) => setMealType(e.target.value as MealType)}
                >
                  {MEAL_TYPES.map((mt) => (
                    <option key={mt} value={mt}>{t(`mealType.${mt}` as const)}</option>
                  ))}
                </select>
              </div>
              <Stepper
                label={t("cookNow.people")}
                note={eaterChoice.childrenInPart && peopleCount === eaterChoice.portions ? t("eaters.childrenInPart") : undefined}
                value={peopleCount}
                min={1}
                max={10}
                onChange={(count) => setByHand({ count, who: eaterChoice.who })}
                fewerLabel={t("form.fewerPeople")}
                moreLabel={t("form.morePeople")}
              />
              <WhoEats choice={eaterChoice} />
            </div>

            <div className={newForm.column}>
              <div className={newForm.block}>
                {/* A label beside the field, not around it: wrapped, it addressed
                    the first chip's x, so a click on these words removed it. */}
                <label htmlFor={featureId} className={newForm.label}>
                  {t("cookNow.feature")}
                </label>
                <IngredientChipInput
                  id={featureId}
                  values={ingredientsToUse}
                  onChange={setIngredientsToUse}
                  suggestions={fridgeSuggestions}
                  placeholder={t("cookNow.featurePlaceholder")}
                  maxItems={FIELD_LIMITS.ingredientsToUse}
                />
                {isWide && soon.length > 0 && <p className={newForm.note}>{t("form.useUpPanelHint")}</p>}
              </div>
              <SwitchRow used="only_from_home" label={t("cookNow.stockOnly")} note={atHome.note} checked={stockOnly} onChange={setStockOnly} />
              <DietChoice
                dietTypes={dietTypes}
                allergens={allergens}
                onToggleDiet={toggleDietType}
                onToggleAllergen={toggleAllergen}
                traces={avoidTraces}
                onTraces={setAvoidTraces}
                unused={eaterChoice.unusedProfile}
              />
              <MoreWishes summary={t("form.moreCook")}>
                <div className={newForm.block}>
                  <label htmlFor={tastesId} className={newForm.label}>{t("cookNow.tastes")}</label>
                  <input
                    id={tastesId}
                    type="text"
                    className={newForm.field}
                    value={tastePreferences}
                    onChange={(e) => setTastePreferences(e.target.value)}
                    placeholder={t("cookNow.tastesPlaceholder")}
                  />
                  {/* See MealPlanner: free text can't be hard-capped, so state what
                      the server will do. Always rendered so it shifts nothing. */}
                  <div aria-live="polite" className={`${newForm.note} ${newForm.limit}`}>
                    {tasteCount > FIELD_LIMITS.tastePreferences
                      ? t("fields.tastesOverLimit", {
                          max: String(FIELD_LIMITS.tastePreferences),
                          count: String(tasteCount),
                        })
                      : ""}
                  </div>
                  <TastesLink />
                </div>
                {/* The avoid label binds by htmlFor: its InfoHint must sit OUTSIDE
                    the <label>, or the label would address two controls. */}
                <div className={newForm.block}>
                  <span className={newForm.label}>
                    <label htmlFor={avoidId}>{t("cookNow.avoid")}</label>
                    <InfoHint text={t("fields.avoidHint")} label={t("fields.avoidHintLabel")} />
                  </span>
                  <IngredientChipInput
                    id={avoidId}
                    values={avoid}
                    onChange={(next) => setAvoidIngredients(next.join(", "))}
                    suggestions={[]}
                    placeholder={t("cookNow.avoidPlaceholder")}
                    maxItems={FIELD_LIMITS.avoidIngredients}
                  />
                </div>
                <div className={newForm.block}>
                  <label htmlFor={noteId} className={newForm.label}>{t("cookNow.note")}</label>
                  <input
                    id={noteId}
                    type="text"
                    className={newForm.field}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t("cookNow.notePlaceholder")}
                    maxLength={200}
                  />
                </div>
              </MoreWishes>
            </div>
          </div>

          <div className={newForm.footer}>
            <HealthConsentCheckbox active={needsConsent} id="health-consent-cook" />
            <NotCookedFor choice={eaterChoice} />
            <button
              ref={generateRef}
              type="button"
              data-used="cook_now"
              onClick={() => atHome.start(handleGenerate)}
              disabled={generateMutation.isPending || (needsConsent && !healthConsent)}
              className={isMobile ? `${ui.primary} ${ui.tall} ${newForm.wide}` : ui.primary}
            >
              {generateMutation.isPending ? t("cookNow.generating") : t("cookNow.generate")}
            </button>
            {atHome.dialog}
            {generateMutation.isError && !(generateMutation.error instanceof PaywallError) && (
              <div role="alert" {...FEEDBACK_PRIVATE} className={ui.alert}>
                {generateMutation.error?.message ?? t("cookNow.generateFailed")}
              </div>
            )}
          </div>
        </div>
      </div>
      {sent && (
        <Generating
          title={t("generating.recipeTitle")}
          explainer={t("generating.recipeExplainer")}
          rows={asked(sent)}
          note={t("generating.recipeNote")}
          startedAt={generateMutation.submittedAt}
          calls={1}
          done={wait.done}
        />
      )}

      {recipe && !wait.done && (
        // The same article as a meal of the day (MealCard), so a recipe reads
        // the same wherever it came from. It waits while the wait's bar fills
        // up (useWaitScreen). Hidden, not unmounted, behind the form: cook
        // mode inside it can still be reopened from a running timer.
        <div hidden={!showResult}>
          <button type="button" onClick={backToForm} className={`${ui.secondary} ${newForm.back}`}>
            <span aria-hidden="true">‹ </span>{t("cookNow.newRecipe")}
          </button>
          <article className={isMobile ? card.article : `${card.article} ${card.wide}`}>
            <p className={card.meta}>
              <span>{mealTypeLabel(recipe.meal_type, recipe.meal_type_label)}</span>
              {recipe.total_time_minutes != null && <span>· {formatDuration(recipe.total_time_minutes)}</span>}
              {pendingRequest && <span>· {tn("meal.people", pendingRequest.people_count)}</span>}
            </p>
            <div className={card.titleRow}>
              <h3 ref={titleRef} tabIndex={-1} className={isMobile ? card.title : `${card.title} ${card.titleWide}`}>{recipe.name}</h3>
              <FavoriteHeart
                isFavorite={isFavorited}
                onToggle={handleFavoriteToggle}
                disabled={favoritePending}
              />
            </div>

            {/* Floating, not in the flow: under the heart it would push the
                actions at the end of the recipe down under the cursor (the CLS
                rule), and at the end it would be out of view of the heart. */}
            {(favoriteRecipeMutation.isError || removeFromCookbookMutation.isError) && (
              <FloatingAlert
                dismissLabel={t("cookNow.dismissError")}
                onDismiss={() => {
                  favoriteRecipeMutation.reset();
                  removeFromCookbookMutation.reset();
                }}
              >
                {favoriteRecipeMutation.isError
                  ? t("cookNow.favoriteFailed")
                  : t("cookNow.unfavoriteFailed")}
              </FloatingAlert>
            )}

            <AllergenEditWarning
              recipe
              warnings={checkEditMutation.data ?? []}
              unchecked={checkEditMutation.isError}
              onDismiss={checkEditMutation.reset}
            />

            {pastDatedLeftOut > 0 && <p className={card.notice}>{tn("expired.leftOut", pastDatedLeftOut)}</p>}

            {editing ? (
              <MealEditor
                meal={recipe}
                onSave={handleSaveEdit}
                onCancel={() => setEditing(false)}
              />
            ) : (
              <div className={isMobile ? undefined : card.columns}>
                <section>
                  <h4 className={card.sectionLabel}>{t("editor.ingredients")}</h4>
                  <IngredientsList ingredients={recipe.ingredients} />
                  {/* What was asked for, and what is saved about whoever it was
                      made for: a missing list is everybody. The ticks can have
                      changed since. */}
                  <TracesNote
                    traces={tracesOf([
                      pendingRequest,
                      ...eaterChoice.all
                        .filter((e) => (e.isPerson ? pendingRequest?.people : pendingRequest?.eaters)?.includes(e.id) ?? true)
                        .map((e) => e.profile),
                    ])}
                    className={card.notice}
                  />
                  {/* Saved or cooked, it keeps its place, so what is below
                      stays under the finger. */}
                  {!cooking && recipe.ingredients.length > 0 && (
                    <div className={card.missing} style={cookedEntry || savedEntry ? { visibility: "hidden" } : undefined}>
                      <button
                        type="button"
                        data-used="missing"
                        onClick={() => setMissing(true)}
                        // The recipe on its way to the server has to stay the one here.
                        disabled={favoriteRecipeMutation.isPending || cookMutation.isPending}
                        className={ui.secondary}
                      >
                        {t("missing.button")}
                      </button>
                    </div>
                  )}
                </section>
                <section>
                  <h4 className={card.sectionLabel}>{t("editor.steps")}</h4>
                  <RecipeSteps steps={recipe.steps} timerLabel={recipe.name} reopenKey={COOKNOW_COOK_KEY} />
                </section>
              </div>
            )}

            {missing && pendingRequest && (
              <MissingIngredients
                ingredients={recipe.ingredients}
                ask={(asked) => missingFromRecipe({ ...pendingRequest, recipe, ...asked }, writtenIn)}
                take={async (suggested) => {
                  setRecipe(suggested.recipe);
                  setGenerationId(suggested.suggestion_id);
                  cookMutation.reset(); // about the recipe before
                  // What an earlier edit brought in can still be there.
                  checkForAllergens(suggested.recipe);
                }}
                onClose={() => setMissing(false)}
              />
            )}

            {/* In the flow, not MealCard's sticky phone footer: that one sits at
                the bottom of a recipe screen with no tab bar, and here the tab
                bar and the feedback bubble would cover it. */}
            {!editing && !cooking && !cookedEntry && (
              <div className={card.actions}>
                {recipe.steps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      cookMutation.reset(); // clear any prior cook error so it can't bleed into this session
                      setEditing(false);
                      setCooking(true);
                    }}
                    className={isMobile ? `${ui.primary} ${ui.tall} ${card.grow}` : `${ui.primary} ${card.grow}`}
                  >
                    {t("meal.startCooking")}
                  </button>
                )}
                {/* One group, so a wrapping row never leaves the hint beside Edit. */}
                <span className={recipe.steps.length > 0 ? card.group : `${card.group} ${card.grow}`}>
                  <button
                    type="button"
                    onClick={handleCook}
                    disabled={cookMutation.isPending}
                    className={recipe.steps.length > 0 ? ui.secondary : `${ui.secondary} ${card.grow}`}
                  >
                    {cookMutation.isPending ? t("cookNow.saving") : t("meal.markCooked")}
                  </button>
                  <InfoHint text={t("cookNow.markCookedHint")} label={t("cookNow.markCookedHintLabel")} />
                </span>
                {!savedEntry && (
                  <button
                    type="button"
                    onClick={() => {
                      // A failed cook is about the recipe before the edit; left
                      // set, it would come back as a fresh alert on Save.
                      cookMutation.reset();
                      setEditing(true);
                    }}
                    className={ui.secondary}
                  >
                    {t("meal.edit")}
                  </button>
                )}
                {/* Last in the row, on a line of its own: the buttons above it
                    stay where the finger was. */}
                {cookMutation.isError && (
                  <p role="alert" className={card.error}>
                    {cookMutation.error?.message ?? t("cookNow.saveFailed")}
                  </p>
                )}
              </div>
            )}
            {/* Where the actions were, so it shows where the user clicked. */}
            {!editing && !cooking && cookedEntry && (
              <>
                <p ref={cookedRef} tabIndex={-1} className={card.state}>
                  ✓ {t("meal.cooked")}
                </p>
                <RestButton mealEntryId={cookedEntry.id} />
              </>
            )}

            {/* Fullscreen cooking overlay (portals to <body>). */}
            {cooking && (
              <CookMode
                meal={recipe}
                storageKey={COOKNOW_COOK_KEY}
                onDone={handleCook}
                onClose={() => setCooking(false)}
                doneLabel={t("meal.markCooked")}
                donePending={cookMutation.isPending}
                doneError={
                  cookMutation.isError
                    ? t("cookNow.cookFailed")
                    : null
                }
              />
            )}
          </article>
        </div>
      )}
    </div>
  );
}
