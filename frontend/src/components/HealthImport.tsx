import { useMutation } from "@tanstack/react-query";
import { useCookedFigures } from "../hooks/useServerState";
import { thisShop } from "../appstore/mealbotStore";
import { eatenAt, importMeals } from "../health/appleHealth";
import { useI18n } from "../i18n";
import { localeTags } from "../i18n/localeFormat";
import ui from "../theme/ui.module.css";
import { ConfirmDialog } from "./ConfirmDialog";
import styles from "./Settings.module.css";

/**
 * Meals cooked before into Apple Health or Health Connect (owner, 2026-12-30): the ones
 * marked in a browser never got there. It says how many and of which days first, because
 * taking entries back is work.
 */
export function HealthImport() {
  const { t, tn, locale } = useI18n();
  const shop = thisShop();
  const cooked = useCookedFigures();
  const add = useMutation({ mutationFn: importMeals, onSuccess: () => cooked.reset() });
  const meals = cooked.data?.meals ?? [];
  const days = meals.map((m) => eatenAt(m.day, m.meal_type, new Date(m.cooked_at)).getTime());
  const day = (ms: number) => new Date(ms).toLocaleDateString(localeTags(locale), { day: "numeric", month: "long", year: "numeric" });
  const [from, to] = [day(Math.min(...days)), day(Math.max(...days))];
  const refused = add.error !== null && "code" in add.error && add.error.code === "DENIED";

  return (
    <div className={styles.healthImport}>
      <button
        type="button"
        className={ui.secondary}
        // Not disabled: that would drop the focus the dialog gives back.
        aria-disabled={cooked.isPending}
        data-used="health_import"
        onClick={() => {
          if (cooked.isPending) return;
          add.reset();
          cooked.mutate();
        }}
      >
        {t(cooked.isPending ? "phoneHealth.import.looking" : "phoneHealth.import.button")}
      </button>
      <p role="status" className={cooked.isError ? styles.error : styles.note}>
        {cooked.isError ? t("phoneHealth.import.failed")
          : cooked.isSuccess && meals.length === 0 ? t("phoneHealth.import.none")
          : add.isSuccess ? tn("phoneHealth.import.done", add.data)
          : t("phoneHealth.import.note")}
      </p>
      {meals.length > 0 && (
        <ConfirmDialog
          title={tn("phoneHealth.import.title", meals.length)}
          message={[
            from === to ? t("phoneHealth.import.textOneDay", { day: from }) : t("phoneHealth.import.text", { from, to }),
            ...(cooked.data!.incomplete > 0 ? [tn("phoneHealth.import.incomplete", cooked.data!.incomplete)] : []),
          ].join(" ")}
          confirmLabel={t("phoneHealth.import.confirm")}
          destructive={false}
          loading={add.isPending}
          loadingLabel={t("phoneHealth.import.adding")}
          error={add.isError ? t(refused ? `phoneHealth.${shop}.refused` : "phoneHealth.import.failed") : null}
          onConfirm={() => add.mutate(meals)}
          onCancel={() => {
            cooked.reset();
            add.reset();
          }}
        />
      )}
    </div>
  );
}
