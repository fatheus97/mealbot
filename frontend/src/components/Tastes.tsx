import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useUpdateUserProfile } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { openSettings } from "../navigation/view";
import type { Tastes } from "../types";
import { MAX_TASTES, NO_TASTES, TASTE_FIELDS, addTastes, type TasteField } from "../utils/tastes";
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

/**
 * First run, before Welcome's three ways in: four short questions about what
 * the person likes to eat (owner's request, 28 Dec 2026). None has to be
 * answered. Saved once, at the end or when the rest is skipped.
 */
export function TasteQuestions({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const save = useUpdateUserProfile();
  const [tastes, setTastes] = useState<Tastes>(NO_TASTES);
  const [step, setStep] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // The next question replaces this one: a screen reader starts at its title.
  useEffect(() => {
    if (moved.current) title.current?.focus();
    moved.current = true;
  }, [step]);

  const field = TASTE_FIELDS[step];
  const last = step === TASTE_FIELDS.length - 1;

  const finish = (answers: Tastes) => {
    if (TASTE_FIELDS.every((f) => answers[f].length === 0)) return onDone();
    save.mutate({ tastes: answers }, { onSuccess: onDone });
  };
  const next = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Typed but not added counts too: people type and go on.
    const typed = new FormData(e.currentTarget).get("own");
    const answers = { ...tastes, [field]: addTastes(tastes[field], typeof typed === "string" ? typed : "") };
    setTastes(answers);
    if (last) finish(answers);
    else setStep(step + 1);
  };

  return (
    <form onSubmit={next} className={styles.questions}>
      <div>
        <p className={ui.eyebrow}>{t("tastes.step", { n: String(step + 1), total: String(TASTE_FIELDS.length) })}</p>
        <h2 ref={title} tabIndex={-1} className={styles.title}>
          {t(`tastes.${field}.title`)}
        </h2>
        <p className={newForm.note}>{t(field === "likes" ? "tastes.dietsElsewhere" : "tastes.lead")}</p>
      </div>
      <TastePicker
        key={field}
        field={field}
        value={tastes[field]}
        onChange={(value) => setTastes({ ...tastes, [field]: value })}
        label={t(`tastes.${field}.title`)}
      />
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
        <button type="button" className={newForm.link} onClick={() => finish(tastes)} disabled={save.isPending}>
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
