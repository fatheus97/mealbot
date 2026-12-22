import { useState } from "react";
import { useWaitingForSignal } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { FloatingAlert } from "./FloatingAlert";

/**
 * Said once for the whole app: on a phone that knows it is offline, TanStack
 * Query holds every save and every new plan back and sends it later. Without
 * this the plan seems to be on its way, and the other buttons just stay grey.
 */
export function WaitingForSignal() {
  return useWaitingForSignal() ? <Said /> : null;
}

// Mounted anew for each wait, so a dismissal holds for that one only.
function Said() {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <FloatingAlert dismissLabel={t("fridge.dismissNotice")} onDismiss={() => setDismissed(true)}>
      {t("app.waitingForSignal")}
    </FloatingAlert>
  );
}
