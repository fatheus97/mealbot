import { FEEDBACK_PRIVATE } from "../feedback/context";
import { useNotChecked } from "../hooks/useEaterChoice";
import { useI18n } from "../i18n";
import { openSettings } from "../navigation/view";
import ui from "../theme/ui.module.css";

/**
 * Over the recipes you cook from (Today, a plan, the cookbook): whose saved
 * diets and allergies they are not checked against now, and where that ends.
 * A changed consent text does it to everybody at once, and a recipe without a
 * warning would read as one that was checked.
 */
export function NotChecked() {
  const { t } = useI18n();
  const { yours, others } = useNotChecked();
  const banner = (text: string, action: string, section: "health" | "household") => (
    <div role="note" {...FEEDBACK_PRIVATE} className={`${ui.banner} ${ui.bannerWarn}`}>
      <span>{text}</span>
      <button type="button" onClick={() => openSettings(section)} className={`${ui.secondary} ${ui.bannerAction}`}>
        {action}
      </button>
    </div>
  );
  return (
    <>
      {yours && banner(t("notChecked.yours"), t("notChecked.confirm"), "health")}
      {others.length > 0 && banner(t("notChecked.others", { list: others.join(", ") }), t("notChecked.settings"), "household")}
    </>
  );
}
