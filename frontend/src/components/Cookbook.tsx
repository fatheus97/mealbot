import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useCookbook, useCookRecipe, useRemoveFromCookbook } from "../hooks/useServerState";
import { IngredientsList } from "./recipe/IngredientsList";
import { RecipeSteps } from "./recipe/RecipeSteps";
import { AllergenRecipeNote } from "./AllergenEditWarning";
import { CookMode } from "./recipe/CookMode";
import { ConfirmDialog } from "./ConfirmDialog";
import { NotChecked } from "./NotChecked";
import { InfoHint } from "./InfoHint";
import { Stepper } from "./NewFormParts";
import { RestButton } from "./Rests";
import { HEART_PATH } from "./FavoriteHeart";
import { mealTypeLabel, toMealType } from "../constants/mealTypes";
import { useReopenTarget } from "../contexts/CookTimerContext";
import { headCount, useEaterChoice } from "../hooks/useEaterChoice";
import { useIsMobile } from "../hooks/useIsMobile";
import { usePreferencesStore } from "../store/usePreferencesStore";
import type { CookbookItem, CookRecipeRequest } from "../types";
import { useI18n, type I18n } from "../i18n";
import { formatAmount } from "../utils/pieces";
import { formatDuration } from "../utils/duration";
import ui from "../theme/ui.module.css";
import card from "./MealCard.module.css";
import styles from "./Cookbook.module.css";

/** Cook mode's saved step for one saved recipe. */
const cookKey = (item: CookbookItem) => `cookmode:cookbook:${item.meal_entry_id}`;

// Matches the servings Stepper's own bounds below. A peopleCount outside this
// range (the store predates the 1-10 validation, or was edited directly)
// would otherwise start the stepper showing a value its own min/max disagree
// with.
const SERVINGS_MIN = 1;
const SERVINGS_MAX = 10;
const clampServings = (count: number) => Math.min(SERVINGS_MAX, Math.max(SERVINGS_MIN, count));

/**
 * Cooking a saved recipe is Cook Now with the recipe already written: the same
 * POST /recipe/cook records it as a cooked one-meal plan and takes its
 * ingredients, spices aside, off the fridge. Nothing asked for the request's
 * fields here, so they stay empty and the eaters are every member, as an
 * untouched Cook Now form sends; the people count is the planner's.
 */
function cookRequest(item: CookbookItem, peopleCount: number): CookRecipeRequest {
  return {
    meal_type: toMealType(item.meal_type),
    people_count: peopleCount,
    taste_preferences: [],
    avoid_ingredients: [],
    ingredients_to_use: [],
    stock_only: false,
    note: null,
    recipe: {
      name: item.name,
      meal_type: item.meal_type,
      meal_type_label: item.meal_type_label,
      total_time_minutes: item.total_time_minutes,
      ingredients: item.ingredients,
      steps: item.steps,
    },
    generation_id: null,
  };
}

/** The whole recipe as plain text — for pasting elsewhere (another app, an
 *  LLM, a message), not for re-importing, so it needs no particular shape.
 *  Always in grams, regardless of the "show pieces" preference: a precise,
 *  unambiguous number travels better outside the app than an approximation.
 */
function recipeToText(item: CookbookItem, { t, tn }: I18n): string {
  const lines = [item.name];
  if (item.total_time_minutes != null) lines.push(formatDuration(item.total_time_minutes));
  lines.push("", t("cookbook.ingredients"));
  for (const ing of item.ingredients) {
    lines.push(`- ${ing.name}: ${formatAmount(ing.quantity_grams, ing, false, { t, tn }).text}`);
  }
  lines.push("", t("cookbook.steps"));
  item.steps.forEach((step, i) => lines.push(`${i + 1}. ${step}`));
  return lines.join("\n");
}

/** Copies `text` where the Clipboard API is missing or refused, as in some
 *  apps' built-in browsers. False when that does not work either. */
function copyWithoutClipboard(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true; // no keyboard on a phone
  area.style.position = "fixed"; // no scroll to it
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length); // iOS: select() does nothing on a read-only field
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/**
 * The cookbook (boards P-Cookbook and D-Cookbook), a section of Plans: the
 * saved recipes by meal type, searchable. A desktop reads the picked recipe
 * beside the list, the first one until another is picked; a phone opens it in
 * the list's place under a back bar. Either one cooks it in cook mode (B5).
 */
export function Cookbook() {
  const i18n = useI18n();
  const { t, tn } = i18n;
  const isMobile = useIsMobile();
  const headingId = useId();
  const titleId = useId();
  const [picked, setPicked] = useState<CookbookItem | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<CookbookItem | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const recipeRef = useRef<HTMLElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // Where focus lands when a phone comes back to the list: the row of the
  // recipe it read, or the search field when that recipe was just removed.
  // Only a phone sets it, so crossing 640px never replays a desktop's.
  const returnTo = useRef<number | "search" | null>(null);

  // 250ms debounce keeps the API quiet while the user types.
  useEffect(() => {
    const id = setTimeout(() => setQuery(searchInput.trim()), 250);
    return () => clearTimeout(id);
  }, [searchInput]);

  const {
    data, isLoading, isError, isPlaceholderData,
    hasNextPage, fetchNextPage, isFetchingNextPage, isFetchNextPageError,
  } = useCookbook({ q: query || undefined });
  const removeMutation = useRemoveFromCookbook();
  const cookMutation = useCookRecipe();
  const { peopleCount: byHand, peopleCountFor } = usePreferencesStore();
  const peopleCount = headCount(useEaterChoice(), byHand, peopleCountFor);
  // The recipe open in cook mode, and the one last marked cooked here.
  const [cooking, setCooking] = useState<CookbookItem | null>(null);
  const [cookedId, setCookedId] = useState<number | null>(null);
  // The meal that cooking made: what is left is said of it, not of the recipe.
  const [cookedEntry, setCookedEntry] = useState<number | null>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const cookedRef = useRef<HTMLParagraphElement>(null);
  // The rows on screen when "Show more" was pressed, until that load ends.
  const shownBefore = useRef<Set<number> | null>(null);

  const groups = useMemo(() => {
    const map = new Map<string, CookbookItem[]>();
    for (const item of data?.items ?? []) {
      const label = mealTypeLabel(item.meal_type, item.meal_type_label);
      map.set(label, [...(map.get(label) ?? []), item]);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  // The pick as the latest list has it. A search that leaves it out shows a
  // desktop its first match rather than a recipe the list no longer holds.
  const fresh = picked && data?.items.find((item) => item.meal_entry_id === picked.meal_entry_id);
  const shown = isMobile ? (fresh ?? picked) : (fresh ?? groups[0]?.[1][0] ?? null);
  const canCook = shown != null && shown.steps.length > 0;

  // Servings shown for the recipe's ingredients — display only (Start cooking
  // always debits the recipe's own stored grams, never these). Defaults to
  // the planner's people count, the household's one notion of "how many this
  // feeds"; adjusting it just scales what's shown. Both this and a lingering
  // "Copied" below must not carry from one recipe to the next, so they reset
  // together, during render rather than an effect (as PlanDraft's seenSpot
  // does), the moment a different recipe is opened.
  // clampServings always returns a value in [SERVINGS_MIN, SERVINGS_MAX], so
  // this is also the scale's denominator below — never the raw peopleCount,
  // which could be out of that range (or 0) for a stored value that predates
  // its validation. Using the same clamped number for both keeps "at the
  // default, scale is exactly 1" true regardless.
  const defaultServings = clampServings(peopleCount);
  // The default too: it arrives with the household, or moves with who is ticked.
  const seen = `${shown?.meal_entry_id ?? null} ${defaultServings}`;
  const [seenBefore, setSeenBefore] = useState(seen);
  const [servings, setServings] = useState(defaultServings);
  const [copied, setCopied] = useState<"cookbook.copied" | "cookbook.copyFailed" | null>(null);
  if (seen !== seenBefore) {
    setSeenBefore(seen);
    setServings(defaultServings);
    setCopied(null);
  }
  const scale = servings / defaultServings;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyRecipe = async (item: CookbookItem) => {
    const text = recipeToText(item, i18n);
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = copyWithoutClipboard(text);
    }
    setCopied(ok ? "cookbook.copied" : "cookbook.copyFailed");
  };

  const startCooking = (item: CookbookItem) => {
    cookMutation.reset(); // the last attempt's error belongs to that one
    setCooking(item);
  };
  // A timer started from this recipe's steps leads the bubble back into its
  // cook mode, while it is the recipe on screen.
  useReopenTarget(shown ? cookKey(shown) : "", () => shown && startCooking(shown), canCook);

  // Focus goes back to where cook mode was opened from, as the overlay that
  // held it leaves.
  const closeCooking = () => {
    setCooking(null);
    startRef.current?.focus({ preventScroll: true });
  };

  // A failed cook keeps the overlay and its saved step for a retry. Closed
  // while the request ran, the focus stays where the user has put it.
  const finishCooking = () => {
    const item = cooking;
    if (!item) return;
    cookMutation.mutate(cookRequest(item, peopleCount), {
      onSuccess: (entry) => {
        try {
          localStorage.removeItem(cookKey(item));
        } catch {
          // storage unavailable: nothing was saved either
        }
        flushSync(() => {
          setCooking(null);
          setCookedId(item.meal_entry_id);
          setCookedEntry(entry.id);
        });
        if (document.activeElement === document.body) cookedRef.current?.focus({ preventScroll: true });
      },
    });
  };

  // A new recipe opens at its top: the desktop pane scrolls inside, and React
  // keeps the same element (and its scrollTop) from one recipe to the next.
  useLayoutEffect(() => {
    if (recipeRef.current) recipeRef.current.scrollTop = 0;
  }, [shown?.meal_entry_id]);

  // On a pick, or a pick crossing 640px. A desktop brings the recipe into
  // view where it wrapped below the list (641px to about 1010px); beside the
  // list it sticks in view, and scrolling there would move the list under
  // the cursor. A phone swaps the list for the recipe and back, so focus
  // moves with it: otherwise it falls to the page with the control that held
  // it, which the swap unmounts (WCAG 2.4.3). Crossing back to a desktop
  // unmounts the phone's Back button, so focus goes to the pick's row.
  useEffect(() => {
    if (!isMobile) {
      // A removal that finished after a phone turned into a desktop may have
      // left a phone's return target; a later crossing must not act on it.
      returnTo.current = null;
      if (!picked) return;
      const recipe = recipeRef.current;
      const list = listRef.current;
      if (recipe && list && recipe.getBoundingClientRect().top >= list.getBoundingClientRect().bottom) {
        recipe.scrollIntoView({ block: "nearest" });
      }
      if (document.activeElement === document.body) {
        list?.querySelector<HTMLElement>(`[data-entry="${picked.meal_entry_id}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    if (picked) {
      window.scrollTo(0, 0);
      backRef.current?.focus({ preventScroll: true });
    } else if (returnTo.current != null) {
      const id = returnTo.current;
      returnTo.current = null;
      const row = id === "search" ? null : listRef.current?.querySelector<HTMLElement>(`[data-entry="${id}"]`);
      (row ?? searchRef.current)?.focus();
    }
  }, [picked, isMobile]);

  const back = () => {
    returnTo.current = picked?.meal_entry_id ?? null;
    setPicked(null);
  };

  const showMore = () => {
    if (isFetchingNextPage || !data) return;
    const before = new Set(data.items.map((item) => item.meal_entry_id));
    shownBefore.current = before;
    // A failed load leaves focus on the button, still there to retry.
    void fetchNextPage().then(({ isError }) => {
      if (isError && shownBefore.current === before) shownBefore.current = null;
    });
  };

  // A loaded page lands across the meal-type groups, and the last one takes
  // "Show more" away with focus on it: focus goes to the first new row, in
  // list order. Keyed on the data, as a quick answer can arrive in the same
  // render as the fetch that asked for it.
  useEffect(() => {
    const before = shownBefore.current;
    if (!before || isFetchingNextPage) return;
    shownBefore.current = null;
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [];
    Array.from(rows).find((row) => !before.has(Number(row.dataset.entry)))?.focus();
  }, [data, isFetchingNextPage]);

  // Escape on a phone's recipe goes back to the list, like the back bar. Not
  // while any dialog is open (the confirm dialog, which lets Escape through
  // during a removal, or the feedback form), wherever focus fell inside it;
  // nor when focus sits in another layer of the page. A dialog left pending on
  // a hidden screen does not count: screens and their dialogs stay mounted
  // under `hidden`, and a ConfirmDialog carries its own.
  useEffect(() => {
    if (!isMobile || !picked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const modals = document.querySelectorAll('[aria-modal="true"]');
      if (Array.from(modals).some((el) => !el.closest("[hidden]"))) return;
      const target = e.target as Node;
      if (target !== document.body && !sectionRef.current?.contains(target)) return;
      returnTo.current = picked.meal_entry_id;
      setPicked(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMobile, picked]);

  const cancelRemove = () => {
    if (removeMutation.isPending) return;
    setPendingRemoval(null);
    removeMutation.reset();
  };

  const confirmRemove = () => {
    if (!pendingRemoval) return;
    const target = pendingRemoval;
    removeMutation.mutate(target.meal_entry_id, {
      onSuccess: () => {
        setPendingRemoval(null);
        // The recipe on screen is gone: a phone returns to the list, a
        // desktop to the first recipe. The list refetches on its own.
        if (picked?.meal_entry_id === target.meal_entry_id) {
          if (isMobile) returnTo.current = "search";
          setPicked(null);
        }
      },
    });
  };

  const removing = (item: CookbookItem) =>
    removeMutation.isPending && removeMutation.variables === item.meal_entry_id;

  const confirm = pendingRemoval && (
    <ConfirmDialog
      title={t("cookbook.removeTitle")}
      message={t("cookbook.removeBody", { name: pendingRemoval.name })}
      confirmLabel={t("cookbook.remove")}
      loadingLabel={t("cookbook.removing")}
      loading={removeMutation.isPending}
      error={removeMutation.isError ? t("cookbook.removeFailed") : null}
      onConfirm={confirmRemove}
      onCancel={cancelRemove}
    />
  );

  const recipe = shown && (
    <article
      ref={recipeRef}
      aria-labelledby={titleId}
      className={isMobile ? card.article : `${card.article} ${card.wide} ${styles.recipe}`}
    >
      <p className={card.meta}>
        <span>{mealTypeLabel(shown.meal_type, shown.meal_type_label)}</span>
        {shown.total_time_minutes != null && <span>· {formatDuration(shown.total_time_minutes)}</span>}
      </p>
      <h3 id={titleId} className={isMobile ? card.title : `${card.title} ${card.titleWide}`}>
        {shown.name}
      </h3>
      <AllergenRecipeNote warnings={shown.allergen_warnings ?? []} className={card.notice} />
      <div className={isMobile ? undefined : card.columns}>
        <section>
          <h4 className={card.sectionLabel}>{t("cookbook.ingredients")}</h4>
          <Stepper
            label={t("cookbook.servings")}
            value={servings}
            min={SERVINGS_MIN}
            max={SERVINGS_MAX}
            onChange={setServings}
            fewerLabel={t("cookbook.fewerServings")}
            moreLabel={t("cookbook.moreServings")}
          />
          <IngredientsList ingredients={shown.ingredients} scale={scale} />
        </section>
        <section>
          <h4 className={card.sectionLabel}>{t("cookbook.steps")}</h4>
          <RecipeSteps steps={shown.steps} timerLabel={shown.name} reopenKey={cookKey(shown)} />
        </section>
      </div>
      <div className={`${card.actions} ${styles.actions}`}>
        {canCook && (
          // The hint says what "Mark as cooked" at the end of cook mode does,
          // the same endpoint and words as on a Cook Now recipe.
          <span className={`${card.group} ${card.grow}`}>
            <button
              ref={startRef}
              type="button"
              data-used="cook_mode"
              onClick={() => startCooking(shown)}
              title={t("meal.startCookingTitle")}
              className={isMobile ? `${ui.primary} ${ui.tall} ${card.grow}` : `${ui.primary} ${card.grow}`}
            >
              {t("meal.startCooking")}
            </button>
            <InfoHint text={t("cookNow.markCookedHint")} label={t("cookNow.markCookedHintLabel")} />
          </span>
        )}
        <button
          type="button"
          data-used="copy_recipe"
          onClick={() => void copyRecipe(shown)}
          aria-label={t("cookbook.copyLabel")}
          className={ui.secondary}
        >
          {t(copied ?? "cookbook.copy")}
        </button>
        <button
          type="button"
          onClick={() => setPendingRemoval(shown)}
          disabled={removing(shown)}
          className={`${ui.secondary} ${styles.removeButton}`}
        >
          <Heart off />
          {removing(shown) ? t("cookbook.removing") : t("cookbook.removeFromCookbook")}
        </button>
        {cookedId === shown.meal_entry_id && (
          <p ref={cookedRef} tabIndex={-1} className={card.state}>
            ✓ {t("meal.cooked")}
          </p>
        )}
        {cookedId === shown.meal_entry_id && cookedEntry !== null && <RestButton mealEntryId={cookedEntry} />}
      </div>
    </article>
  );

  // Full screen over either device's layout (it portals to <body>).
  const cookMode = cooking && (
    <CookMode
      meal={cooking}
      storageKey={cookKey(cooking)}
      mealEntryId={cooking.meal_entry_id}
      onDone={finishCooking}
      onClose={closeCooking}
      doneLabel={t("meal.markCooked")}
      donePending={cookMutation.isPending}
      doneError={cookMutation.isError ? t("meal.cookFailed") : null}
    />
  );

  if (isMobile && recipe) {
    return (
      <section ref={sectionRef} aria-labelledby={headingId} className={styles.cookbook}>
        <div className={ui.subBar}>
          <button ref={backRef} type="button" onClick={back} aria-label={t("cookbook.back")} className={ui.iconButton}>
            <span aria-hidden="true">‹</span>
          </button>
          <h2 id={headingId} className={ui.subTitle}>{t("cookbook.title")}</h2>
        </div>
        <NotChecked />
        {recipe}
        {confirm}
        {cookMode}
      </section>
    );
  }

  const count = data && data.items.length > 0 && <p className={ui.eyebrow}>{tn("cookbook.count", data.total)}</p>;

  const list = (
    <div ref={listRef} className={styles.list}>
      <div className={styles.search}>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          className={styles.searchIcon}
        >
          <circle cx="10.5" cy="10.5" r="6" />
          <path d="M15 15l5 5" />
        </svg>
        <input
          ref={searchRef}
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          aria-label={t("cookbook.search")}
          placeholder={t("cookbook.search")}
          className={styles.searchInput}
        />
      </div>
      {isMobile && count}
      {count && !query && <p className={styles.muted}>{t("cookbook.inPlans")}</p>}
      {isLoading && <p className={styles.muted}>{t("cookbook.loading")}</p>}
      {/* Only with no list to show: a failed background refresh keeps it. */}
      {isError && !data && <p role="alert" className={ui.alert}>{t("cookbook.loadFailed")}</p>}
      {/* While a new search runs the last results stay (placeholder data), so
          "empty" is only said of results that belong to the current query. */}
      {data && data.items.length === 0 && !isPlaceholderData && (
        <div className={styles.empty}>
          <p>{query ? t("cookbook.noMatches") : t("cookbook.empty")}</p>
          {!query && <p className={styles.muted}>{t("cookbook.emptyHint")}</p>}
        </div>
      )}
      {groups.map(([label, recipes]) => (
        <div key={label}>
          <h3 className={`${ui.eyebrow} ${styles.groupLabel}`}>
            {isMobile ? `${label} · ${recipes.length}` : label}
          </h3>
          <ul className={styles.rows}>
            {recipes.map((item) => (
              <li key={item.meal_entry_id} className={styles.row}>
                <button
                  type="button"
                  data-entry={item.meal_entry_id}
                  // A desktop row picks the recipe beside it; a phone's opens it.
                  aria-pressed={isMobile ? undefined : shown?.meal_entry_id === item.meal_entry_id}
                  onClick={() => setPicked(item)}
                  className={styles.open}
                >
                  <span className={styles.name}>{item.name}</span>
                  {item.total_time_minutes != null && (
                    <span className={styles.meta}>{formatDuration(item.total_time_minutes)}</span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={t("cookbook.removeNamed", { name: item.name })}
                  title={t("cookbook.removeLabel")}
                  onClick={() => setPendingRemoval(item)}
                  disabled={removing(item)}
                  className={styles.heart}
                >
                  <Heart />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {/* False over a new search's placeholder: it reads the new query's own pages. */}
      {hasNextPage && (
        <>
          {isFetchNextPageError && <p role="alert" className={ui.alert}>{t("cookbook.moreFailed")}</p>}
          <button type="button" onClick={showMore} aria-busy={isFetchingNextPage} className={ui.secondary}>
            {isFetchingNextPage ? t("cookbook.loading") : t("cookbook.showMore")}
          </button>
        </>
      )}
    </div>
  );

  return (
    <section ref={sectionRef} aria-labelledby={headingId} className={isMobile ? `${styles.cookbook} ${styles.phone}` : styles.cookbook}>
      {isMobile ? (
        <h2 id={headingId} className={ui.srOnly}>{t("cookbook.title")}</h2>
      ) : (
        <header>
          {count}
          <h2 id={headingId} className={styles.title}>{t("cookbook.title")}</h2>
        </header>
      )}
      <NotChecked />
      {isMobile ? (
        list
      ) : (
        <div className={styles.split}>
          {list}
          {recipe}
        </div>
      )}
      {confirm}
      {cookMode}
    </section>
  );
}

/** The saved heart (filled), or "unsave" (outlined and struck through). */
function Heart({ off = false }: { off?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill={off ? "none" : "currentColor"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={HEART_PATH} />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}
