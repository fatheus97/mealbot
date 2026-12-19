import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n";
import ui from "../../theme/ui.module.css";
import styles from "./Toast.module.css";

/**
 * A message floated over the top of the screen until it is closed.
 *
 * `position: fixed`, so an async message can't shove the page down under the
 * user's cursor (the CLS rule in .claude/rules/frontend.md). Drawn on <body>,
 * not in the app root, so a dialog that marks the root inert cannot take it
 * along: the toast would sit over the scrim with an x that does nothing and a
 * message no screen reader hears.
 */
export function Toast({ success, onClose, children }: { success: boolean; onClose: () => void; children: ReactNode }) {
  const { t } = useI18n();
  return createPortal(
    <div
      // Failures are announced assertively: this is the only thing telling the
      // user it didn't work.
      role={success ? "status" : "alert"}
      className={`${styles.toast} ${success ? ui.bannerGood : ui.bannerWarn}`}
    >
      <span className={styles.message}>{children}</span>
      <button type="button" onClick={onClose} aria-label={t("toast.dismiss")} className={styles.close}>
        &times;
      </button>
    </div>,
    document.body,
  );
}
