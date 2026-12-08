import { useEffect, useRef } from "react";
import ui from "../../theme/ui.module.css";
import styles from "./AccountDialog.module.css";

/**
 * The server's error under an account dialog's buttons.
 *
 * ui.dialog is anchored at the top, so the alert appearing moves nothing the
 * user is about to click. On a short window (a phone in landscape gets the
 * computer layout) the panel scrolls instead, and an alert added under the
 * buttons would land below its visible edge, leaving a failed request with no
 * visible answer. So it scrolls itself into view; `nearest` moves nothing when
 * it is already visible.
 */
export function DialogError({ message }: { message: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // jsdom has no scrollIntoView.
    if (message) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [message]);
  return (
    <div className={styles.errorSlot}>
      {message && (
        <div ref={ref} role="alert" className={ui.alert}>
          {message}
        </div>
      )}
    </div>
  );
}
