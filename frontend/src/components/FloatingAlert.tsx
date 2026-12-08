import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import ui from "../theme/ui.module.css";
import styles from "./FloatingAlert.module.css";

/**
 * An alert that must be seen wherever the user has scrolled to, and stays until
 * dismissed.
 *
 * `position: fixed` so appearing cannot shove content down under the user's
 * cursor (the CLS rule in .claude/rules/frontend.md), on the accent banner skin
 * (ui.bannerWarn), whose tokens switch with the scheme.
 *
 * Portalled to the body: the screen that raised it is hidden when the user
 * moves to another one (App.tsx), and a warning about the plan must stay up
 * while they read the shopping list it applies to.
 */
export function FloatingAlert({
  dismissLabel,
  onDismiss,
  children,
}: {
  dismissLabel: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  return createPortal(
    <div role="alert" className={`${styles.alert} ${ui.bannerWarn}`}>
      <div className={styles.body}>{children}</div>
      <button type="button" onClick={onDismiss} aria-label={dismissLabel} className={styles.close}>
        &times;
      </button>
    </div>,
    document.body,
  );
}

