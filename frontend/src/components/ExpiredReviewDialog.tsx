import { useState } from "react";
import type { StockItem } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { useI18n } from "../i18n";
import { formatISODate } from "../utils/planDates";
import { allowsStillFine } from "../utils/expiry";
import { formatStockAmount } from "../utils/fridgeUnits";
import confirm from "./ConfirmDialog.module.css";

export type ExpiredChoice = "thrown_out" | "still_fine";

export interface ExpiredDecision {
  item: StockItem;
  choice: ExpiredChoice;
}

interface ExpiredReviewDialogProps {
  /** Already filtered to items past their expiry date, in display order. */
  items: StockItem[];
  onApply: (decisions: ExpiredDecision[]) => void;
  onSkip: () => void;
  applying?: boolean;
}

/**
 * Shown after a plan is finished, when the fridge holds items past their date.
 *
 * The list is machine-derived and every row starts unanswered, so the whole
 * dialog can be dismissed with one click. That is deliberate: this exists to
 * clean up the fridge and to correct expiry dates the receipt scanner guessed
 * wrong. Capturing waste is a by-product of a job the user already wanted done,
 * not a chore performed on the app's behalf.
 */
export function ExpiredReviewDialog({
  items,
  onApply,
  onSkip,
  applying = false,
}: ExpiredReviewDialogProps) {
  const { t, tn, locale } = useI18n();
  // Keyed by index into `items`, which is fixed for this dialog's lifetime —
  // the parent snapshots the expired list before opening it.
  const [choices, setChoices] = useState<Record<number, ExpiredChoice>>({});

  const handleConfirm = () => {
    onApply(
      items
        .map((item, i) => ({ item, choice: choices[i] }))
        .filter((d): d is ExpiredDecision => d.choice !== undefined),
    );
  };

  return (
    <ConfirmDialog
      title={t("expired.title")}
      message={tn("expired.body", items.length)}
      confirmLabel={t("expired.apply")}
      cancelLabel={t("expired.skip")}
      loadingLabel={t("expired.applying")}
      loading={applying}
      destructive={false}
      onConfirm={handleConfirm}
      onCancel={onSkip}
    >
      {/* Scrolls on its own and shrinks to the room the panel leaves, so a
          long list keeps the buttons on screen. ConfirmDialog's classes: token
          colours on its token panel. */}
      <div className={confirm.scroll}>
        {items.map((item, i) => (
          <fieldset key={item.id ?? `${item.name}-${item.expiration_date}-${i}`} className={confirm.group}>
            <legend className={confirm.legend}>{item.name}</legend>
            <p className={confirm.meta}>
              {t("expired.itemMeta", {
                amount: formatStockAmount(item.quantity_grams, item.unit, item.piece_grams, { t, locale }),
                date: item.expiration_date
                  ? formatISODate(item.expiration_date, locale)
                  : "—",
              })}
            </p>
            <div className={confirm.choices}>
              {/* "Keep it" only for a best-before date: past a use-by date,
                  or one whose kind is unknown, the only answers are
                  "threw it out" or none. */}
              {(allowsStillFine(item)
                ? ([["still_fine", "expired.stillFine"], ["thrown_out", "expired.thrownOut"]] as const)
                : ([["thrown_out", "expired.thrownOut"]] as const)
              ).map(([value, labelKey]) => (
                <label key={value} className={confirm.choice}>
                  <input
                    // One answer: a checkbox, so a second click takes it back.
                    // A lone radio could never be cleared again but by Skip.
                    type={allowsStillFine(item) ? "radio" : "checkbox"}
                    // Per-row group: sharing one name across rows would make the
                    // whole list a single choice.
                    name={`expired-${i}`}
                    value={value}
                    checked={choices[i] === value}
                    onChange={() =>
                      setChoices((prev) => {
                        if (prev[i] !== value) return { ...prev, [i]: value };
                        const next = { ...prev };
                        delete next[i];
                        return next;
                      })
                    }
                  />
                  {t(labelKey)}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      {items.some(allowsStillFine) && (
        <p className={confirm.note}>{t("expired.bestBeforeHint")}</p>
      )}
      <p className={confirm.note}>{t("expired.optionalHint")}</p>
    </ConfirmDialog>
  );
}
