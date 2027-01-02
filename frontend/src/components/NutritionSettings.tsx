import { useAuth } from "../contexts/AuthContext";
import { useUpdateUserProfile, useUserProfile } from "../hooks/useServerState";
import { thisShop } from "../appstore/mealbotStore";
import { canImportMeals, canSaveMeals } from "../health/appleHealth";
import { useI18n } from "../i18n";
import { useHealthStore } from "../store/useHealthStore";
import { HealthImport } from "./HealthImport";
import { SwitchRow } from "./NewFormParts";
import styles from "./Settings.module.css";

/**
 * Everything about a meal's figures in one place: whether the app shows them
 * (the account's setting) and, in the phone apps, whether a cooked meal goes to
 * Apple Health or Health Connect (this phone's). Neither needs the other.
 */
export function NutritionSettings() {
  const { t } = useI18n();
  const { userId } = useAuth();
  const { data: profile } = useUserProfile(userId);
  const save = useUpdateUserProfile();
  const { on, setOn } = useHealthStore();
  const shop = thisShop();
  // The save ends with a fresh profile, so a failed one puts the switch back.
  const shown = (save.isPending ? save.variables.show_nutrition : profile?.show_nutrition) ?? false;

  return (
    <div>
      {profile && (
        <>
          <SwitchRow
            used="nutrition"
            label={t("prefs.showNutrition")}
            note={t("prefs.showNutritionHint")}
            checked={shown}
            onChange={(show_nutrition) => save.mutate({ show_nutrition })}
          />
          <p role="status" className={`${save.isError ? styles.error : styles.note} ${styles.status}`}>
            {save.isPending && t("prefs.saving")}
            {save.isSuccess && t("settings.saved")}
            {save.isError && t("settings.saveFailed")}
          </p>
        </>
      )}
      {canSaveMeals() && (
        <>
          <SwitchRow
            used="phone_health"
            label={t(`phoneHealth.${shop}.switch`)}
            note={t(`phoneHealth.${shop}.text`)}
            checked={on}
            onChange={setOn}
          />
          <p className={styles.note}>{t(on ? `phoneHealth.${shop}.change` : "phoneHealth.off")}</p>
          {on && canImportMeals() && <HealthImport />}
        </>
      )}
    </div>
  );
}
