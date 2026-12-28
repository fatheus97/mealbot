import { useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useMealsAtHome } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * "Only from what I have": how far the food at home goes, for the line under
 * the switch, and a question before generating more meals than that. The count
 * is rough, so the person can always go on. Without an answer from the server
 * nothing is said and nothing is asked.
 */
export function useEnoughAtHome({ on, people, asked, plan = false }: {
  on: boolean;
  people: number;
  /** How many meals the form asks for. */
  asked: number;
  /** A plan cooks the rest with shopping. One recipe makes do without. */
  plan?: boolean;
}) {
  const { t, tn } = useI18n();
  const { userId } = useAuth();
  const { data } = useMealsAtHome(userId, people, on);
  // What the person asked for, held while the question is up. The form cannot
  // change under it.
  const [held, setHeld] = useState<(() => void) | null>(null);
  const meals = on ? data : undefined;

  return {
    note: meals === undefined ? undefined : meals === 0 ? t("atHome.none") : tn("atHome.meals", meals),
    start: (go: () => void) => (meals !== undefined && meals < asked ? setHeld(() => go) : go()),
    dialog: held && meals !== undefined && (
      <ConfirmDialog
        title={t("atHome.shortTitle")}
        message={meals === 0 ? t(plan ? "atHome.shortNonePlan" : "atHome.shortNone") : t("atHome.shortSome", { meals: String(meals), asked: String(asked) })}
        cancelLabel={t("atHome.back")}
        confirmLabel={t("atHome.goOn")}
        destructive={false}
        onCancel={() => setHeld(null)}
        onConfirm={() => {
          setHeld(null);
          held();
        }}
      />
    ),
  };
}
