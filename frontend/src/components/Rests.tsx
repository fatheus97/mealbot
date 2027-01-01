import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useRests, useSetRest } from "../hooks/useServerState";
import { useTodayISO } from "../hooks/useTodayISO";
import { focusIfLost } from "../hooks/useWait";
import { useI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import type { Rest } from "../types";
import { addDaysISO } from "../utils/planDates";
import { LEFTOVER_KEEP_KEY } from "../utils/leftovers";
import { ConfirmDialog } from "./ConfirmDialog";
import { Menu } from "./Menu";
import { Stepper, SwitchRow } from "./NewFormParts";
import styles from "./Rests.module.css";

/** What the server takes (SetRestRequest). */
const MOST = 20;

/** What is left of meals already cooked, first what has to go first, so that
 *  nobody forgets it at the back of the fridge. Today shows what is in the
 *  fridge; what waits in the freezer for weeks is only in the fridge screen. */
export function Rests({ kept = "both" }: { kept?: "fridge" | "freezer" | "both" }) {
  const { t, tn } = useI18n();
  const { userId } = useAuth();
  const all = useRests(userId).data ?? [];
  const rests = kept === "both" ? all : all.filter((rest) => (rest.until === null) === (kept === "freezer"));
  const set = useSetRest();
  const today = useTodayISO();
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  // A line that goes takes the pressed button with it: the focus to the title then.
  const leaving = useRef(false);
  useEffect(() => {
    if (leaving.current) focusIfLost(title.current);
    leaving.current = false;
  }, [rests.length]);
  if (rests.length === 0) return null;

  const put = (rest: Rest, portions: number, frozen = rest.until === null) => {
    if (set.isPending) return;
    leaving.current = portions === 0 || frozen !== (rest.until === null);
    set.mutate({ mealEntryId: rest.meal_entry_id, portions, frozen });
  };
  const when = ({ until }: Rest) =>
    t(until === null ? "rests.frozen" : until < today ? "rests.late" : until === today ? "rests.today"
      : until === addDaysISO(today, 1) ? "rests.tomorrow" : "rests.twoDays");

  return (
    <section aria-labelledby={id} className={styles.rests}>
      <h2 id={id} ref={title} tabIndex={-1} className={ui.eyebrow}>{t(kept === "freezer" ? "rests.titleFreezer" : "rests.title")}</h2>
      <ul>
        {rests.map((rest) => {
          const urgent = rest.until !== null && rest.until <= today;
          const late = rest.until !== null && rest.until < today;
          return (
            <li key={rest.meal_entry_id}>
              <span className={styles.what}>
                <span id={`${id}-${rest.meal_entry_id}`} className={styles.name}>{rest.name}</span>
                <span className={urgent ? styles.urgent : styles.when}>{tn("rests.portions", rest.portions)} · {when(rest)}</span>
              </span>
              {/* One tap for the usual end; the others behind the dots. */}
              <span className={styles.actions}>
                <button
                  type="button"
                  aria-describedby={`${id}-${rest.meal_entry_id}`}
                  aria-disabled={set.isPending}
                  onClick={() => put(rest, late ? 0 : rest.portions - 1)}
                  className={ui.secondary}
                >
                  {t(late ? "rests.thrown" : rest.portions > 1 ? "rests.eatenOne" : "rests.eaten")}
                </button>
                <Menu label={t("rests.more", { name: rest.name })}>
                  {rest.until !== null && !late && (
                    <button type="button" onClick={() => put(rest, rest.portions, true)} className={ui.menuItem}>{t("rests.freeze")}</button>
                  )}
                  {(late || rest.portions > 1) && (
                    <button type="button" onClick={() => put(rest, 0)} className={ui.menuItem}>{t("rests.eatenAll")}</button>
                  )}
                  {!late && <button type="button" onClick={() => put(rest, 0)} className={ui.menuItem}>{t("rests.thrown")}</button>}
                </Menu>
              </span>
            </li>
          );
        })}
      </ul>
      {set.isError && <p role="alert" className={styles.urgent}>{set.error.message}</p>}
    </section>
  );
}

/** On a cooked meal: "Something's left", or how much is. */
export function RestButton({ mealEntryId, dayOver = false }: {
  mealEntryId: number;
  /** The plan had the meal on a day that is over. The days are counted from
   *  that one, unless they say it was cooked only today. */
  dayOver?: boolean;
}) {
  const { t, tn } = useI18n();
  const { userId } = useAuth();
  const { data } = useRests(userId);
  const rest = data?.find((r) => r.meal_entry_id === mealEntryId);
  const today = useTodayISO();
  const late = !!rest?.until && rest.until < today;
  const set = useSetRest();
  const [asking, setAsking] = useState<{ count: number; frozen: boolean; cookedToday: boolean } | null>(null);
  return (
    <>
      <button
        type="button"
        // Until the list is here, a rest already known would be asked for as new.
        disabled={data === undefined}
        data-used="rest"
        onClick={() => {
          set.reset();
          setAsking({ count: rest?.portions ?? 1, frozen: rest?.until === null, cookedToday: false });
        }}
        className={ui.secondary}
      >
        {rest ? tn("rests.left", rest.portions) : t("rests.open")}
      </button>
      {asking && (
        <ConfirmDialog
          title={t("rests.ask")}
          message={t(LEFTOVER_KEEP_KEY[asking.frozen ? "freezer" : "fridge"])}
          confirmLabel={t("rests.save")}
          loadingLabel={t("rests.saving")}
          destructive={false}
          loading={set.isPending}
          error={set.error?.message ?? null}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            set.mutate(
              { mealEntryId, portions: asking.count, frozen: asking.frozen, cooked_today: asking.cookedToday },
              { onSuccess: () => setAsking(null) },
            )}
        >
          <Stepper
            label={t("rests.count")}
            value={asking.count}
            min={1}
            max={MOST}
            onChange={(count) => setAsking({ ...asking, count })}
            fewerLabel={t("rests.fewer")}
            moreLabel={t("rests.moreOf")}
          />
          {dayOver && rest?.until !== null && !asking.frozen && (
            <SwitchRow label={t("rests.cookedToday")} checked={asking.cookedToday} onChange={(cookedToday) => setAsking({ ...asking, cookedToday })} />
          )}
          {!late && (
            <SwitchRow
              label={t("rests.toFreezer")}
              checked={asking.frozen}
              onChange={(frozen) => setAsking({ ...asking, frozen, cookedToday: false })}
            />
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
