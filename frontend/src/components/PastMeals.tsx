import { useEffect, useRef, useState, type RefObject } from "react";
import { useAuth } from "../contexts/AuthContext";
import { canSaveMeals } from "../health/appleHealth";
import { useCookPastMeals, usePastMeals } from "../hooks/useServerState";
import { useTodayISO } from "../hooks/useTodayISO";
import { focusIfLost } from "../hooks/useWait";
import { useI18n, useMealTypeLabel } from "../i18n";
import ui from "../theme/ui.module.css";
import { dayShortParts } from "../utils/planDates";
import { ConfirmDialog } from "./ConfirmDialog";
import styles from "./MissingIngredients.module.css";

const NOT_COOKED_KEY = "mealbot_past_meals_not_cooked";

/** The meals this device was told were not cooked. */
function readNotCooked(): number[] {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(NOT_COOKED_KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id) => typeof id === "number") : [];
  } catch {
    return [];
  }
}

/**
 * On the fridge: meals of past days nobody marked as cooked. The list still
 * has their food, so somebody who cooks without marking would see a fridge
 * that never empties. Asks once: what is ticked is marked as cooked and its
 * food goes, the rest is not asked about again on this device.
 */
export function PastMeals({ focusAfter }: { focusAfter: RefObject<HTMLElement | null> }) {
  const { t, tn, locale } = useI18n();
  const mealTypeLabel = useMealTypeLabel();
  const { userId } = useAuth();
  const { data } = usePastMeals(userId, useTodayISO());
  const cook = useCookPastMeals();
  const [notCooked, setNotCooked] = useState(readNotCooked);
  // The meals asked about and the ones unticked; null while nothing is asked.
  const [asking, setAsking] = useState<{ meals: NonNullable<typeof data>; unticked: number[] } | null>(null);

  const open = (data ?? []).filter((m) => !notCooked.includes(m.meal_entry_id));

  // The notice goes with the answer, its button and the focus included.
  const answered = useRef(false);
  const shown = open.length > 0 || asking !== null;
  useEffect(() => {
    if (shown || !answered.current) return;
    answered.current = false;
    focusIfLost(focusAfter.current);
  }, [shown, focusAfter]);

  if (!shown) return null;

  const save = () => {
    if (!asking) return;
    const { meals, unticked } = asking;
    const done = () => {
      answered.current = true;
      // Only meals still on the list, so what is kept never grows.
      const kept = [...notCooked, ...unticked].filter((id) => data?.some((m) => m.meal_entry_id === id));
      setNotCooked(kept);
      setAsking(null);
      try {
        window.localStorage.setItem(NOT_COOKED_KEY, JSON.stringify(kept));
      } catch {
        // Storage blocked: asked again after a reload.
      }
    };
    const cooked = meals.map((m) => m.meal_entry_id).filter((id) => !unticked.includes(id));
    if (cooked.length > 0) cook.mutate(cooked, { onSuccess: done });
    else done();
  };

  return (
    <>
      <div className={`${ui.banner} ${ui.bannerPlain}`} style={{ margin: 0 }}>
        <span>{tn("pastMeals.notice", open.length)}</span>
        <button
          type="button"
          onClick={() => {
            cook.reset();
            setAsking({ meals: open, unticked: [] });
          }}
          className={`${ui.secondary} ${ui.bannerAction}`}
        >
          {t("pastMeals.open")}
        </button>
      </div>
      {asking && (
        <ConfirmDialog
          title={t("pastMeals.title")}
          message={[t("pastMeals.message"), ...(canSaveMeals() ? [t("pastMeals.notInHealth")] : [])].join(" ")}
          confirmLabel={t("pastMeals.save")}
          loadingLabel={t("pastMeals.saving")}
          loading={cook.isPending}
          destructive={false}
          error={cook.isError ? t("pastMeals.failed") : null}
          onConfirm={save}
          onCancel={() => setAsking(null)}
        >
          <ul className={styles.foods}>
            {asking.meals.map(({ meal_entry_id: id, day, meal_type, name }) => {
              const on = dayShortParts(day, 0, locale);
              return (
                <li key={id}>
                  <label className={styles.food}>
                    <input
                      type="checkbox"
                      checked={!asking.unticked.includes(id)}
                      disabled={cook.isPending}
                      onChange={() =>
                        setAsking({
                          ...asking,
                          unticked: asking.unticked.includes(id)
                            ? asking.unticked.filter((n) => n !== id)
                            : [...asking.unticked, id],
                        })
                      }
                    />
                    <span>
                      <span className={ui.eyebrow}>{on && `${on.weekday} ${on.date} · `}{mealTypeLabel(meal_type)}</span>
                      <br />
                      {name}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
