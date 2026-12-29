import { useId, useRef, useState, type FormEvent } from "react";
import { addPerson, changePerson, deletePerson, deletePersonDiet, savePersonDiet } from "../api";
import { DIET_TYPES } from "../constants/dietary";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import { useAuth } from "../contexts/AuthContext";
import { FEEDBACK_PRIVATE } from "../feedback/context";
import { usePeopleWrite } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { localeTags } from "../i18n/localeFormat";
import type { Household, HouseholdPerson } from "../types";
import { carriesHealthData, dietBody, dietDraft, toggled } from "../utils/dietDraft";
import { monthsOld } from "../utils/personAge";
import { DietarySelector } from "./DietarySelector";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { InfoHint } from "./InfoHint";
import { IngredientChipInput } from "./IngredientChipInput";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";

/** Baby food follows from the age here, it is not chosen. */
const DIETS = DIET_TYPES.filter((d) => d !== "baby_food");
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/**
 * The people a household cooks for who have no account: children, grandparents,
 * guests (docs/who-we-cook-for.md, slice 1). Inside the Household section of
 * Settings.
 *
 * Somebody nobody has filled in is not somebody with nothing to avoid, and the
 * list says which it is. What another member saved is seen while their consent
 * is current; after that it can only be deleted and filled in again.
 *
 * FEEDBACK_PRIVATE keeps the names and what they avoid out of a feedback
 * report's picture and pointing.
 */
export function HouseholdPeople({ household }: { household: Household }) {
  const { peopleEnabled } = useAuth();
  const { t } = useI18n();
  const people = household.people ?? [];
  // Whose form is open: a person's id, or "new".
  const [open, setOpen] = useState<number | "new" | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // The button that opened the form is gone while it is open, and the form
  // afterwards: the keyboard goes on from the heading.
  const close = () => {
    setOpen(null);
    title.current?.focus();
  };

  // Turned off again, whoever is saved can still be seen and deleted.
  if (!peopleEnabled && people.length === 0) return null;

  const full = people.length >= (household.max_people ?? 0);
  return (
    <div className={styles.stack}>
      <div className={styles.inline}>
        <h3 ref={title} tabIndex={-1} className={ui.eyebrow}>
          {t("people.title")}
        </h3>
        <InfoHint label={t("people.hintLabel")} text={t("people.hint")} />
      </div>
      {people.length > 0 && (
        <ul aria-label={t("people.title")} {...FEEDBACK_PRIVATE} className={styles.list}>
          {people.map((person) => (
            <li key={person.id} className={styles.stack}>
              {open === person.id ? (
                <PersonForm person={person} onClose={close} />
              ) : (
                <PersonRow
                  person={person}
                  onEdit={peopleEnabled && open === null ? () => setOpen(person.id) : undefined}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {open === "new" ? (
        <PersonForm onClose={close} />
      ) : (
        peopleEnabled &&
        (full ? (
          <p className={styles.note}>{t("people.full", { maximum: household.max_people ?? 0 })}</p>
        ) : (
          <div>
            <button
              type="button"
              onClick={() => setOpen("new")}
              disabled={open !== null}
              className={ui.secondary}
            >
              {t("people.add")}
            </button>
          </div>
        ))
      )}
    </div>
  );
}

function PersonRow({ person, onEdit }: { person: HouseholdPerson; onEdit?: () => void }) {
  const { t, tn } = useI18n();
  const write = usePeopleWrite();
  // What waits for a yes: the person, or only what somebody else said they avoid.
  const [confirming, setConfirming] = useState<"person" | "diet" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copy = { rateLimited: t("household.rateLimited"), fallback: t("household.failed") };

  const months = person.born === null ? null : monthsOld(person.born, new Date());
  const age =
    months === null
      ? t("people.adult")
      : months === 0
        ? t("people.newborn")
        : months < 24
          ? tn("people.months", months)
          : tn("people.years", Math.floor(months / 12));

  const { dietTypes, allergens, avoid } = dietDraft(person.diet);
  const lines = person.diet_hidden
    ? [t("people.hidden")]
    : person.diet === null
      ? [t("people.unknown")]
      : [
          dietTypes.length > 0 &&
            t("eaters.summaryDiets", { list: dietTypes.map((d) => t(`diet.${d}` as const)).join(", ") }),
          allergens.length > 0 &&
            t("eaters.summaryAllergies", {
              list: allergens.map((a) => t(`allergen.${a}` as const)).join(", "),
            }),
          avoid.length > 0 && t("eaters.summaryAvoid", { list: avoid.join(", ") }),
        ].filter((line) => line !== false);
  if (lines.length === 0) lines.push(t("people.nothing"));

  const run = async (send: () => Promise<unknown>) => {
    setError(null);
    try {
      await write.mutateAsync(send);
      setConfirming(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.fallback);
    }
  };

  return (
    <div className={styles.box}>
      <div>
        <span className={`${styles.strong} ${styles.wrap}`}>{person.name}</span>
        <span className={styles.note}> {age}</span>
      </div>
      {lines.map((line) => (
        <p key={line} className={person.diet === null ? styles.error : `${styles.note} ${styles.wrap}`}>
          {line}
        </p>
      ))}
      {confirming ? (
        <>
          <p className={styles.note}>
            {t(confirming === "person" ? "people.removeConfirm" : "people.startAgainConfirm")}
          </p>
          <div className={styles.inline}>
            <button
              type="button"
              onClick={() =>
                void run(() => (confirming === "person" ? deletePerson : deletePersonDiet)(person.id, copy))
              }
              disabled={write.isPending}
              className={ui.danger}
            >
              {write.isPending ? t("household.profileRemoving") : t("household.profileRemoveButton")}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(null)}
              disabled={write.isPending}
              className={ui.secondary}
            >
              {t("household.cancel")}
            </button>
          </div>
        </>
      ) : (
        <div className={styles.inline}>
          {person.diet_hidden && (
            <button
              type="button"
              onClick={() => setConfirming("diet")}
              className={ui.secondary}
            >
              {t("people.startAgain")}
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              aria-label={t("people.editNamed", { name: person.name })}
              className={ui.secondary}
            >
              {t("people.edit")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirming("person")}
            aria-label={t("people.removeNamed", { name: person.name })}
            className={ui.secondary}
          >
            {t("people.remove")}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}

/** Adding somebody, or changing them. The name and the age save on their own,
 *  so whoever only corrects a name does not vouch for a diet they never read. */
function PersonForm({ person, onClose }: { person?: HouseholdPerson; onClose: () => void }) {
  const { healthConsent } = useAuth();
  const { t, locale } = useI18n();
  const write = usePeopleWrite();
  const id = useId();
  // Set once the person exists: a second try after a refused diet must not add
  // them twice.
  const [added, setAdded] = useState<HouseholdPerson | null>(null);
  const saved = added ?? person;
  const [name, setName] = useState(person?.name ?? "");
  const [child, setChild] = useState<boolean | null>(person ? person.born !== null : null);
  const [year, setYear] = useState(person?.born?.slice(0, 4) ?? "");
  const [month, setMonth] = useState(person?.born ? String(Number(person.born.slice(5, 7))) : "");
  const [diet, setDiet] = useState(() => dietDraft(person?.diet));
  const [dietChanged, setDietChanged] = useState(false);
  const [vouched, setVouched] = useState(false);
  // The version this form was opened with. The list behind it refreshes, and
  // what a partner has saved since must not be written over unread.
  const [openedWith] = useState(person?.diet?.updated_at ?? null);
  const [error, setError] = useState<string | null>(null);

  // For somebody new the question must be answered, also with "nothing".
  const mustVouch = !person || dietChanged;
  const held = dietChanged && carriesHealthData(diet) && !healthConsent;
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 19 }, (_, i) => String(thisYear - i));
  if (year && !years.includes(year)) years.push(year);
  const monthName = new Intl.DateTimeFormat(localeTags(locale), { month: "long", timeZone: "UTC" });

  const edit = (next: typeof diet) => {
    setDiet(next);
    setDietChanged(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (held || child === null) return;
    setError(null);
    const copy = { rateLimited: t("household.rateLimited"), fallback: t("household.failed") };
    const body = { name: name.trim(), born: child ? `${year}-${month.padStart(2, "0")}-01` : null };
    try {
      await write.mutateAsync(async () => {
        const kept = saved ? await changePerson(saved.id, body, copy) : await addPerson(body, copy);
        if (!person) setAdded(kept);
        if (!vouched) return;
        await savePersonDiet(
          kept.id,
          { ...dietBody(diet), vouched: true, updated_at: openedWith },
          copy,
        );
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.fallback);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      // Your own diets, with the same chips, stand above on the same screen.
      aria-label={person ? t("people.editNamed", { name: person.name }) : t("people.add")}
      {...FEEDBACK_PRIVATE}
      className={styles.box}
    >
      <label htmlFor={`${id}-name`} className={styles.strong}>
        {t("people.name")}
      </label>
      <input
        id={`${id}-name`}
        required
        autoFocus
        maxLength={FIELD_LIMITS.personName}
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoComplete="off"
        className={ui.field}
      />
      <p className={styles.note}>{t("people.nameNote")}</p>

      <div role="radiogroup" aria-label={t("people.kind")} className={styles.choices}>
        {([false, true] as const).map((value) => (
          <label key={String(value)} className={styles.choice}>
            <input
              type="radio"
              name={`${id}-kind`}
              required
              checked={child === value}
              onChange={() => setChild(value)}
              className={ui.srOnly}
            />
            <span className={styles.choiceTitle}>{t(value ? "people.child" : "people.adultChoice")}</span>
            <span className={styles.choiceHint}>
              {t(value ? "people.childHint" : "people.adultHint")}
            </span>
          </label>
        ))}
      </div>
      {child && (
        <div className={styles.inline}>
          <select
            required
            aria-label={t("people.month")}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className={ui.field}
          >
            <option value="">{t("people.month")}</option>
            {MONTHS.map((m) => (
              <option key={m} value={m}>
                {monthName.format(Date.UTC(2000, m - 1, 1))}
              </option>
            ))}
          </select>
          <select
            required
            aria-label={t("people.year")}
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className={ui.field}
          >
            <option value="">{t("people.year")}</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
      )}

      {person?.diet_hidden ? (
        <p className={styles.note}>{t("people.hidden")}</p>
      ) : (
        <>
          <h4 className={styles.strong}>{t("people.mustAvoid")}</h4>
          <DietarySelector
            diets={DIETS}
            dietTypes={diet.dietTypes}
            allergens={diet.allergens}
            onToggleDiet={(d) => edit({ ...diet, dietTypes: toggled(diet.dietTypes, d) })}
            onToggleAllergen={(a) => edit({ ...diet, allergens: toggled(diet.allergens, a) })}
          />
          <label htmlFor={`${id}-avoid`} className={styles.strong}>
            {t("cookNow.avoid")}
          </label>
          <IngredientChipInput
            id={`${id}-avoid`}
            values={diet.avoid}
            onChange={(avoid) => edit({ ...diet, avoid })}
            suggestions={[]}
            placeholder={t("cookNow.avoidPlaceholder")}
            maxItems={FIELD_LIMITS.avoidIngredients}
          />
          {!carriesHealthData(diet) && <p className={styles.note}>{t("people.nothingNote")}</p>}
          <HealthConsentCheckbox active={held} id={`${id}-consent`} />
          <label className={styles.check}>
            <input
              type="checkbox"
              required={mustVouch}
              checked={vouched}
              onChange={(e) => setVouched(e.target.checked)}
            />
            <span>{t(child ? "people.vouchChild" : "people.vouchAdult")}</span>
          </label>
        </>
      )}

      <div className={styles.inline}>
        <button type="submit" disabled={held || write.isPending} className={ui.primary}>
          {write.isPending ? t("household.profileSaving") : t("people.save")}
        </button>
        <button type="button" onClick={onClose} disabled={write.isPending} className={ui.secondary}>
          {t("household.cancel")}
        </button>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </form>
  );
}
