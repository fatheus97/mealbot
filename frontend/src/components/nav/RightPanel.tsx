import { useI18n } from "../../i18n";
import type { TranslationKey } from "../../i18n";
import styles from "./RightPanel.module.css";
import { PANEL_ID } from "./SkipLinks";

/** The right panel's column on a wide computer (board D, "right 280"). */
export const PANEL_WIDTH = 280;

export type PanelTab = "fridge" | "shopping";

const TABS: { tab: PanelTab; label: TranslationKey }[] = [
  { tab: "fridge", label: "nav.fridge" },
  { tab: "shopping", label: "nav.shopping" },
];

/**
 * Desktop, wide: the fridge and the shopping list beside the screens, always
 * in view (docs/visual-remake-build.md, "Frame"). The panel only holds two
 * empty slots; Fridge and MealPlanner portal their lists into them, so the
 * lists keep their state (ticks, sort, a scan) when the window narrows and
 * the slots go away.
 */
export function RightPanel({
  tab,
  onTab,
  hidden,
  inert,
  fridgeSlot,
  shoppingSlot,
  shoppingCount = null,
}: {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  /** Full-screen views (scan) hide it, mounted, so the lists stay put. */
  hidden: boolean;
  /** The fridge editor is open: the lists wait, as they do on a narrow
   *  window where the editor replaces them, so no row or Add drops the
   *  edit unasked. */
  inert: boolean;
  fridgeSlot: (node: HTMLDivElement | null) => void;
  shoppingSlot: (node: HTMLDivElement | null) => void;
  /** The open draft's line count ("Nákup · 13", board D-Draft): the tab
   *  changes with the list under it. Null while the household's list shows. */
  shoppingCount?: number | null;
}) {
  const { t } = useI18n();
  return (
    <aside id={PANEL_ID} aria-label={t("nav.panel")} className={styles.panel} hidden={hidden} inert={inert}>
      <div className={styles.tabs}>
        {TABS.map((item) => (
          <button
            key={item.tab}
            type="button"
            aria-pressed={tab === item.tab}
            onClick={() => onTab(item.tab)}
            className={styles.tab}
          >
            {item.tab === "shopping" && shoppingCount !== null
              ? t("nav.shoppingCount", { count: shoppingCount })
              : t(item.label)}
          </button>
        ))}
      </div>
      <div ref={fridgeSlot} hidden={tab !== "fridge"} />
      <div ref={shoppingSlot} hidden={tab !== "shopping"} />
    </aside>
  );
}
