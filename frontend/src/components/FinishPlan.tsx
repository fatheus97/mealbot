import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useTodayISO } from "../hooks/useTodayISO";
import { usePlanNames } from "../hooks/usePlanNames";
import {
  PlanActionRefusedError,
  useFinishPlan,
  useFinishPreview,
  usePlanList,
  useUserProfile,
} from "../hooks/useServerState";
import { useI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import type { PastDateAnswer, StockItem } from "../types";
import { allowsStillFine, STILL_FINE_EXTENSION_DAYS } from "../utils/expiry";
import { trapTab } from "../utils/focusTrap";
import { formatStockAmount } from "../utils/fridgeUnits";
import { addDaysISO, dayInSentence, formatISODate } from "../utils/planDates";
import { DialogError } from "./DialogError";
import { ModalShell } from "./ModalShell";
import styles from "./FinishPlan.module.css";

type Choice = NonNullable<PastDateAnswer["choice"]>;

// Board P-Finish's icons, one per effect line.
const FRIDGE = "M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM6 10h12M9 6.5v1.5M9 13v2";
const LOCK = "M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3";
const REOPEN = "M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4v4h4";

function Icon({ d }: { d: string }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/**
 * Finishing a plan, on one screen (board P-Finish): what finishing does, said
 * before it happens, then the fridge's food past its date when the user has
 * "Ask where food went" on, answered in the same request. The server applies
 * the answers in the finish's own transaction, so nothing is written until
 * the user presses Finish or Skip, and Back finishes nothing. Full screen on a
 * phone, the app's dialog panel on a computer (ModalShell).
 *
 * An answer belongs to the row it was given on: the answers are kept with the
 * list they answer and dropped when a read brings another one, and the server
 * refuses them if the fridge has changed since. A finish of this plan made
 * elsewhere closes the screen: every screen stays mounted, hidden or not.
 */
export function FinishPlan({
  planId,
  onClose,
  onFinished,
}: {
  planId: number;
  /** Back, Escape, and after a finish (once onFinished has run). */
  onClose: () => void;
  onFinished?: () => void;
}) {
  const { t, tn, locale } = useI18n();
  const { userId } = useAuth();
  const isMobile = useIsMobile();
  const { data: plans } = usePlanList(userId);
  const names = usePlanNames(plans);
  const { data: profile } = useUserProfile(userId);
  const today = useTodayISO();
  const plan = plans?.find((p) => p.id === planId);
  const finishedElsewhere = plan?.finished_at != null;
  const preview = useFinishPreview(planId, today, !finishedElsewhere);
  const finish = useFinishPlan();
  const pastId = useId();
  const busy = finish.isPending;

  // Opt-in, so an unloaded profile asks nothing: without it this screen only
  // finishes, as the Settings hint promises ("you are never asked").
  const asking = profile?.waste_tracking_enabled ?? false;
  const rows = preview.data?.past_date;
  const pastDate = asking ? (rows ?? []) : [];
  // Answers by row position, kept with the list they answer: a read that
  // brings another list (another finish, a refusal, a new day) drops them.
  // The same list read again keeps its reference (TanStack shares it).
  const [answered, setAnswered] = useState<{ rows: typeof rows; choices: Record<number, Choice> }>({
    rows: undefined,
    choices: {},
  });
  const choices = answered.rows === rows ? answered.choices : {};

  // Finished elsewhere (Today, Start fresh, another phone): nothing is left
  // to answer, so the screen goes, hidden or not. Not while this screen's own
  // finish is on its way: that one closes it when it lands.
  useEffect(() => {
    if (finishedElsewhere && !busy) onClose();
  }, [finishedElsewhere, busy, onClose]);
  // The question may still be on its way: Finish waits for it rather than
  // jump down the panel as the list lands above it.
  const settling = asking && preview.isPending;

  // Back takes the focus as the screen opens: the one control that changes
  // nothing. Closed, the focus goes back to what opened it (the ⋯ button),
  // unless something else has taken it or the opener is gone.
  // Taken once (a ref, not the effect's closure): StrictMode's second run
  // would otherwise take Back itself for the opener.
  const backRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  useEffect(() => {
    if (opener.current === undefined) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    backRef.current?.focus();
  }, []);
  useEffect(
    () => () => {
      const el = opener.current;
      const active = document.activeElement;
      if (el?.isConnected && (active === null || active === document.body)) el.focus();
    },
    [],
  );

  const toggle = (i: number, choice: Choice) =>
    setAnswered(() => {
      const next = { ...choices };
      if (next[i] === choice) delete next[i];
      else next[i] = choice;
      return { rows, choices: next };
    });

  const submit = (withAnswers: boolean) => {
    // One answer per row, in order, or none at all: the server matches them
    // to its own list by position.
    const pastDateAnswers: PastDateAnswer[] =
      withAnswers && Object.keys(choices).length > 0
        ? pastDate.map((item, i) => ({
            name: item.name,
            expiration_date: item.expiration_date,
            quantity_grams: item.quantity_grams,
            date_kind: item.date_kind ?? null,
            choice: choices[i] ?? null,
          }))
        : [];
    finish.mutate(
      {
        planId,
        today,
        fridgeVersion: pastDateAnswers.length > 0 ? preview.data?.fridge_version : undefined,
        pastDate: pastDateAnswers,
      },
      {
        onSuccess: () => {
          onFinished?.();
          onClose();
        },
        // Refused (the fridge changed, the plan went): show the list as it is
        // now. A new list drops the answers given on the old one.
        onError: (err) => {
          if (err instanceof PlanActionRefusedError) void preview.refetch();
        },
      },
    );
  };

  const food =
    preview.data === undefined
      ? t("finish.foodUnknown")
      : preview.data.returned_meals === 0
        ? t("finish.foodAllCooked")
        : tn("finish.food", preview.data.returned_meals);

  const dateLine = (item: StockItem, date: string) => {
    switch (item.date_kind) {
      case "use_by": return t("storage.rowUseBy", { date });
      case "best_before": return t("storage.rowBestBefore", { date });
      case "estimated_table":
      case "estimated_ai": return t("storage.rowEstimate", { date });
      default: return t("expired.dated", { date });
    }
  };
  // Always shown, so a row never grows as it is answered.
  const note = (item: StockItem) =>
    allowsStillFine(item)
      ? t("expired.bestBeforeHint", {
          date: formatISODate(addDaysISO(today, STILL_FINE_EXTENSION_DAYS), locale),
        })
      : item.date_kind === "use_by"
        ? t("expired.useByNote")
        : t("expired.notFromPackNote");

  const error = finish.isError
    ? finish.error instanceof PlanActionRefusedError
      ? finish.error.message
      : t("finish.failed")
    : null;

  return (
    <ModalShell onClose={onClose} ariaLabel={t("planner.finish")} busy={busy} zIndex={1100}>
      <div
        className={isMobile ? `${ui.dialog} ${ui.dialogFull} ${styles.panel}` : `${ui.dialog} ${styles.panel}`}
        onKeyDown={trapTab}
      >
        <div className={styles.bar}>
          <button
            ref={backRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t("finish.back")}
            className={ui.iconButton}
          >
            ‹
          </button>
          <h2 className={ui.subTitle}>{t("planner.finish")}</h2>
        </div>

        <div className={styles.body}>
          {plan && (
            <p className={ui.eyebrow}>
              {names.title(plan)} · {t("plans.cooked", { cooked: plan.cooked_meals, total: plan.meals_to_cook })}
            </p>
          )}
          {plan?.start_date && addDaysISO(plan.start_date, plan.days - 1) > today && (
            <p className={styles.notOver}>
              {t("finish.notOver", { day: dayInSentence(plan.start_date, plan.days - 1, locale) ?? "" })}
            </p>
          )}
          <h3 className={styles.heading}>{t("finish.whatHappens")}</h3>
          <ul className={styles.effects}>
            <li>
              <Icon d={FRIDGE} />
              {food}
            </li>
            <li>
              <Icon d={LOCK} />
              {t("finish.locks")}
            </li>
            <li>
              <Icon d={REOPEN} />
              {t("finish.reopen")}
            </li>
          </ul>

          {asking && preview.isError && <p className={styles.note}>{t("finish.previewFailed")}</p>}

          {pastDate.length > 0 && (
            <section aria-labelledby={pastId} className={styles.past}>
              <h3 id={pastId} className={styles.subheading}>
                {t("expired.title")}
              </h3>
              <p className={styles.lead}>
                {tn("expired.body", pastDate.length)} {t("expired.whyAsked")}
              </p>
              <ul className={styles.items}>
                {pastDate.map((item, i) => (
                  <li key={`${item.name}-${item.expiration_date}-${i}`} className={styles.item}>
                    <div className={styles.itemHead}>
                      <span className={styles.name}>{item.name}</span>
                      <span className={styles.qty}>
                        {formatStockAmount(item.quantity_grams, item.unit, item.piece_grams, { t, tn, locale }, item.tin)}
                      </span>
                    </div>
                    {item.expiration_date && (
                      <p className={styles.date}>{dateLine(item, formatISODate(item.expiration_date, locale))}</p>
                    )}
                    <div role="group" aria-label={item.name} className={styles.choices}>
                      {/* Keep only for a best-before date: past a use-by date, or
                          one whose kind is unknown, it is drawn and refused. */}
                      <button
                        type="button"
                        aria-pressed={choices[i] === "still_fine"}
                        disabled={busy || !allowsStillFine(item)}
                        onClick={() => toggle(i, "still_fine")}
                        className={`${ui.toggle} ${styles.choice}`}
                      >
                        {t("expired.stillFine")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={choices[i] === "thrown_out"}
                        disabled={busy}
                        onClick={() => toggle(i, "thrown_out")}
                        className={`${ui.toggle} ${styles.choice}`}
                      >
                        {t("expired.thrownOut")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={choices[i] === "eaten"}
                        disabled={busy}
                        onClick={() => toggle(i, "eaten")}
                        className={`${ui.toggle} ${styles.choice}`}
                      >
                        {t("expired.eaten")}
                      </button>
                    </div>
                    <p className={styles.note}>{note(item)}</p>
                  </li>
                ))}
              </ul>
              <p className={styles.note}>{t("expired.skipNote")}</p>
            </section>
          )}
        </div>

        <div className={styles.footer}>
          {pastDate.length > 0 && (
            <button
              type="button"
              onClick={() => submit(false)}
              disabled={busy}
              className={`${ui.secondary} ${ui.tall} ${styles.skip}`}
            >
              {t("expired.skip")}
            </button>
          )}
          <button
            type="button"
            onClick={() => submit(true)}
            disabled={busy || settling}
            className={`${ui.primary} ${ui.tall} ${styles.finish}`}
          >
            {busy ? t("planner.finishing") : t("planner.finish")}
          </button>
        </div>
        {/* Under the buttons that sent it, inset like the footer. */}
        {error && (
          <div className={styles.error}>
            <DialogError message={error} />
          </div>
        )}
      </div>
    </ModalShell>
  );
}
