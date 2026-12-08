import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import {
  useAnswerRestock,
  useFridge,
  useUpdateUserProfile,
  useUserProfile,
  type ShelfData,
} from "../hooks/useServerState";
import { PreferencesForm } from "./PreferencesForm";
import { useI18n, type TranslationKey } from "../i18n";
import { preferencesFromProfile } from "../utils/preferences";
import type { PreferencesFormValues } from "./PreferencesForm";
import type { RestockStatus, StockItem } from "../types";
import { useIsMobile } from "../hooks/useIsMobile";
import { DialogError } from "./DialogError";
import { lockPageScroll } from "../utils/pageScrollLock";
import ui from "../theme/ui.module.css";
import styles from "./OnboardingModal.module.css";

/**
 * First-run setup: the preferences, then, for an empty fridge, an offer to
 * stock it (docs/restock-design.md, "First run"). The offer only opens
 * MainLayout's RestockDialog through `onStartRestock`. The dialog must not
 * render in here: this modal unmounts on any profile re-read once the PATCH
 * has landed (a 403 triggers one), and that would drop paid scans.
 */
export function OnboardingModal({ onStartRestock }: { onStartRestock: () => void }) {
  const { userId, setOnboardingCompleted, emailVerified } = useAuth();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  // The form is seeded from the saved profile (see preferencesFromProfile for
  // why defaults are wrong here) and waits for it: PreferencesForm reads
  // initialValues once, on mount, so a form painted with defaults while the
  // profile loads would keep them after it arrives.
  const { data: profile, isError, refetch } = useUserProfile(userId);
  // Observed here, so the PATCH's ['fridge'] invalidation refetches it, and
  // mutateAsync waits for that, even before Fridge has mounted its own.
  useFridge(userId);
  const mutation = useUpdateUserProfile();
  // The KEY, not the sentence: an error already translated cannot follow a
  // later language switch. See AuthBar for the same shape.
  const [saveError, setSaveError] = useState<TranslationKey | null>(null);
  const [step, setStep] = useState<"prefs" | "stock">("prefs");
  const titleId = useId();
  const textId = useId();
  const pointerId = useId();
  const answerRestock = useAnswerRestock();
  const isMobile = useIsMobile();

  // First run has no way out but its own buttons, and nothing behind it may
  // be reached meanwhile: everything else on <body> goes inert (no Tab, no
  // click, no screen reader), the browser's own focus trap, and the page
  // under the scrim stops scrolling. That is why the dialog is drawn on
  // <body>: the app beside it is then a sibling it can mark. A layout effect,
  // so closing lifts it before the next dialog's autoFocus (RestockDialog,
  // opened by Scan in the same commit) runs; a passive cleanup would come
  // after, and focus into an inert subtree goes nowhere.
  // A message already up stays live: the email-confirmation toast can be on
  // <body> before this opens (the link tapped signed out, then a sign-in), and
  // an inert one keeps its place over the scrim with an x that does nothing.
  // ponytail: marks what is on <body> when it opens; a portal opened later
  // stays live. Only live regions can open then (that toast, a FloatingAlert
  // from a save already in flight), and those should stay live anyway.
  const backdrop = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = backdrop.current;
    const others = Array.from(document.body.children).filter(
      (el) => el !== host && !el.hasAttribute("inert") && !el.matches('[role="status"], [role="alert"]'),
    );
    for (const el of others) el.setAttribute("inert", "");
    const release = lockPageScroll();
    return () => {
      for (const el of others) el.removeAttribute("inert");
      release();
    };
  }, []);

  // The stock step IS the restock question, asked at first run: any of its
  // buttons answers it, so RestockPrompt does not ask "Start fresh?" right
  // after (an admin's onboarding reset over a stale, empty fridge would).
  // The cache is seeded first: the prompt's query starts the moment
  // onboarding completes, and must not show it while the answer is in flight.
  const finishStock = (start: boolean) => {
    if (userId !== null) {
      queryClient.setQueryData<RestockStatus>(["restock", userId], { due: false, days_since_write: null });
    }
    answerRestock.mutate();
    setOnboardingCompleted(true);
    if (start) onStartRestock();
  };

  const handleSubmit = async (values: PreferencesFormValues) => {
    setSaveError(null);
    try {
      await mutation.mutateAsync({
        country: values.country || null,
        language: values.language,
        variability: values.variability,
        measurement_system: values.measurement_system,
        include_spices: values.include_spices,
        show_pieces: values.show_pieces,
        show_nutrition: values.show_nutrition,
        track_snacks: values.track_snacks,
        need_to_use_enabled: values.need_to_use_enabled,
        waste_tracking_enabled: values.waste_tracking_enabled,
        default_day_layout: values.default_day_layout,
        onboarding_completed: true,
      });
    } catch {
      setSaveError("settings.saveFailed");
      return;
    }
    // Read from the cache, not this render: the PATCH just refetched the
    // fridge. Only a list that loaded with its token (RestockDialog reads it at
    // mount) and holds nothing gets the offer. A full fridge (an admin reset, a
    // new member of a shared household) or one that failed to load closes the
    // modal as before.
    const fridge = queryClient.getQueryState<ShelfData<StockItem>>(["fridge", userId]);
    if (fridge?.status === "success" && fridge.data?.token != null && fridge.data.items.length === 0) {
      // The server flag is already true: write the session hint now, as
      // setOnboardingCompleted would, so a reload or a second tab (the
      // confirmation email) skips the preferences form instead of showing it
      // until the profile loads. The local flag stays false: this step shows.
      window.localStorage.setItem("mealbot_onboarding", "true");
      setStep("stock");
    } else {
      setOnboardingCompleted(true);
    }
  };

  return createPortal(
    // The scrim stays inline until step 12 gives it a token. On a phone the
    // backdrop is the whole screen (100dvh, as ModalShell: vh is taller than
    // the screen while the toolbar shows) and the panel fills it. No Escape,
    // no click outside: first run has no way out but its own buttons.
    <div
      ref={backdrop}
      style={{
        position: "fixed",
        ...(isMobile ? { top: 0, left: 0, right: 0, height: "100dvh" } : { inset: 0 }),
        backgroundColor: "rgba(0, 0, 0, 0.6)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
        padding: isMobile ? 0 : "1rem",
        boxSizing: "border-box",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        // The stock step moves focus to its button, so the question (and for an
        // unconfirmed email, the pointer) must be the dialog's description.
        aria-describedby={step === "stock" && !emailVerified ? `${textId} ${pointerId}` : textId}
        className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}
      >
        {step === "stock" ? (
          // Every button finishes onboarding: the server flag is already true,
          // so a reload skips this screen anyway.
          <>
            <h2 id={titleId} className={ui.dialogTitle}>{t("onboarding.stockTitle")}</h2>
            <p id={textId} className={styles.text}>
              {t("onboarding.stockText")}
            </p>
            {emailVerified ? (
              // The way on last, as in every dialog; autoFocus still lands on it.
              <div className={ui.dialogActions}>
                <button type="button" onClick={() => finishStock(false)} className={ui.secondary}>
                  {t("onboarding.stockLater")}
                </button>
                <button
                  type="button"
                  autoFocus
                  onClick={() => finishStock(true)}
                  className={ui.primary}
                >
                  {t("onboarding.stockScan")}
                </button>
              </div>
            ) : (
              // Every scan returns 403 until the email is confirmed.
              <>
                <p id={pointerId} className={styles.pointer}>{t("onboarding.stockVerifyFirst")}</p>
                <div className={ui.dialogActions}>
                  <button type="button" autoFocus onClick={() => finishStock(false)} className={ui.primary}>
                    {t("onboarding.stockOk")}
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <h2 id={titleId} className={ui.dialogTitle}>{t("onboarding.title")}</h2>
            <p id={textId} className={styles.text}>
              {t("onboarding.subtitle")}
            </p>
            <div className={styles.body}>
              {profile ? (
                <PreferencesForm
                  initialValues={preferencesFromProfile(profile)}
                  onSubmit={handleSubmit}
                  submitLabel={t("onboarding.submit")}
                  loading={mutation.isPending}
                />
              ) : isError ? (
                // No defaults form as a fallback: for a returning user that is the
                // overwrite this component exists to prevent. The modal has no close,
                // so a retry is the only way on.
                <>
                  <p role="alert" className={ui.alert}>
                    {t("onboarding.loadFailed")}
                  </p>
                  <button
                    type="button"
                    onClick={() => void refetch()}
                    className={ui.secondary}
                  >
                    {t("onboarding.retry")}
                  </button>
                </>
              ) : (
                <p className={styles.text}>{t("settings.loading")}</p>
              )}
              {/* Under the form's button that sent it; scrolls itself into
                  view, since the form is taller than a phone screen. */}
              <DialogError message={saveError && t(saveError)} />
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
