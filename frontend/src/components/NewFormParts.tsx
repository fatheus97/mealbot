import { useId, useState, type ReactNode } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import { useI18n } from "../i18n";
import { isAllergen, isDiet } from "../constants/dietary";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { parseList, usePreferencesStore } from "../store/usePreferencesStore";
import { DietarySelector } from "./DietarySelector";
import { InfoHint } from "./InfoHint";
import type { Allergen, DietaryProfile, DietType } from "../types";
import ui from "../theme/ui.module.css";
import { tracesOf } from "../utils/dietDraft";
import newForm from "./NewForm.module.css";

/**
 * Pieces of the two New forms, Cook now and Plan (boards P-New-*, D-New). Each
 * keeps today's control underneath, so labels, keyboard and tests read the same
 * field: a stepper is the number field between − and +, a switch is a checkbox.
 */

/** A count with − and + beside it. Typing works as before; the buttons step
 *  by one and stop at the bounds. aria-disabled, not disabled: reaching a
 *  bound must not disable the button under the keyboard focus, which would
 *  drop focus to <body> (as in PlanDay). */
export function Stepper({ label, hint, note, value, min, max, onChange, fewerLabel, moreLabel }: {
  label: string;
  /** An InfoHint, outside the label so the label names only the field. */
  hint?: ReactNode;
  /** A muted line under the label. */
  note?: string;
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
  fewerLabel: string;
  moreLabel: string;
}) {
  const id = useId();
  const noteId = useId();
  return (
    <div className={newForm.row}>
      <span className={newForm.summary}>
        <span className={newForm.label}>
          <label htmlFor={id}>{label}</label>
          {hint}
        </span>
        {note && <span id={noteId} className={newForm.note}>{note}</span>}
      </span>
      <button
        type="button"
        className={ui.iconButton}
        aria-label={fewerLabel}
        aria-disabled={value <= min}
        onClick={() => value > min && onChange(value - 1)}
      >
        −
      </button>
      <input
        id={id}
        type="number"
        className={newForm.count}
        aria-describedby={note ? noteId : undefined}
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(Number(e.target.value) || 1)}
      />
      <button
        type="button"
        className={ui.iconButton}
        aria-label={moreLabel}
        aria-disabled={value >= max}
        onClick={() => value < max && onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}

/** An on/off choice drawn as a switch: a checkbox with role="switch". */
export function SwitchRow({ label, hint, note, checked, onChange, used }: {
  label: string;
  hint?: ReactNode;
  /** A muted line under the label. */
  note?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Its name in the daily totals (utils/featureUse.ts). */
  used?: string;
}) {
  const id = useId();
  const noteId = useId();
  return (
    <div className={newForm.row}>
      <span className={newForm.summary}>
        <span className={newForm.label}>
          <label htmlFor={id}>{label}</label>
          {hint}
        </span>
        {note && <span id={noteId} className={newForm.note}>{note}</span>}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className={newForm.switch}
        data-used={used}
        aria-describedby={note ? noteId : undefined}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </div>
  );
}

/** Someone alone in their household cooks with what the form says, not with
 *  their saved profile (docs/household-design.md, Q6 to Q9). Whoever has one
 *  reads that here, and a tap adds it: never on its own, and never taking out
 *  what is already chosen. */
function UnusedProfile({ saved }: { saved: DietaryProfile }) {
  const { t } = useI18n();
  const {
    dietTypes, allergens, avoidTraces, avoidIngredients, toggleDietType, toggleAllergen, setAvoidTraces, setAvoidIngredients,
  } = usePreferencesStore();
  const diets = saved.diet_types.filter(isDiet);
  const allergies = saved.allergens.filter(isAllergen);
  if (diets.length + allergies.length + saved.avoid_ingredients.length === 0) return null;

  const avoid = parseList(avoidIngredients);
  const moreDiets = diets.filter((d) => !dietTypes.includes(d));
  const moreAllergies = allergies.filter((a) => !allergens.includes(a));
  const moreAvoid = saved.avoid_ingredients.filter((i) => !avoid.includes(i));
  const moreTraces = !avoidTraces && tracesOf([saved]).length > 0;
  const add = () => {
    moreDiets.forEach((d) => toggleDietType(d));
    moreAllergies.forEach((a) => toggleAllergen(a));
    if (moreTraces) setAvoidTraces(true);
    // Stops at the field's own limit, as typing does: the server would cut
    // the rest without a word, while here the button stays on.
    setAvoidIngredients([...avoid, ...moreAvoid].slice(0, FIELD_LIMITS.avoidIngredients).join(", "));
  };
  return (
    <div role="note">
      <p className={newForm.unused}>{t("form.savedUnused")}</p>
      {/* aria-disabled, not disabled: it keeps the focus (as in Stepper). */}
      <button
        type="button"
        className={newForm.link}
        aria-disabled={moreDiets.length + moreAllergies.length + moreAvoid.length === 0 && !moreTraces}
        onClick={add}
      >
        {t("form.savedAdd")}
      </button>
    </div>
  );
}

/** Diets and allergies for this run: what is chosen, and Edit opening the
 *  chips. The chips stay mounted while closed, so nothing chosen is lost. The
 *  screening disclaimer and the sulphite caveat never hide behind Edit: the
 *  choice may come from an earlier visit, and Generate is right below. */
export function DietChoice({ dietTypes, allergens, onToggleDiet, onToggleAllergen, traces, onTraces, unused }: {
  dietTypes: DietType[];
  allergens: Allergen[];
  onToggleDiet: (diet: DietType) => void;
  onToggleAllergen: (allergen: Allergen) => void;
  /** Even traces of the allergens matter. */
  traces: boolean;
  onTraces: (next: boolean) => void;
  /** useEaterChoice's unusedProfile. */
  unused?: DietaryProfile | null;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const chosen = [
    ...dietTypes.map((d) => t(`diet.${d}` as const)),
    ...allergens.map((a) => t(`allergen.${a}` as const)),
    ...(traces && allergens.length > 0 ? [t("diet.tracesToo")] : []),
  ];
  return (
    <div className={newForm.block}>
      <div className={newForm.rowLabel}>
        <span className={newForm.summary}>
          <span>{t("form.dietTitle")}</span>
          {/* One line while the chips are open, so a tap that lengthens it
              moves no chip under the finger. The chips show the rest. */}
          <span className={open ? `${newForm.note} ${newForm.oneLine}` : newForm.note}>
            {chosen.length > 0 ? chosen.join(", ") : t("form.dietNone")}
          </span>
        </span>
        {/* Open, the sulphites chip carries this hint itself. */}
        {!open && allergens.includes("sulphites") && (
          <InfoHint label={t("diet.sulphiteHintLabel")} text={t("diet.sulphiteHintText")} />
        )}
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
      {unused && <UnusedProfile saved={unused} />}
      <div id={panelId} hidden={!open}>
        <DietarySelector
          dietTypes={dietTypes}
          allergens={allergens}
          onToggleDiet={onToggleDiet}
          onToggleAllergen={onToggleAllergen}
          traces={traces}
          onTraces={onTraces}
          disclaimer={false}
        />
      </div>
      {/* Transparency, never a guarantee (docs/dietary-reference.md Part 4). */}
      <p className={newForm.note}>{t("diet.screeningDisclaimer")}</p>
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
