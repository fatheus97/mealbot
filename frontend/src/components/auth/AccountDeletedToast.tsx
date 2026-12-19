import { useEffect, useState } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { useI18n } from "../../i18n";
import { Toast } from "./Toast";

/**
 * Says that the account is gone. The dialog that deleted it unmounts with the
 * session, and the sign-in screen that follows looks like any other logout, so
 * nobody could tell whether it had worked. At the app root for that reason.
 * Not for the next person to sign in here.
 */
export function AccountDeletedToast() {
  const { userId } = useAuth();
  const { t } = useI18n();
  const [deleted, setDeleted] = useState(false);

  useEffect(() => {
    const onDeleted = () => setDeleted(true);
    window.addEventListener("mealbot:account-deleted", onDeleted);
    return () => window.removeEventListener("mealbot:account-deleted", onDeleted);
  }, []);

  // The session ends first, in the same render as the event (DeleteAccountModal).
  if (deleted && userId !== null) setDeleted(false);
  if (!deleted) return null;
  return <Toast success onClose={() => setDeleted(false)}>{t("auth.deleteAccount.done")}</Toast>;
}
