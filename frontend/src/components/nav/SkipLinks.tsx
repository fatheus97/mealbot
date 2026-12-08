import type { MouseEvent } from "react";
import { useI18n } from "../../i18n";
import styles from "./SkipLinks.module.css";

/** The ids the links jump to: <main> in App, the <aside> in RightPanel. */
export const SCREEN_ID = "screen";
export const PANEL_ID = "side-panel";

/** Focus the landmark for the keyboard, and only for this jump: a lasting
 *  tabindex would make every click on its empty space take the focus. */
function jump(id: string) {
  return (event: MouseEvent<HTMLAnchorElement>): void => {
    // No #hash in the address: the app routes on the path, and Back would
    // land on the same screen.
    event.preventDefault();
    const target = document.getElementById(id);
    if (!target) return;
    target.setAttribute("tabindex", "-1");
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
    target.focus();
  };
}

/**
 * The first stops in the tab order, shown only while focused: past the
 * navigation to the screen, and on a wide computer to the right panel, which
 * follows <main> in the tab order and has no link in the sidebar
 * (docs/visual-remake-build.md, step 12).
 */
export function SkipLinks({ panel }: { panel: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <a href={`#${SCREEN_ID}`} className={styles.link} onClick={jump(SCREEN_ID)}>
        {t("nav.skipToScreen")}
      </a>
      {panel && (
        <a href={`#${PANEL_ID}`} className={styles.link} onClick={jump(PANEL_ID)}>
          {t("nav.skipToPanel")}
        </a>
      )}
    </>
  );
}
