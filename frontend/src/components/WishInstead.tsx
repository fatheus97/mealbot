import { useId, useState } from "react";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { useI18n } from "../i18n";
import { ConfirmDialog } from "./ConfirmDialog";
import newForm from "./NewForm.module.css";

/** Two other dishes did not do: what would they like? The new one is made behind it. */
export function WishInstead({ dish, said, onAsk, onClose }: {
  dish: string;
  /** What they wrote the last time. It is not kept anywhere, so it is here to go on from. */
  said: string;
  onAsk: (wish: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [wish, setWish] = useState(said);
  return (
    <ConfirmDialog
      title={t("draft.wishTitle")}
      message={t("draft.wishMessage", { name: dish })}
      confirmLabel={t("draft.wishConfirm")}
      destructive={false}
      onCancel={onClose}
      onConfirm={() => onAsk(wish.trim())}
    >
      <div className={`${newForm.block} ${newForm.asked}`}>
        <label htmlFor={id} className={newForm.label}>{t("addMeal.wish")}</label>
        <textarea
          id={id}
          className={newForm.field}
          rows={3}
          value={wish}
          maxLength={FIELD_LIMITS.mealWish}
          placeholder={t("addMeal.wishPlaceholder")}
          aria-describedby={`${id}-note`}
          onChange={(e) => setWish(e.target.value)}
        />
        <p id={`${id}-note`} className={newForm.note}>{t("addMeal.wishNote")}</p>
      </div>
    </ConfirmDialog>
  );
}
