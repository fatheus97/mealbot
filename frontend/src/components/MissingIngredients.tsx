import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ConfirmDialog } from "./ConfirmDialog";
import { useShowPieces } from "../contexts/AuthContext";
import { useWaitFill } from "../hooks/useWait";
import { useI18n } from "../i18n";
import type { IngredientAmount, MissingIngredientAnswer, MissingIngredientResponse, PlannedMeal } from "../types";
import { ConflictError, PaywallError } from "../utils/httpError";
import { formatAmount } from "../utils/pieces";
import ui from "../theme/ui.module.css";
import wait from "./Generating.module.css";
import styles from "./MissingIngredients.module.css";

export type SuggestedRecipe = MissingIngredientResponse & { recipe: PlannedMeal };

/** "Something's missing" on a recipe: tick what is not at home, get told what to
 *  use instead, and take the rewritten recipe over or leave it. */
export function MissingIngredients({ ingredients, ask, take, starred = false, feedsLeftovers = false, onClose }: {
  ingredients: IngredientAmount[];
  ask: (missing: string[]) => Promise<MissingIngredientResponse>;
  /** Puts the rewritten recipe in place of the one on screen. */
  take: (suggested: SuggestedRecipe) => Promise<unknown>;
  /** The meal is in the cookbook, where it is the same recipe. */
  starred?: boolean;
  /** Later meals of the plan are its leftovers. */
  feedsLeftovers?: boolean;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const showPieces = useShowPieces();
  const [ticked, setTicked] = useState<string[]>([]);
  const asking = useMutation({ mutationFn: ask });
  const taking = useMutation({ mutationFn: take });

  const answer = asking.data;
  const recipe = answer?.recipe ?? null;
  const names = [...new Set(
    [...ingredients].sort((a, b) => Number(a.is_spice ?? false) - Number(b.is_spice ?? false)).map((i) => i.name),
  )];

  const instead = (a: MissingIngredientAnswer): string => {
    if (a.solution === "needed") return t("missing.needed");
    if (!a.use) return t("missing.leaveOut");
    const key = recipe?.ingredients.find((i) => i.name === a.use)?.canonical_name;
    const amount = a.use_grams == null ? "" : `, ${formatAmount(a.use_grams, key, showPieces, t).text}`;
    return t("missing.instead", { use: a.use + amount });
  };

  const confirm = () => {
    if (!answer) {
      asking.mutate(ticked, {
        // The paywall opens by itself, over this.
        onError: (error) => { if (error instanceof PaywallError) onClose(); },
      });
    } else if (recipe) {
      taking.mutate({ ...answer, recipe }, { onSuccess: onClose });
    } else {
      asking.reset();
    }
  };

  const willChange = [
    t("missing.willChange"),
    ...(starred ? [t("missing.cookbookToo")] : []),
    ...(feedsLeftovers ? [t("missing.leftoversToo")] : []),
  ].join(" ");

  const error = taking.error instanceof ConflictError
    ? t("missing.changed")
    : (taking.error ?? asking.error)?.message ?? null;

  return (
    <ConfirmDialog
      title={t(!answer ? "missing.title" : recipe ? "missing.answerTitle" : "missing.neededTitle")}
      message={!answer ? t("missing.message") : recipe ? willChange : ""}
      confirmLabel={t(asking.isPending ? "missing.asking" : !answer ? "missing.ask" : recipe ? "missing.take" : "missing.again")}
      cancelLabel={t(recipe ? "missing.keep" : answer ? "missing.close" : "confirm.cancel")}
      loadingLabel={t("missing.taking")}
      confirmDisabled={asking.isPending || ticked.length === 0}
      loading={taking.isPending}
      destructive={false}
      error={error}
      onConfirm={confirm}
      onCancel={onClose}
    >
      {!answer && (
        <ul className={styles.foods}>
          {names.map((name) => (
            <li key={name}>
              <label className={styles.food}>
                <input
                  type="checkbox"
                  checked={ticked.includes(name)}
                  disabled={asking.isPending}
                  onChange={() =>
                    setTicked((now) => (now.includes(name) ? now.filter((n) => n !== name) : [...now, name]))
                  }
                />
                {name}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div role="status">
        {asking.isPending && <WaitBar label={t("missing.asking")} startedAt={asking.submittedAt} />}
        {answer && (
          <ul className={styles.answers}>
            {answer.answers.map((a) => (
              <li key={a.missing} className={styles.answer}>
                <p className={styles.missing}>{a.missing}</p>
                <p className={styles.instead}>
                  {instead(a)}
                  {a.use && a.at_home && <span className={ui.tag}>{t("missing.atHome")}</span>}
                </p>
                {a.note && <p className={styles.note}>{a.note}</p>}
                {a.use && !a.at_home && <p className={styles.note}>{t("missing.notAtHome")}</p>}
                {a.on_fridge_list && <p className={styles.note}>{t("missing.stillListed")}</p>}
              </li>
            ))}
          </ul>
        )}
        {answer && answer.also_added.length > 0 && (
          <p className={styles.also}>
            {t("missing.alsoAdded", { foods: new Intl.ListFormat(locale).format(answer.also_added) })}
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}

function WaitBar({ label, startedAt }: { label: string; startedAt: number }) {
  const { t } = useI18n();
  const fill = useWaitFill(startedAt, 1, false);
  return (
    <div role="progressbar" aria-label={label} aria-valuetext={t("generating.inProgress")} className={`${wait.track} ${styles.wait}`}>
      <div className={wait.fill} style={{ width: `${fill}%` }} />
    </div>
  );
}
