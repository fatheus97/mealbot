import { useEffect, useRef } from "react";
import ui from "../theme/ui.module.css";

/**
 * A request's error under the button or buttons that sent it: a dialog's
 * actions (the account dialogs, ConfirmDialog) and each button of the login
 * screen (AuthBar). Without a message it renders nothing, so a dialog that
 * does not fail keeps its plain bottom padding.
 *
 * Under the buttons, the alert appearing moves only what is below them,
 * never the control the user just pressed (ui.dialog is anchored at the top).
 * On a short window (a phone in landscape gets the computer layout) the panel
 * or the page scrolls instead, and an alert added under the buttons could land
 * below the visible edge, leaving a failed request with no visible answer. So
 * it scrolls itself into view; `nearest` moves nothing when it is already
 * visible.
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
