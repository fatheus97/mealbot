import { useEffect, useId, useRef, useState } from "react";
import { useAddMeal, useProposeMeal } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { MEAL_TYPES, lackingMeal, type MealType } from "../constants/mealTypes";
import type { MealPlanResponse, MealProposal } from "../types";
import { formatDuration } from "../utils/duration";
import { dayDateLabel, dayInSentence } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import { IngredientsList } from "./recipe/IngredientsList";
import { RecipeSteps } from "./recipe/RecipeSteps";
import styles from "./AddMeal.module.css";
import newForm from "./NewForm.module.css";

/** One more meal for a day of a running plan, for the people and wishes the
 *  plan was made for, or another one in place of a meal it has: what they say
 *  they feel like, or whatever Mealbot thinks of. The dish is shown first. With a
 *  yes it goes into the plan; with a no they may say what was wrong, and get
 *  another one, for as long as they like. */
export function AddMeal({ plan, planId, day, insteadOf, onAdded, onClose }: {
  plan: MealPlanResponse;
  planId: number;
  /** 0-based. */
  day: number;
  /** The meal of the day (0-based) to try another one for; it keeps its kind. */
  insteadOf?: number;
  /** With where in the day the new meal stands, and whether they said what they want. */
  onAdded: (index: number, now: MealPlanResponse, asked: boolean) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const typeId = useId();
  const propose = useProposeMeal();
  const add = useAddMeal();
  const [mealType, setMealType] = useState<MealType>(() => lackingMeal(plan.days, day));
  const old = insteadOf === undefined ? undefined : plan.days[day].meals[insteadOf];
  const wishId = useId();
  const [wish, setWish] = useState("");
  const [asked, setAsked] = useState(false);
  const [offer, setOffer] = useState<MealProposal | null>(null);
  const [refusing, setRefusing] = useState(false);
  const deciding = offer !== null && !refusing;

  // What they are to read or write next takes the focus from the button that is gone.
  const next = useRef<HTMLHeadingElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    if (offer) next.current?.focus();
  }, [offer, refusing]);

  const dayName = (index: number) => dayDateLabel(plan.start_date, index, locale) ?? t("planner.day", { n: index + 1 });
  const later = plan.days.flatMap(({ meals }, index) => (
    old && meals.some(({ leftover_of: of }) => of?.day_index === day && of.meal_index === insteadOf) ? [dayName(index)] : []
  ));

  const back = () => {
    propose.reset(); // or an old failure would stand there at the next no
    setRefusing(false);
  };

  // One dialog all the way: the same component in the same place, so its focus stays inside.
  if (deciding) {
    const { meal } = offer;
    return (
      <ConfirmDialog
        title={t("addMeal.offerTitle")}
        message={t("addMeal.offerMessage")}
        confirmLabel={t("addMeal.yes")}
        loadingLabel={t("addMeal.saving")}
        cancelLabel={t("addMeal.no")}
        destructive={false}
        loading={add.isPending}
        error={add.error?.message ?? null}
        onCancel={() => { add.reset(); setRefusing(true); }}
        // Not the callback of mutate(): the plan with the new meal arrives first,
        // and the dialog for the old one is gone before that would run.
        onConfirm={() => void add.mutateAsync({ planId, day, proposal: offer.proposal }).then((now) => {
          // By its name too: somebody at home may have put another one into this day meanwhile.
          const had = new Set(plan.entry_ids?.[day]);
          const index = (now.entry_ids?.[day] ?? []).findIndex((id, i) => !had.has(id) && now.days[day].meals[i].name === meal.name);
          onAdded(Math.max(0, index), now, asked);
        }, () => undefined)}
      >
        <div className={styles.offer}>
          <h4 ref={next} tabIndex={-1} className={styles.name}>{meal.name}</h4>
          {meal.total_time_minutes != null && <p className={newForm.note}>{formatDuration(meal.total_time_minutes)}</p>}
          <IngredientsList ingredients={meal.ingredients} />
          <details className={styles.steps}>
            <summary>{t("editor.steps")}</summary>
            <RecipeSteps steps={meal.steps} />
          </details>
          <button type="button" disabled={add.isPending} onClick={onClose} className={`${newForm.link} ${styles.leave}`}>
            {t("addMeal.leave")}
          </button>
        </div>
      </ConfirmDialog>
    );
  }

  const said = wish.trim() || undefined;
  return (
    <ConfirmDialog
      title={t(offer ? "addMeal.againTitle" : old ? "addMeal.anotherTitle" : "addMeal.title")}
      message={offer
        ? t("addMeal.againMessage", { name: offer.meal.name })
        : old
          ? t("addMeal.anotherMessage", { name: old.name })
          : t("addMeal.message", { day: dayInSentence(plan.start_date, day, locale, true) ?? dayName(day) })}
      confirmLabel={t(offer ? "addMeal.again" : "addMeal.confirm")}
      loadingLabel={t("addMeal.making")}
      destructive={false}
      loading={propose.isPending}
      error={propose.error?.message ?? null}
      // Escape or a tap beside it must not throw away a dish and the words they typed.
      cancelLabel={offer ? t("addMeal.back") : undefined}
      onCancel={offer ? back : onClose}
      onConfirm={() => propose.mutate({
        planId, day, mealType: old?.meal_type ?? mealType, contentVersion: plan.content_version ?? "", insteadOf,
        wish: said, rejected: offer?.proposal,
      }, {
        onSuccess: (made) => {
          setOffer(made);
          setAsked(asked || !!said);
          setWish("");
          setRefusing(false);
        },
      })}
    >
      {(old || offer) && <div className={`${newForm.block} ${newForm.asked}`}>
        <label htmlFor={wishId} className={newForm.label}>{t(offer ? "addMeal.wrong" : "addMeal.wish")}</label>
        <textarea
          id={wishId}
          ref={next}
          className={newForm.field}
          rows={3}
          value={wish}
          maxLength={FIELD_LIMITS.mealWish}
          placeholder={t(offer ? "addMeal.wrongPlaceholder" : "addMeal.wishPlaceholder")}
          aria-describedby={`${wishId}-note${later.length ? ` ${wishId}-later` : ""}`}
          disabled={propose.isPending}
          onChange={(e) => setWish(e.target.value)}
        />
        <p id={`${wishId}-note`} className={newForm.note}>{asked && `${t("addMeal.stillCounts")} `}{t("addMeal.wishNote")}</p>
        {later.length > 0 && <p id={`${wishId}-later`} className={newForm.note}>
          {t("addMeal.anotherRest", { days: new Intl.ListFormat(locale).format(later) })}
        </p>}
        {offer && <button type="button" disabled={propose.isPending} onClick={onClose} className={`${newForm.link} ${styles.leave}`}>
          {t("addMeal.leave")}
        </button>}
      </div>}
      {!old && !offer && <div className={newForm.row}>
        <label htmlFor={typeId} className={newForm.rowLabel}>{t("cookNow.mealType")}</label>
        <select
          id={typeId}
          className={`${newForm.field} ${newForm.inline}`}
          value={mealType}
          disabled={propose.isPending}
          onChange={(e) => setMealType(e.target.value as MealType)}
        >
          {MEAL_TYPES.map((mt) => <option key={mt} value={mt}>{t(`mealType.${mt}` as const)}</option>)}
        </select>
      </div>}
    </ConfirmDialog>
  );
}
