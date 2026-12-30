import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { useUpdateUserProfile } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { openSettings } from "../navigation/view";
import type { QuickMeals, Tastes, UserProfile } from "../types";
import { weekdayLabels } from "../utils/planDates";
import {
  MAX_TASTES, NO_TASTES, QUESTIONS_VERSION, QUICK_MEALS, USUAL_QUICK, addTastes, answered, questionsFor, type TasteField,
} from "../utils/tastes";
import { Chip } from "./DietarySelector";
import newForm from "./NewForm.module.css";
import ui from "../theme/ui.module.css";
import styles from "./Tastes.module.css";

/** One of the four lists: examples to tap, the person's own below them. */
export function TastePicker({
  field,
  value,
  onChange,
  label,
}: {
  field: TasteField;
  value: string[];
  onChange: (next: string[]) => void;
  label: string;
}) {
  const { t } = useI18n();
  const id = useId();
  const [own, setOwn] = useState("");
  const examples = t(`tastes.${field}.examples`).split(", ");
  const full = value.length >= MAX_TASTES;
  const add = () => {
    if (full) return; // what was typed stays: the note says why
    onChange(addTastes(value, own));
    setOwn("");
  };
  return (
    <div role="group" aria-label={label} className={styles.picker}>
      <div className={ui.chips}>
        {[...examples, ...value.filter((v) => !examples.includes(v))].map((food) => {
          const selected = value.includes(food);
          return (
            <Chip
              key={food}
              label={food}
              selected={selected}
              disabled={full && !selected}
              onClick={() => onChange(selected ? value.filter((v) => v !== food) : [...value, food])}
            />
          );
        })}
      </div>
      <label htmlFor={id} className={newForm.label}>
        {t("tastes.own")}
      </label>
      <div className={styles.own}>
        <input
          id={id}
          name="own"
          type="text"
          maxLength={50}
          autoComplete="off"
          className={newForm.field}
          value={own}
          onChange={(e) => setOwn(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className={ui.secondary} onClick={add} disabled={full || own.trim() === ""}>
          {t("tastes.add")}
        </button>
      </div>
      {/* Always there, so it shifts nothing when it fills. */}
      <p aria-live="polite" className={`${newForm.note} ${newForm.limit}`}>
        {full ? t("tastes.full", { max: String(MAX_TASTES) }) : ""}
      </p>
    </div>
  );
}

/** The days on which a meal should be quick (owner's request, 30 Dec 2026): a
 *  porridge on a working day, pancakes when there is time for them. */
export function QuickPicker({ value, onChange }: { value: QuickMeals; onChange: (next: QuickMeals) => void }) {
  const { t, locale } = useI18n();
  const short = weekdayLabels(locale, "short", 1);
  return (
    <div className={styles.picker}>
      {QUICK_MEALS.map((meal) => (
        <div key={meal} role="group" aria-label={t(`tastes.quick.${meal}`)}>
          <p className={newForm.label}>{t(`tastes.quick.${meal}`)}</p>
          <div className={styles.week}>
            {weekdayLabels(locale, "long", 1).map((name, i) => {
              const on = value[meal].includes(i + 1);
              return (
                <button
                  key={name}
                  type="button"
                  aria-label={name}
                  aria-pressed={on}
                  className={`${ui.toggle} ${styles.day}`}
                  onClick={() => onChange({
                    ...value,
                    [meal]: on ? value[meal].filter((day) => day !== i + 1) : [...value[meal], i + 1].sort(),
                  })}
                >
                  {short[i]}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Five short questions about what the person likes to eat, or those of them
 * they have not had yet (owner's requests, 28 and 29 Dec 2026): on the first
 * run before Welcome's three ways in, and in NewQuestions. None has to be
 * answered. Saved once, at the end or when the rest is skipped.
 */
export function TasteQuestions({
  profile,
  late,
  onDone,
}: {
  profile: Pick<UserProfile, "questions_seen" | "tastes">;
  /** In a dialog, to somebody who signed up before there were any: says why
   *  now, and has a cross. `skip` is for the dialog's own ways out. */
  late?: { skip: RefObject<HTMLButtonElement | null> };
  onDone: () => void;
}) {
  const { t } = useI18n();
  const save = useUpdateUserProfile();
  // As they were at the start: the profile read again must not change them
  // under the hands.
  const [fields] = useState(() => questionsFor(profile));
  const [tastes, setTastes] = useState<Tastes>(profile.tastes ?? NO_TASTES);
  const [step, setStep] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const inDialog = late !== undefined;
  // The next question replaces this one: a screen reader starts at its title.
  useEffect(() => {
    if (moved.current) title.current?.focus();
    // A dialog takes the focus at once. Nobody pressed a key for it, so no ring
    // around a title (browsers that do not know the option draw one).
    else if (inDialog) title.current?.focus({ focusVisible: false } as FocusOptions);
    moved.current = true;
  }, [step, inDialog]);

  const field = fields[step];
  const last = step === fields.length - 1;

  const finish = (answers: Tastes) => {
    const seen = { questions_seen: QUESTIONS_VERSION };
    if (fields.some((f) => answered(answers, f))) return save.mutate({ tastes: answers, ...seen }, { onSuccess: onDone });
    // Nothing to lose: a failed save only means they are asked once more.
    save.mutate(seen);
    onDone();
  };
  const next = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Typed but not added counts too: people type and go on. The days we suggest
    // count once they go on with them, and not when they skip the question.
    const typed = new FormData(e.currentTarget).get("own");
    const answers = field === "quick"
      ? { ...tastes, quick: tastes.quick ?? USUAL_QUICK }
      : { ...tastes, [field]: addTastes(tastes[field], typeof typed === "string" ? typed : "") };
    setTastes(answers);
    if (last) finish(answers);
    else setStep(step + 1);
  };

  return (
    <form onSubmit={next} className={styles.questions}>
      <div>
        <div className={styles.top}>
          {fields.length > 1 && (
            <p className={ui.eyebrow}>{t("tastes.step", { n: String(step + 1), total: String(fields.length) })}</p>
          )}
          {late && (
            <button
              type="button"
              className={styles.close}
              aria-label={t("tastes.close")}
              onClick={() => finish(tastes)}
              disabled={save.isPending}
            >
              ×
            </button>
          )}
        </div>
        <h2 ref={title} tabIndex={-1} className={styles.title}>
          {t(`tastes.${field}.title`)}
        </h2>
        {late && step === 0 && <p className={newForm.note}>{t("tastes.newLead")}</p>}
        <p className={newForm.note}>
          {t(field === "likes" ? "tastes.dietsElsewhere" : field === "quick" ? "tastes.quick.lead" : "tastes.lead")}
        </p>
      </div>
      {field === "quick" ? (
        <QuickPicker value={tastes.quick ?? USUAL_QUICK} onChange={(quick) => setTastes({ ...tastes, quick })} />
      ) : (
        <TastePicker
          key={field}
          field={field}
          value={tastes[field]}
          onChange={(value) => setTastes({ ...tastes, [field]: value })}
          label={t(`tastes.${field}.title`)}
        />
      )}
      {save.isError && (
        <p role="alert" className={styles.error}>
          {t("tastes.failed")}
        </p>
      )}
      <div className={styles.buttons}>
        <button type="submit" className={ui.primary} disabled={save.isPending}>
          {t(last ? "tastes.done" : "tastes.next")}
        </button>
        {step > 0 && (
          <button type="button" className={ui.secondary} onClick={() => setStep(step - 1)} disabled={save.isPending}>
            {t("tastes.back")}
          </button>
        )}
        <button
          ref={late?.skip}
          type="button"
          className={newForm.link}
          onClick={() => finish(tastes)}
          disabled={save.isPending}
        >
          {t("tastes.skip")}
        </button>
      </div>
    </form>
  );
}

/** Beside a form's one-off wishes: where the lasting ones are. */
export function TastesLink() {
  const { t } = useI18n();
  return (
    <button type="button" className={`${newForm.link} ${styles.toPreferences}`} onClick={() => openSettings("preferences")}>
      {t("tastes.link")}
    </button>
  );
}
