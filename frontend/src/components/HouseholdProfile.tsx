import { useEffect, useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { ALLERGENS, DIET_TYPES, type Allergen, type DietType } from "../constants/dietary";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import {
  useDeleteDietaryProfile,
  useDietaryProfile,
  useSaveDietaryProfile,
} from "../hooks/useServerState";
import { useSaveTracker } from "../hooks/useSaveTracker";
import { useI18n } from "../i18n";
import { formatDate } from "../i18n/localeFormat";
import type { DietaryProfile } from "../types";
import { DietarySelector } from "./DietarySelector";
import { HealthConsentCheckbox } from "./HealthConsentCheckbox";
import { InfoHint } from "./InfoHint";
import { IngredientChipInput } from "./IngredientChipInput";
import ui from "../theme/ui.module.css";
import styles from "./Settings.module.css";

interface Draft {
  dietTypes: DietType[];
  allergens: Allergen[];
  avoid: string[];
}

/** The saved profile as the editor shows it. A value a later release dropped
 *  from the lists is left out, so saving drops it too. */
function fromProfile(profile: DietaryProfile | null | undefined): Draft {
  return {
    dietTypes: (profile?.diet_types ?? []).filter((d): d is DietType =>
      (DIET_TYPES as readonly string[]).includes(d),
    ),
    allergens: (profile?.allergens ?? []).filter((a): a is Allergen =>
      (ALLERGENS as readonly string[]).includes(a),
    ),
    avoid: profile?.avoid_ingredients ?? [],
  };
}

const toggle = <T,>(list: T[], value: T): T[] =>
  list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

const carriesHealthData = (draft: Draft) =>
  draft.dietTypes.length > 0 || draft.allergens.length > 0 || draft.avoid.length > 0;

/**
 * A person's own saved diets, allergies and ingredients to avoid, which every
 * plan for a shared household is cooked with (docs/household-design.md,
 * "Diets, allergies and consent"). Shown inside the Household section, so only
 * while households are on.
 *
 * Each change saves at once (one PUT at a time, the mutation's scope), except
 * one that carries health data before the user has consented (GDPR Art. 9):
 * that one stays here, unsent, beside the consent box, and is sent the moment
 * consent is on record. Until a change, the editor shows the server's copy,
 * and once its saves are answered it shows that copy again, unless a change
 * made meanwhile is still waiting for consent.
 */
export function HouseholdProfile() {
  const { userId, healthConsent } = useAuth();
  const { t, locale } = useI18n();
  const { data: profile, isError } = useDietaryProfile(userId);
  const save = useSaveDietaryProfile();
  const remove = useDeleteDietaryProfile();
  const { saving, track } = useSaveTracker();
  // The user's own lists, while their save runs or while they wait for consent.
  const [draft, setDraft] = useState<Draft | null>(null);
  // The lists the last save sent, which the editor shows until it is answered.
  const sent = useRef<Draft | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shown = draft ?? fromProfile(profile);
  // Waiting for consent: health data that may not be sent yet, whether or not
  // an earlier change is still being saved.
  const held = draft !== null && carriesHealthData(draft) && !healthConsent;
  const copy = { rateLimited: t("household.rateLimited"), fallback: t("household.profileFailed") };

  const persist = (next: Draft) => {
    sent.current = next;
    setError(null);
    setSaved(false);
    track(
      save.mutateAsync({
        body: { diet_types: next.dietTypes, allergens: next.allergens, avoid_ingredients: next.avoid },
        copy,
      }),
      (failure) => {
        // The server's copy again (the lists just saved, or what a failure
        // left), unless the lists changed after this save left: that change
        // waits for consent, and is the user's to keep or cancel.
        setDraft((current) => (current === next ? null : current));
        if (failure) {
          const err = failure.error;
          setError(err instanceof Error ? err.message : t("household.profileFailed"));
        } else setSaved(true);
      },
    );
  };

  const edit = (next: Draft) => {
    setDraft(next);
    setSaved(false);
    if (carriesHealthData(next) && !healthConsent) return;
    persist(next);
  };

  // Consent given (here, or in the diet consent section, which stays mounted
  // beside this one) over a held change: it is what the change waited for. It
  // goes once no save is out, so consent given during one sends it when that
  // one is answered. A draft still there with no save out was never sent (an
  // answer clears the draft it sent). Sending it is this effect's job, and the
  // save's status comes with it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    if (healthConsent && draft !== null && !saving) persist(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only consent arriving or a save ending sends it
  }, [healthConsent, saving]);

  const handleRemove = async () => {
    setError(null);
    try {
      await remove.mutateAsync(copy);
      setDraft(null);
      setConfirmingRemove(false);
      setSaved(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("household.profileFailed"));
    }
  };

  return (
    <div className={styles.stack}>
      <div className={styles.inline}>
        <h3 className={ui.eyebrow}>{t("household.profileTitle")}</h3>
        <InfoHint label={t("household.profileHintLabel")} text={t("household.profileHint")} />
      </div>
      {isError && (
        <p role="alert" className={styles.error}>
          {t("household.profileLoadFailed")}
        </p>
      )}
      <DietarySelector
        dietTypes={shown.dietTypes}
        allergens={shown.allergens}
        onToggleDiet={(d) => edit({ ...shown, dietTypes: toggle(shown.dietTypes, d) })}
        onToggleAllergen={(a) => edit({ ...shown, allergens: toggle(shown.allergens, a) })}
      />
      <label htmlFor="household-profile-avoid" className={styles.strong}>
        {t("cookNow.avoid")}
      </label>
      <IngredientChipInput
        id="household-profile-avoid"
        values={shown.avoid}
        onChange={(avoid) => edit({ ...shown, avoid })}
        suggestions={[]}
        placeholder={t("cookNow.avoidPlaceholder")}
        maxItems={FIELD_LIMITS.avoidIngredients}
      />
      <HealthConsentCheckbox active={held} id="health-consent-profile" />
      {/* Dropping a change that waits for consent puts back what is saved, or
          what the save still out is sending. */}
      {held && (
        <div>
          <button
            type="button"
            onClick={() => setDraft(saving ? sent.current : null)}
            className={ui.secondary}
          >
            {t("household.cancel")}
          </button>
        </div>
      )}
      {/* Reserved line, so a status appearing never moves the buttons below. */}
      <p aria-live="polite" className={`${styles.note} ${styles.status}`}>
        {saving
          ? t("household.profileSaving")
          : saved && !held
            ? t("household.profileSaved")
            : profile?.updated_at
              ? t("household.profileSavedOn", { date: formatDate(profile.updated_at, locale) })
              : ""}
      </p>
      {profile?.updated_at &&
        (!confirmingRemove ? (
          <div>
            <button type="button" onClick={() => setConfirmingRemove(true)} className={ui.danger}>
              {t("household.profileRemove")}
            </button>
          </div>
        ) : (
          <div className={styles.stack}>
            <p>{t("household.profileRemoveConfirm")}</p>
            <div className={styles.inline}>
              <button
                type="button"
                onClick={() => void handleRemove()}
                disabled={remove.isPending}
                className={ui.danger}
              >
                {remove.isPending ? t("household.profileRemoving") : t("household.profileRemoveButton")}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingRemove(false)}
                disabled={remove.isPending}
                className={ui.secondary}
              >
                {t("household.cancel")}
              </button>
            </div>
          </div>
        ))}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
