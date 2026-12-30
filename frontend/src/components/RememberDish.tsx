import { useId, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useRememberTaste, useUserProfile } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { addTastes, asTaste, type DishField } from "../utils/tastes";
import { ConfirmDialog } from "./ConfirmDialog";
import newForm from "./NewForm.module.css";

/** After a dish made by somebody's own words: may it join what they like? It
 *  goes into the lists in Preferences, where they see it and can take it away.
 *  ``field`` is the list with room for it (utils/tastes: listFor). */
export function RememberDish({ name, field, onClose }: {
  name: string;
  field: DishField;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const save = useRememberTaste();
  const [words, setWords] = useState(() => asTaste(name));
  const { userId } = useAuth();
  const list = useUserProfile(userId).data?.tastes?.[field] ?? [];
  return (
    <ConfirmDialog
      title={t("remember.title")}
      message={t("remember.message", { name })}
      confirmLabel={t("remember.save")}
      loadingLabel={t("remember.saving")}
      cancelLabel={t("remember.no")}
      destructive={false}
      confirmDisabled={addTastes(list, words).length === list.length}
      loading={save.isPending}
      error={save.isError ? t("remember.failed") : null}
      onCancel={onClose}
      onConfirm={() => save.mutate({ field, words }, { onSuccess: onClose })}
    >
      <div className={`${newForm.block} ${newForm.asked}`}>
        <label htmlFor={id} className={newForm.label}>{t(`remember.${field}` as const)}</label>
        <input
          id={id}
          className={newForm.field}
          value={words}
          maxLength={50}
          aria-describedby={`${id}-note`}
          disabled={save.isPending}
          onChange={(e) => setWords(e.target.value)}
        />
        <p id={`${id}-note`} className={newForm.note}>{t("remember.note")}</p>
      </div>
    </ConfirmDialog>
  );
}
