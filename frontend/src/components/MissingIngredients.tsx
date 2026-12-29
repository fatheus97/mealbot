import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ConfirmDialog } from "./ConfirmDialog";
import { useShowPieces } from "../contexts/AuthContext";
import { useWaitFill } from "../hooks/useWait";
import { useI18n } from "../i18n";
import type {
  IngredientAmount, MissingFoods, MissingIngredientAnswer, MissingIngredientResponse, PlannedMeal, Tin,
} from "../types";
import { ConflictError, PaywallError } from "../utils/httpError";
import { formatStockAmount, knownPieceGrams, parseAmount, toGrams, UNIT_LABEL } from "../utils/fridgeUnits";
import { countsPieces, formatAmount, pieceCount, tinCount } from "../utils/pieces";
import ui from "../theme/ui.module.css";
import wait from "./Generating.module.css";
import newForm from "./NewForm.module.css";
import styles from "./MissingIngredients.module.css";

export type SuggestedRecipe = MissingIngredientResponse & { recipe: PlannedMeal };

/** One food of the recipe: how much it needs (0 for a spice, whose weight is a
 *  placeholder, and for less than a scale shows) and what one piece of it
 *  weighs, when it is counted in pieces. */
interface Food {
  name: string;
  key: string | null | undefined;
  tin: Tin | undefined;
  needed: number;
  pieceGrams: number | null;
  inPieces: boolean;
}

/** "Something's missing" on a recipe: tick what is not at home or say how little
 *  of it there is, get told what to do about it, and take the rewritten recipe
 *  over or leave it. */
export function MissingIngredients({ ingredients, ask, take, starred = false, feedsLeftovers = false, onClose }: {
  ingredients: IngredientAmount[];
  ask: (asked: MissingFoods) => Promise<MissingIngredientResponse>;
  /** Puts the rewritten recipe in place of the one on screen. */
  take: (suggested: SuggestedRecipe) => Promise<unknown>;
  /** The meal is in the cookbook, where it is the same recipe. */
  starred?: boolean;
  /** Later meals of the plan are its leftovers. */
  feedsLeftovers?: boolean;
  onClose: () => void;
}) {
  const { t, tn, locale } = useI18n();
  const showPieces = useShowPieces();
  const [ticked, setTicked] = useState<string[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [inPieces, setInPieces] = useState<Record<string, boolean>>({});
  const id = useId();
  const asking = useMutation({ mutationFn: (asked: MissingFoods) => ask(asked) });
  const taking = useMutation({ mutationFn: take });

  const answer = asking.data;
  const recipe = answer?.recipe ?? null;
  const foods: Food[] = [...new Set(
    [...ingredients].sort((a, b) => Number(a.is_spice ?? false) - Number(b.is_spice ?? false)).map((i) => i.name),
  )].map((name) => {
    const weighed = ingredients.filter((i) => i.name === name && !i.is_spice);
    const total = weighed.reduce((sum, i) => sum + i.quantity_grams, 0);
    const needed = total < 1 ? 0 : total;
    const key = weighed[0]?.canonical_name;
    const tin = weighed[0]?.tin;
    const count = tin ? tinCount(needed, tin) : pieceCount(key, needed);
    return {
      name,
      key,
      tin,
      needed,
      // The recipe's own piece, so that all of its pieces make all of its grams.
      // Whatever the setting says: the steps count in pieces anyway.
      pieceGrams: count ? needed / count : tin?.grams ?? knownPieceGrams(key ?? ""),
      inPieces: (countsPieces(key, showPieces) || tin !== undefined) && count !== null,
    };
  });
  const unitOf = (food: Food) => (food.pieceGrams && (inPieces[food.name] ?? food.inPieces) ? "ks" : "g");
  const typedAmount = (food: Food) => (food.needed ? parseAmount(typed[food.name] ?? "") ?? 0 : 0);
  // Whole grams, as the recipe is written in.
  const gramsAtHome = (food: Food) => Math.round(toGrams(typedAmount(food), unitOf(food), food.pieceGrams));
  const enough = (food: Food) => food.needed > 0 && gramsAtHome(food) >= Math.round(food.needed);
  const asked = foods.filter((food) => ticked.includes(food.name));

  // In the unit it was typed in.
  const atHome = (name: string, grams: number): string => {
    const food = foods.find((one) => one.name === name);
    return formatStockAmount(grams, food && unitOf(food), food?.pieceGrams, { t, tn, locale }, food?.tin);
  };

  const instead = (a: MissingIngredientAnswer): string => {
    const some = a.have_grams != null;
    if (a.solution === "needed") return t(some ? "missing.needsMore" : "missing.needed");
    if (!a.use) return t(some ? "missing.isEnough" : "missing.leaveOut");
    const food = recipe?.ingredients.find((i) => i.name === a.use);
    const amount = a.use_grams == null ? "" : `, ${formatAmount(a.use_grams, food ?? {}, showPieces, { t, tn }).text}`;
    return t(some ? "missing.makeUp" : "missing.instead", { use: a.use + amount });
  };
  // Nothing is missing altogether, there is only too little of it.
  const onlyShort = answer?.answers.every((a) => a.solution !== "needed" || a.have_grams != null);

  const confirm = () => {
    if (!answer) {
      const some = asked.filter((food) => gramsAtHome(food) > 0);
      asking.mutate({
        missing: ticked,
        have: Object.fromEntries(some.map((food) => [food.name, gramsAtHome(food)])),
        pieces: Object.fromEntries(
          some.filter((food) => unitOf(food) === "ks").map((food) => [food.name, typedAmount(food)]),
        ),
      }, {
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
      title={t(
        !answer ? "missing.title" : recipe ? "missing.answerTitle" : onlyShort ? "missing.shortTitle" : "missing.neededTitle",
      )}
      message={!answer ? t("missing.message") : recipe ? willChange : ""}
      confirmLabel={t(asking.isPending ? "missing.asking" : !answer ? "missing.ask" : recipe ? "missing.take" : "missing.again")}
      cancelLabel={t(recipe ? "missing.keep" : answer ? "missing.close" : "confirm.cancel")}
      loadingLabel={t("missing.taking")}
      confirmDisabled={asking.isPending || asked.length === 0 || asked.some(enough)}
      loading={taking.isPending}
      destructive={false}
      error={error}
      onConfirm={confirm}
      onCancel={onClose}
    >
      {!answer && (
        <ul className={styles.foods}>
          {foods.map((food, n) => {
            const { name, needed } = food;
            const field = `${id}-${n}`;
            return (
              <li key={name} className={styles.row}>
                <label className={styles.food}>
                  <input
                    type="checkbox"
                    checked={ticked.includes(name)}
                    disabled={asking.isPending}
                    onChange={() =>
                      setTicked((now) => (now.includes(name) ? now.filter((other) => other !== name) : [...now, name]))
                    }
                  />
                  <span className={styles.name}>{name}</span>{" "}
                  {needed > 0 && <span className={styles.needed}>{formatAmount(needed, { canonical_name: food.key, tin: food.tin }, showPieces, { t, tn }).text}</span>}
                </label>
                {needed > 0 && ticked.includes(name) && (
                  <div className={styles.have}>
                    <label htmlFor={field}>
                      {t("missing.have")}
                      <span className={ui.srOnly}>: {name}{!food.pieceGrams && `, ${t(UNIT_LABEL.g)}`}</span>
                    </label>
                    <span className={styles.amount}>
                      <input
                        id={field}
                        type="text"
                        inputMode="decimal"
                        className={`${newForm.field} ${styles.qty}`}
                        value={typed[name] ?? ""}
                        disabled={asking.isPending}
                        onChange={(e) => {
                          const text = e.target.value;
                          if (parseAmount(text) !== null) setTyped((now) => ({ ...now, [name]: text }));
                        }}
                        aria-invalid={enough(food) || undefined}
                        aria-describedby={enough(food) ? `${field}-enough` : undefined}
                      />
                      {food.pieceGrams ? (
                        <select
                          className={`${newForm.field} ${newForm.inline}`}
                          aria-label={`${t("fridgeItem.unit")}: ${name}`}
                          value={unitOf(food)}
                          disabled={asking.isPending}
                          onChange={(e) => {
                            const pieces = e.target.value === "ks";
                            setInPieces((now) => ({ ...now, [name]: pieces }));
                          }}
                        >
                          <option value="ks">{t(UNIT_LABEL.ks)}</option>
                          <option value="g">{t(UNIT_LABEL.g)}</option>
                        </select>
                      ) : <span aria-hidden="true">{t(UNIT_LABEL.g)}</span>}
                    </span>
                    {enough(food) && <p id={`${field}-enough`} role="alert" className={styles.enough}>{t("missing.enough")}</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div role="status">
        {asking.isPending && <WaitBar label={t("missing.asking")} startedAt={asking.submittedAt} />}
        {answer && (
          <ul className={styles.answers}>
            {answer.answers.map((a) => (
              <li key={a.missing} className={styles.answer}>
                <p className={styles.missing}>
                  {a.have_grams == null
                    ? a.missing
                    : t("missing.haveSome", { food: a.missing, amount: atHome(a.missing, a.have_grams) })}
                </p>
                <p className={styles.instead}>
                  {instead(a)}
                  {a.use && a.at_home && <span className={ui.tag}>{t("missing.atHome")}</span>}
                </p>
                {a.note && <p className={styles.note}>{a.note}</p>}
                {a.use && !a.at_home && <p className={styles.note}>{t("missing.notAtHome")}</p>}
                {a.on_fridge_list && (
                  <p className={styles.note}>{t(a.have_grams == null ? "missing.stillListed" : "missing.listsMore")}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        {answer?.makes_less && <p className={styles.also}>{t("missing.makesLess")}</p>}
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
