import { useEffect, useId, useState } from "react";
import { lookupKeepTime } from "../api";
import { useIsMobile } from "../hooks/useIsMobile";
import { useI18n, type TranslationKey } from "../i18n";
import type { DateKind, KeepTime } from "../types";
import { addDaysISO, todayISO } from "../utils/planDates";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";
import { SwitchRow } from "./NewFormParts";
import styles from "./FridgeItemEditor.module.css";

export interface FridgeItemValues {
  name: string;
  quantity_grams: number;
  expiration_date: string | null;
  need_to_use: boolean;
  date_kind: DateKind | null;
}

// What the picker can say: a pack prints a use-by or a best-before date, and
// "" is "not from the pack".
type PackKind = "use_by" | "best_before" | "";
const packKindOf = (kind: DateKind | null): PackKind =>
  kind === "use_by" || kind === "best_before" ? kind : "";

const PACK_KINDS: [PackKind, TranslationKey][] = [
  ["", "fridgeItem.dateKindNone"],
  ["use_by", "fridgeItem.dateKindUseBy"],
  ["best_before", "fridgeItem.dateKindBestBefore"],
];

// How long after the last keystroke a name is looked up.
const LOOKUP_DELAY_MS = 400;

interface FridgeItemEditorProps {
  mode: "add" | "edit";
  initialValues: FridgeItemValues;
  /** Saves and leaves the screen. */
  onOk: (values: FridgeItemValues) => void;
  /** Leaves the screen without saving (the back arrow). */
  onCancel: () => void;
  /** Edit only: removes the item, by way of the fridge's remove question. */
  onRemove?: () => void;
  /** Over the form, e.g. "Rice · pack 2 of 3" for one pack of a group. */
  context?: string;
  // Mirrors User.need_to_use_enabled — hides the field entirely when the user
  // has turned the feature off, rather than showing a control with no visible
  // effect (fridge reads mask need_to_use to false while disabled). The
  // underlying value still round-trips unchanged so re-enabling restores it.
  needToUseEnabled?: boolean;
}

/** One fridge item, added or edited, as its own screen (board P-FridgeItem;
 *  the same layout on a desktop, docs/visual-remake-build.md Q64). */
export function FridgeItemEditor({
  mode,
  initialValues,
  onOk,
  onCancel,
  onRemove,
  context,
  needToUseEnabled = true,
}: FridgeItemEditorProps) {
  const { t, tn } = useI18n();
  const isMobile = useIsMobile();
  const id = useId();
  const [name, setName] = useState(initialValues.name);
  const [quantity, setQuantity] = useState(String(initialValues.quantity_grams));
  const [expiration, setExpiration] = useState(initialValues.expiration_date ?? "");
  // The user has typed or cleared the date themselves: no suggestion after that.
  const [dateTouched, setDateTouched] = useState(false);
  const [needToUse, setNeedToUse] = useState(initialValues.need_to_use);
  const [packKind, setPackKind] = useState<PackKind>(packKindOf(initialValues.date_kind));
  const [error, setError] = useState("");
  const [quantityError, setQuantityError] = useState("");
  // The last lookup, with the name it answered, so a reply to an older name
  // can never stand for the current one.
  const [lookup, setLookup] = useState<{ query: string; keeps: KeepTime | null } | null>(null);

  // Manual add, pack without a date (docs/food-storage-design.md, slice 6b):
  // the USDA FoodKeeper time for the name, as today + its short end. It is a
  // suggestion, never state: picking Use by or Best before drops it (design
  // check 2, a table date never stands under a pack kind), and so does the
  // user touching the date.
  const query = mode === "add" && packKind === "" && !dateTouched ? name.trim() : "";
  const keeps = query && lookup?.query === query ? lookup.keeps : null;
  const suggested = keeps ? addDaysISO(todayISO(), keeps.low_days) : null;
  const shownDate = suggested ?? expiration;

  // The kind Save stores. "No" keeps an estimate only while its date and name
  // are untouched: a date typed by hand is unknown unless the pack says which
  // kind it is, and an estimate made for another name says nothing about this
  // one. The Estimate tag beside the date reads the same value.
  const date = shownDate || null;
  const was = initialValues.date_kind;
  const untouched = date === initialValues.expiration_date && name.trim() === initialValues.name.trim();
  const unpacked = packKindOf(was) === "" && untouched ? was : null;
  const kind: DateKind | null =
    date === null ? null : packKind || (suggested !== null ? "estimated_table" : unpacked);
  const estimate = kind === "estimated_table" || kind === "estimated_ai";

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      lookupKeepTime(query, controller.signal)
        .then((found) => setLookup({ query, keeps: found }))
        // No suggestion is the safe failure: the user types the date as before.
        .catch(() => undefined);
    }, LOOKUP_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const keepsLine = (k: KeepTime): string => {
    if (k.low === k.high) {
      return k.unit === "Days" ? tn("storage.keepsDays", k.high) : tn("storage.keepsWeeks", k.high);
    }
    return k.unit === "Days"
      ? tn("storage.keepsDaysRange", k.high, { low: k.low })
      : tn("storage.keepsWeeksRange", k.high, { low: k.low });
  };

  const handleOk = () => {
    if (!name.trim()) {
      setError(t("fridgeItem.nameRequired"));
      return;
    }
    const parsedQuantity = Number(quantity);
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0) {
      setQuantityError(t("fridgeItem.quantityPositive"));
      return;
    }
    onOk({
      name: name.trim(),
      quantity_grams: parsedQuantity,
      expiration_date: date,
      need_to_use: needToUse,
      date_kind: kind,
    });
  };

  const tall = isMobile ? ` ${ui.tall}` : "";

  return (
    <section className={styles.screen} aria-labelledby={`${id}-title`}>
      <div className={ui.subBar}>
        <button type="button" onClick={onCancel} aria-label={t("fridgeItem.back")} className={ui.iconButton}>
          <span aria-hidden="true">‹</span>
        </button>
        <h2 id={`${id}-title`} className={ui.subTitle}>
          {mode === "add" ? t("fridgeItem.addTitle") : t("fridgeItem.editTitle")}
        </h2>
      </div>

      {context && <p className={ui.eyebrow}>{context}</p>}

      <div className={styles.field}>
        <label htmlFor={`${id}-name`} className={ui.eyebrow}>{t("fridgeItem.name")}</label>
        <input
          id={`${id}-name`}
          type="text"
          className={newForm.field}
          value={name}
          onChange={(e) => { setName(e.target.value); setError(""); }}
          placeholder={t("fridgeItem.namePlaceholder")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-name-error` : undefined}
          autoFocus
        />
        {error && <p id={`${id}-name-error`} className={styles.error}>{error}</p>}
      </div>

      <div className={styles.field}>
        <label htmlFor={`${id}-qty`} className={ui.eyebrow}>{t("fridgeItem.quantity")}</label>
        <input
          id={`${id}-qty`}
          type="text"
          inputMode="decimal"
          className={`${newForm.field} ${styles.qty}`}
          value={quantity}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "" || /^\d*\.?\d*$/.test(v)) {
              setQuantity(v);
              setQuantityError("");
            }
          }}
          aria-invalid={quantityError ? true : undefined}
          aria-describedby={quantityError ? `${id}-qty-error` : undefined}
        />
        {quantityError && <p id={`${id}-qty-error`} className={styles.error}>{quantityError}</p>}
      </div>

      <div className={styles.field}>
        <label htmlFor={`${id}-date`} className={ui.eyebrow}>{t("fridgeItem.expiration")}</label>
        <span className={styles.date}>
          <input
            id={`${id}-date`}
            type="date"
            className={`${newForm.field} ${newForm.inline}`}
            value={shownDate}
            onChange={(e) => { setExpiration(e.target.value); setDateTouched(true); }}
          />
          {estimate && <span className={ui.tag}>{t("storage.kindEstimate")}</span>}
        </span>
      </div>

      {/* Always there on an add: "No" is what lets the table suggest the
          date above, and Use by or Best before takes the suggestion away. */}
      {(mode === "add" || shownDate) && (
        <fieldset className={styles.kinds}>
          <legend className={ui.eyebrow}>{t("fridgeItem.dateKind")}</legend>
          <div className={styles.segmented}>
            {PACK_KINDS.map(([value, label]) => (
              <label key={value} className={styles.kind}>
                <input
                  type="radio"
                  name={`${id}-kind`}
                  value={value}
                  checked={packKind === value}
                  onChange={() => setPackKind(value)}
                  className={ui.srOnly}
                />
                {t(label)}
              </label>
            ))}
          </div>
          {/* The source line, on an add only. Its two lines are reserved, so
              nothing under it jumps when the lookup answers. Under a pack
              kind it says why the date is empty: the suggestion went with
              the pick (design check 2), and the pack's own date belongs there. */}
          {mode === "add" && (
            <p className={`${newForm.note} ${styles.source}`}>
              {keeps ? keepsLine(keeps) : packKind !== "" && !shownDate ? t("fridgeItem.typePackDate") : null}
            </p>
          )}
        </fieldset>
      )}

      {needToUseEnabled && (
        <SwitchRow label={t("fridgeItem.needToUse")} checked={needToUse} onChange={setNeedToUse} />
      )}

      <div className={styles.footer}>
        {mode === "edit" && onRemove && (
          <button type="button" onClick={onRemove} className={`${ui.secondary} ${styles.remove}${tall}`}>
            {t("fridge.remove")}
          </button>
        )}
        <button type="button" onClick={handleOk} className={`${ui.primary} ${styles.save}${tall}`}>
          {t("fridgeItem.save")}
        </button>
      </div>
    </section>
  );
}
