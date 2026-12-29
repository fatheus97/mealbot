import { useI18n } from "../i18n";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { tracesOf } from "../utils/dietDraft";

/** At a recipe and in the shopping list: somebody it is for must avoid even
 *  traces, which nothing here can see. Says to read the label, never whose
 *  allergy it is, and never that anything is safe (docs/who-we-cook-for.md). */
export function TracesNote({ traces, className }: { traces: string[] | undefined; className?: string }) {
  const { t } = useI18n();
  const named = tracesOf([{ traces }]);
  if (named.length === 0) return null;
  return (
    <p role="note" {...FEEDBACK_PRIVATE} className={className}>
      {t("diet.tracesLine", { list: named.map((a) => t(`allergen.${a}` as const)).join(", ") })}
    </p>
  );
}
