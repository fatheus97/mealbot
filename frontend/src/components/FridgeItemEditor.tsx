import { useEffect, useId, useRef, useState } from "react";
import { lookupKeepTime } from "../api";
import { useIsMobile } from "../hooks/useIsMobile";
import { useI18n, type TranslationKey } from "../i18n";
import { Trans } from "../i18n/Trans";
import type { DateKind, FoodLookup, FridgeUnit, KeepTime, Tin } from "../types";
import {
  FRIDGE_UNITS,
  MAX_PIECE_GRAMS,
  UNIT_LABEL,
  inputValue,
  knownPieceGrams,
  parseAmount,
  toGrams,
} from "../utils/fridgeUnits";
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
  unit: FridgeUnit;
  // Grams of one piece, set only for "ks".
  piece_grams: number | null;
  // Edit only: the pack is open. Which part of the row that is, and until when
  // it keeps, the server works out when it is switched on.
  opened?: boolean;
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
  /** Edit only: the usual tin of the item, when it is a tinned food. */
  tin?: Tin | null;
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
  tin: initialTin = null,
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
  // The amount is typed in the item's unit; Save turns it into grams.
  // A new item starts empty: a number put there for them was saved as theirs.
  const initialQuantity = initialValues.quantity_grams
    ? inputValue(initialValues.quantity_grams, initialValues.unit, initialValues.piece_grams)
    : "";
  const initialWeight =
    initialValues.piece_grams === null ? "" : String(Math.round(initialValues.piece_grams * 10) / 10);
  const [unit, setUnit] = useState<FridgeUnit>(initialValues.unit);
  const unitNow = useRef(unit); // for a lookup that answers after pieces were picked
  const [quantity, setQuantity] = useState(initialQuantity);
  const [pieceWeight, setPieceWeight] = useState(initialWeight);
  // What g or ml held when pieces were picked, for a way back with no count typed.
  const [gramsBeforePieces, setGramsBeforePieces] = useState("");
  const [pieceWeightError, setPieceWeightError] = useState("");
  const [expiration, setExpiration] = useState(initialValues.expiration_date ?? "");
  // The user has typed or cleared the date themselves: no suggestion after that.
  const [dateTouched, setDateTouched] = useState(false);
  const [needToUse, setNeedToUse] = useState(initialValues.need_to_use);
  const [opened, setOpened] = useState(initialValues.opened);
  const [packKind, setPackKind] = useState<PackKind>(packKindOf(initialValues.date_kind));
  const [error, setError] = useState("");
  const [quantityError, setQuantityError] = useState("");
  // The last lookup, with the name it answered, so a reply to an older name
  // can never stand for the current one.
  const [lookup, setLookup] = useState<(FoodLookup & { query: string }) | null>(null);

  // Manual add, pack without a date (docs/food-storage-design.md, slice 6b):
  // the USDA FoodKeeper time for the name, as today + its short end. It is a
  // suggestion, never state: picking Use by or Best before drops it (design
  // check 2, a table date never stands under a pack kind), and so does the
  // user touching the date.
  const query = mode === "add" && packKind === "" && !dateTouched ? name.trim() : "";
  const keeps = query && lookup?.query === query ? lookup.keeps : null;
  // The tin outlives the date question: only another name takes it away.
  const tin = lookup?.query === name.trim() ? lookup.tin : name.trim() === initialValues.name.trim() ? initialTin : null;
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
        .then((found) => {
          setLookup({ query, ...found });
          const tinGrams = found.tin?.grams;
          if (tinGrams && unitNow.current === "ks") setPieceWeight((typed) => typed || String(tinGrams));
        })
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

  // Untouched, the amount is the stored grams exactly: the field shows pieces
  // to one decimal, and neither saving another field nor a unit switch may
  // round the grams with it.
  const amountUntouched =
    unit === initialValues.unit && quantity === initialQuantity && pieceWeight === initialWeight;

  // A unit switch never changes the grams silently. g and ml are the same
  // number. Pieces ask for the count (a count guessed from the grams would
  // change them on Save) and for the weight of one, prefilled only from the
  // item's own weight, its usual tin or an exact PIECE_WEIGHTS_G name, never a default.
  // Back from pieces, the field shows their grams.
  const switchUnit = (next: FridgeUnit) => {
    setQuantityError("");
    setPieceWeightError("");
    if (next === "ks") {
      setGramsBeforePieces(quantity);
      setQuantity("");
      const known = tin?.grams ?? knownPieceGrams(name);
      if (!pieceWeight && known !== null) setPieceWeight(String(known));
    } else if (unit === "ks") {
      const count = parseAmount(quantity) ?? 0;
      const weight = parseAmount(pieceWeight) ?? 0;
      setQuantity(
        amountUntouched
          ? String(initialValues.quantity_grams)
          : count > 0 && weight > 0
            ? String(Math.round(count * weight * 100) / 100)
            : gramsBeforePieces,
      );
    }
    unitNow.current = next;
    setUnit(next);
  };

  const handleOk = () => {
    if (!name.trim()) {
      setError(t("fridgeItem.nameRequired"));
      return;
    }
    const parsedQuantity = parseAmount(quantity) ?? 0;
    if (parsedQuantity <= 0) {
      setQuantityError(t("fridgeItem.quantityPositive"));
      return;
    }
    let pieceGrams: number | null = null;
    if (unit === "ks") {
      pieceGrams =
        pieceWeight === initialWeight && initialValues.piece_grams !== null
          ? initialValues.piece_grams
          : parseAmount(pieceWeight) ?? 0;
      if (pieceGrams <= 0 || pieceGrams > MAX_PIECE_GRAMS) {
        setPieceWeightError(t("fridgeItem.pieceWeightRequired"));
        return;
      }
    }
    onOk({
      name: name.trim(),
      quantity_grams: amountUntouched ? initialValues.quantity_grams : toGrams(parsedQuantity, unit, pieceGrams),
      expiration_date: date,
      need_to_use: needToUse,
      date_kind: kind,
      unit,
      piece_grams: pieceGrams,
      opened,
    });
  };

  // Digits and one dot or comma: a Czech phone's keypad has only the comma.
  const decimal = (set: (v: string) => void, clear: (v: string) => void) => (v: string) => {
    if (parseAmount(v) !== null) {
      set(v);
      clear("");
    }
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
        <div className={styles.amount}>
          <input
            id={`${id}-qty`}
            type="text"
            inputMode="decimal"
            className={`${newForm.field} ${styles.qty}`}
            value={quantity}
            onChange={(e) => decimal(setQuantity, setQuantityError)(e.target.value)}
            aria-invalid={quantityError ? true : undefined}
            aria-describedby={quantityError ? `${id}-qty-error` : undefined}
          />
          {/* Native radios under the labels, as the pack kinds below. */}
          <div role="radiogroup" aria-label={t("fridgeItem.unit")} className={styles.units}>
            {FRIDGE_UNITS.map((value) => (
              <label key={value} className={`${styles.kind} ${styles.unit}`}>
                <input
                  type="radio"
                  name={`${id}-unit`}
                  value={value}
                  checked={unit === value}
                  onChange={() => switchUnit(value)}
                  className={ui.srOnly}
                />
                {t(UNIT_LABEL[value])}
              </label>
            ))}
          </div>
        </div>
        {quantityError && <p id={`${id}-qty-error`} className={styles.error}>{quantityError}</p>}
      </div>

      {unit === "ks" && (
        <div className={styles.field}>
          <p className={styles.piece}>
            <Trans
              k="fridgeItem.pieceWeight"
              nodes={{
                weight: (
                  <input
                    type="text"
                    inputMode="decimal"
                    className={`${newForm.field} ${styles.weight}`}
                    value={pieceWeight}
                    onChange={(e) => decimal(setPieceWeight, setPieceWeightError)(e.target.value)}
                    aria-label={t("fridgeItem.pieceWeightLabel")}
                    aria-invalid={pieceWeightError ? true : undefined}
                    aria-describedby={pieceWeightError ? `${id}-piece-error` : undefined}
                  />
                ),
              }}
            />
          </p>
          {pieceWeightError && <p id={`${id}-piece-error`} className={styles.error}>{pieceWeightError}</p>}
        </div>
      )}

      {tin && tin.grams < tin.total_grams && (
        <p role="note" className={newForm.note}>
          {t("fridgeItem.drained", { total: tin.total_grams, grams: tin.grams })}
        </p>
      )}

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

      {opened !== undefined && (
        <SwitchRow
          used="opened"
          label={t("fridgeItem.opened")}
          note={t(initialValues.opened && !opened ? "fridgeItem.closedNote" : "fridgeItem.openedNote")}
          checked={opened}
          onChange={setOpened}
        />
      )}

      {needToUseEnabled && (
        // What the switch does beyond the tag (B6): New meal prefills the item.
        <SwitchRow
          used="use_soon"
          label={t("fridgeItem.needToUse")}
          note={t("fridgeItem.needToUseNote")}
          checked={needToUse}
          onChange={setNeedToUse}
        />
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
