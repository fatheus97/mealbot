import { useState } from "react";
import { useWaitingForSignal } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { FloatingAlert } from "./FloatingAlert";

/**
 * Said once for the whole app: on a phone that knows it is offline, TanStack
 * Query holds every request back and sends it later. Without this a new plan
 * seems to be on its way, other buttons just stay grey, and a screen opened for
 * the first time is blank.
 */
export function WaitingForSignal() {
  const waiting = useWaitingForSignal();
  return waiting && <Said key={waiting} waiting={waiting} />;
}

// Mounted anew for each wait, so a dismissal holds for that one only.
function Said({ waiting }: { waiting: "send" | "read" }) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <FloatingAlert dismissLabel={t("fridge.dismissNotice")} onDismiss={() => setDismissed(true)}>
      {t(waiting === "send" ? "app.waitingToSend" : "app.waitingToRead")}
    </FloatingAlert>
  );
}
