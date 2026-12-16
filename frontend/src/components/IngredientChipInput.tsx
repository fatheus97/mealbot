import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import styles from "./IngredientChipInput.module.css";

interface IngredientChipInputProps {
  values: string[];
  onChange: (next: string[]) => void;
  suggestions: string[];
  placeholder?: string;
  id?: string;
  /**
   * Hard cap on chips. The server truncates past its own limit WITHOUT telling
   * anyone, so the count is always shown and commits stop at the cap — the user
   * sees the ceiling instead of losing entries to it.
   */
  maxItems?: number;
}

const MAX_SUGGESTIONS = 8;

/**
 * Chip input with autocomplete against a fridge ingredient list.
 *
 * Enter or comma commits the current text as a chip (fridge match OR free-form).
 * Backspace on empty input removes the last chip. Clicking a suggestion commits it.
 * Duplicates are silently ignored (case-insensitive).
 */
export function IngredientChipInput({
  values,
  onChange,
  suggestions,
  placeholder,
  id,
  maxItems,
}: IngredientChipInputProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [isFocused, setIsFocused] = useState(false);
  // The blur's delayed hide. A refocus cancels it, and so does unmount: a
  // timer left behind fires into a torn-down page (in CI, after jsdom is
  // gone, as `window is not defined` from react-dom).
  const blurTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(blurTimer.current), []);
  const inputRef = useRef<HTMLInputElement>(null);

  const lowerValues = useMemo(
    () => new Set(values.map((v) => v.trim().toLowerCase())),
    [values],
  );

  const isFull = maxItems !== undefined && values.length >= maxItems;

  const filteredSuggestions = useMemo(() => {
    const q = draft.trim().toLowerCase();
    if (!q || isFull) return [];
    return suggestions
      .filter((s) => {
        const sl = s.toLowerCase();
        return sl.includes(q) && !lowerValues.has(sl);
      })
      .slice(0, MAX_SUGGESTIONS);
  }, [draft, suggestions, lowerValues, isFull]);

  const commitChip = (raw: string) => {
    // Split on commas so a pasted "a, b, c" becomes separate chips — and, crucially, so a
    // committed chip can NEVER itself contain a comma. Call sites that serialize the chip
    // list into a comma-joined string (e.g. MealPlanner's persisted "avoid" field) rely on
    // that: a comma inside a chip would be indistinguishable from the separator on the next
    // parse, silently multiplying items. Typing a comma is already intercepted by keydown;
    // this covers the paste path, which lands as one onChange with the commas intact.
    const parts = raw.split(",").map((p) => p.trim()).filter((p) => p.length > 0);
    const seen = new Set(lowerValues);
    const additions: string[] = [];
    for (const part of parts) {
      const key = part.toLowerCase();
      if (seen.has(key)) continue; // skip existing + intra-paste duplicates
      seen.add(key);
      additions.push(part);
    }
    // Stop AT the cap rather than letting the server drop the overflow silently.
    // Pasting "a, b, c" into the last free slot keeps "a" and drops the rest —
    // the counter next to the field is what shows why.
    const room = maxItems === undefined ? additions.length : maxItems - values.length;
    const accepted = additions.slice(0, Math.max(0, room));
    if (accepted.length > 0) onChange([...values, ...accepted]);
    // KEEP the draft only when the CAP is what rejected everything. Clearing
    // then would wipe what the user just typed with no trace — the same
    // silent-loss failure this cap exists to prevent, only moved into the input.
    //
    // Keyed off the cap explicitly rather than off `room`: with no maxItems,
    // `room` is additions.length, which is also 0 when every part was a
    // duplicate — so testing `room` would leave the draft stuck on an UNCAPPED
    // field whenever dedup was the only thing rejecting it. Duplicates still
    // clear (the value is already on screen as a chip), and so does a partial
    // accept — something landed, and the counter explains the rest.
    const blockedByCap =
      maxItems !== undefined && additions.length > 0 && accepted.length === 0;
    if (!blockedByCap) setDraft("");
  };

  const removeChip = (index: number) => {
    const next = values.slice();
    next.splice(index, 1);
    onChange(next);
  };

  const showSuggestions = isFocused && filteredSuggestions.length > 0;

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitChip(showSuggestions ? filteredSuggestions[0] : draft);
    } else if (e.key === "Tab" && showSuggestions) {
      e.preventDefault();
      commitChip(filteredSuggestions[0]);
    } else if (e.key === "Backspace" && draft === "" && values.length > 0) {
      e.preventDefault();
      removeChip(values.length - 1);
    }
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.frame} onClick={() => inputRef.current?.focus()}>
        {values.map((chip, idx) => (
          <span key={`${chip}-${idx}`} className={ui.chip}>
            {chip}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeChip(idx);
              }}
              aria-label={t("chips.remove", { chip })}
              className={ui.chipRemove}
            >
              ×
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            clearTimeout(blurTimer.current);
            setIsFocused(true);
          }}
          // Delay blur so suggestion onMouseDown can fire first.
          onBlur={() => {
            clearTimeout(blurTimer.current);
            blurTimer.current = setTimeout(() => setIsFocused(false), 120);
          }}
          placeholder={values.length === 0 ? placeholder : ""}
          className={styles.input}
        />
      </div>

      {maxItems !== undefined && (
        // ALWAYS rendered once maxItems is set, never `{isFull && ...}`. This
        // sits directly above other form controls, so mounting it on demand
        // would push them down mid-interaction (the CLS trap in
        // .claude/rules/frontend.md).
        <div aria-live="polite" className={isFull ? `${styles.count} ${styles.full}` : styles.count}>
          {isFull
            ? t("chips.limitReached", { max: String(maxItems) })
            : t("chips.count", { count: String(values.length), max: String(maxItems) })}
        </div>
      )}

      {showSuggestions && (
        <ul role="listbox" className={styles.suggestions}>
          {filteredSuggestions.map((s) => (
            <li
              key={s}
              role="option"
              aria-selected={false}
              // onMouseDown fires before the input's onBlur, so the click
              // registers before the suggestion list disappears.
              onMouseDown={(e) => {
                e.preventDefault();
                commitChip(s);
              }}
              className={styles.option}
            >
              {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
