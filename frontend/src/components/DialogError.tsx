import { useEffect, useRef } from "react";
import ui from "../theme/ui.module.css";

/**
 * A request's error under a dialog's buttons (the account dialogs,
 * ConfirmDialog). Without a message it renders nothing, so a dialog that does
 * not fail keeps its plain bottom padding.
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
    if (message) ref.current?.scrollIntoView({ block: "nearest" });
  }, [message]);
  if (!message) return null;
  return (
    <div ref={ref} role="alert" className={`${ui.alert} ${ui.dialogError}`}>
      {message}
    </div>
  );
}
