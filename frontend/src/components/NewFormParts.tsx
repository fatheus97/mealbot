import { useId, useState, type ReactNode } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import { useI18n } from "../i18n";
import { DietarySelector } from "./DietarySelector";
import type { Allergen, DietType } from "../types";
import ui from "../theme/ui.module.css";
import newForm from "./NewForm.module.css";

/**
 * Pieces of the two New forms, Cook now and Plan (boards P-New-*, D-New). Each
 * keeps today's control underneath, so labels, keyboard and tests read the same
 * field: a stepper is the number field between − and +, a switch is a checkbox.
 */

/** A count with − and + beside it. Typing works as before; the buttons step
 *  by one and stop at the bounds. */
export function Stepper({ label, hint, value, min, max, onChange, fewerLabel, moreLabel }: {
  label: string;
  /** An InfoHint, outside the label so the label names only the field. */
  hint?: ReactNode;
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
  fewerLabel: string;
  moreLabel: string;
}) {
  const id = useId();
  return (
    <div className={newForm.row}>
      <span className={newForm.rowLabel}>
        <label htmlFor={id}>{label}</label>
        {hint}
      </span>
      <button
        type="button"
        className={ui.iconButton}
        aria-label={fewerLabel}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        −
      </button>
      <input
        id={id}
        type="number"
        className={newForm.count}
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(Number(e.target.value) || 1)}
      />
      <button
        type="button"
        className={ui.iconButton}
        aria-label={moreLabel}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </button>
    </div>
  );
}

/** An on/off choice drawn as a switch: a checkbox with role="switch". */
export function SwitchRow({ label, hint, note, checked, onChange }: {
  label: string;
  hint?: ReactNode;
  /** A muted line under the label. */
  note?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className={newForm.row}>
      <span className={newForm.summary}>
        <span className={newForm.label}>
          <label htmlFor={id}>{label}</label>
          {hint}
        </span>
        {note && <span className={newForm.note}>{note}</span>}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className={newForm.switch}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </div>
  );
}

/** Diets and allergies for this run: what is chosen, and Edit opening the
 *  chips. The chips stay mounted while closed, so nothing chosen is lost. */
export function DietChoice({ dietTypes, allergens, onToggleDiet, onToggleAllergen }: {
  dietTypes: DietType[];
  allergens: Allergen[];
  onToggleDiet: (diet: DietType) => void;
  onToggleAllergen: (allergen: Allergen) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const chosen = [
    ...dietTypes.map((d) => t(`diet.${d}` as const)),
    ...allergens.map((a) => t(`allergen.${a}` as const)),
  ];
  return (
    <div className={newForm.block}>
      <div className={newForm.rowLabel}>
        <span className={newForm.summary}>
          <span>{t("form.dietTitle")}</span>
          <span className={newForm.note}>{chosen.length > 0 ? chosen.join(", ") : t("form.dietNone")}</span>
        </span>
        {/* Its own name: a plan's meal cards below have Edit buttons too. The
            name starts with the visible word, so speech input finds it. */}
        <button
          type="button"
          className={newForm.link}
          aria-label={t("form.dietEditLabel")}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((was) => !was)}
        >
          {t("form.dietEdit")}
        </button>
      </div>
      <div id={panelId} hidden={!open}>
        <DietarySelector
          dietTypes={dietTypes}
          allergens={allergens}
          onToggleDiet={onToggleDiet}
          onToggleAllergen={onToggleAllergen}
        />
      </div>
    </div>
  );
}

/** Tastes, foods to avoid and a note: behind one row on a phone, open on a
 *  desktop. The same tree either way, so crossing 640px remounts no field. */
export function MoreWishes({ summary, children }: { summary: string; children: ReactNode }) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <>
      {isMobile && (
        <button
          type="button"
          className={newForm.disclosure}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((was) => !was)}
        >
          <span className={newForm.disclosureText}>
            {t("form.more")} <span className={newForm.muted}>{summary}</span>
          </span>
          <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </button>
      )}
      <div id={panelId} hidden={isMobile && !open}>
        {children}
      </div>
    </>
  );
}
