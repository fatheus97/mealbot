import { useId, useState } from "react";
import { MEAL_TYPES, type MealType } from "../constants/mealTypes";
import { useI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import styles from "./DayLayoutEditor.module.css";

// Cheap-enough stable ID. crypto.randomUUID is not always available in the
// Node jsdom test environment without polyfills, so fall back to a random
// string. Collisions inside a single layout are astronomically unlikely.
const newId = (): string =>
  (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `slot-${Math.random().toString(36).slice(2)}-${Date.now()}`);

interface DayLayoutEditorProps {
  value: MealType[];
  onChange: (next: MealType[]) => void;
  // Cap the number of slots. Default matches the backend _MAX_LAYOUT_SLOTS (8).
  maxSlots?: number;
  // Disable all controls (used when the parent form is saving).
  disabled?: boolean;
  // Aria label for the whole region.
  ariaLabel?: string;
}

// Editable, reorderable list of meal-type slots. No drag-and-drop — using
// real buttons for up/down/remove keeps this mobile-friendly and keyboard-
// accessible without pulling in a DnD library. Each slot is a native <select>
// bound to the centralised MealType taxonomy.
export function DayLayoutEditor({
  value,
  onChange,
  maxSlots = 8,
  disabled = false,
  ariaLabel,
}: DayLayoutEditorProps) {
  const { t } = useI18n();
  const labelId = useId();
  const label = ariaLabel ?? t("layout.ariaLabel");

  // Stable per-slot ID so React can preserve DOM identity across reorder —
  // without this, focus on ↑ / ↓ buttons is dropped to the body when the user
  // moves a slot. Slot values can repeat (two "snack" entries is valid), so
  // we can't key on the enum value itself.
  const [ids, setIds] = useState<string[]>(() => value.map(newId));
  // "Adjusting state while rendering" pattern
  // (https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes):
  // if the parent passes a fresh value array with a different length (e.g.
  // after profile load), resize the id array in the same pass. Calling
  // setIds here is safe — React discards this render and re-runs with the
  // new state. An internal same-length mutation by the helpers below keeps
  // `value` and `ids` aligned without hitting this branch.
  const [syncedLength, setSyncedLength] = useState(value.length);
  if (syncedLength !== value.length) {
    setSyncedLength(value.length);
    setIds((prev) => value.map((_, i) => prev[i] ?? newId()));
  }

  const atMax = value.length >= maxSlots;

  const replaceAt = (idx: number, next: MealType) => {
    const arr = [...value];
    arr[idx] = next;
    onChange(arr);
  };

  const removeAt = (idx: number) => {
    setIds((prev) => prev.filter((_, i) => i !== idx));
    onChange(value.filter((_, i) => i !== idx));
  };

  const moveUp = (idx: number) => {
    if (idx <= 0) return;
    setIds((prev) => {
      const arr = [...prev];
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      return arr;
    });
    const arr = [...value];
    [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
    onChange(arr);
  };

  const moveDown = (idx: number) => {
    if (idx >= value.length - 1) return;
    setIds((prev) => {
      const arr = [...prev];
      [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      return arr;
    });
    const arr = [...value];
    [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
    onChange(arr);
  };

  const addSlot = () => {
    if (atMax) return;
    setIds((prev) => [...prev, newId()]);
    // Default new slot to main_course — it's the least opinionated choice and
    // what users most often add when extending a layout.
    onChange([...value, "main_course"]);
  };

  return (
    <div aria-labelledby={labelId} className={styles.editor}>
      <span id={labelId} className={ui.srOnly}>
        {label}
      </span>
      {value.length === 0 && <p className={styles.empty}>{t("layout.empty")}</p>}
      <ol className={styles.slots}>
        {value.map((slot, idx) => (
          <li key={ids[idx] ?? idx} className={styles.slot}>
            <span className={styles.number}>{idx + 1}.</span>
            <select
              aria-label={t("layout.slot", { n: idx + 1 })}
              value={slot}
              disabled={disabled}
              onChange={(e) => replaceAt(idx, e.target.value as MealType)}
              className={styles.select}
            >
              {MEAL_TYPES.map((mt) => (
                <option key={mt} value={mt}>
                  {t(`mealType.${mt}` as const)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={t("layout.moveUp", { n: idx + 1 })}
              onClick={() => moveUp(idx)}
              disabled={disabled || idx === 0}
              className={ui.iconButton}
            >
              ↑
            </button>
            <button
              type="button"
              aria-label={t("layout.moveDown", { n: idx + 1 })}
              onClick={() => moveDown(idx)}
              disabled={disabled || idx === value.length - 1}
              className={ui.iconButton}
            >
              ↓
            </button>
            <button
              type="button"
              aria-label={t("layout.remove", { n: idx + 1 })}
              onClick={() => removeAt(idx)}
              disabled={disabled}
              className={`${ui.iconButton} ${styles.remove}`}
            >
              ✕
            </button>
          </li>
        ))}
      </ol>
      <button type="button" onClick={addSlot} disabled={disabled || atMax} className={styles.add}>
        {/* The LABEL still keys off atMax alone — "max 8" is only true at the
            cap, and would be a lie while merely saving. */}
        {atMax ? t("layout.addSlotMax", { max: maxSlots }) : t("layout.addSlot")}
      </button>
    </div>
  );
}
