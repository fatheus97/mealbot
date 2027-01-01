import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useUserProfile } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { navigate, openSettings } from "../navigation/view";
import { usePreferencesStore } from "../store/usePreferencesStore";
import { EmailVerificationBanner } from "./auth/EmailVerificationBanner";
import { questionsFor } from "../utils/tastes";
import { TasteQuestions } from "./Tastes";
import ui from "../theme/ui.module.css";
import styles from "./Welcome.module.css";

function Glyph({ width, children }: { width: number; children: ReactNode }) {
  return (
    <svg
      width={width}
      height={width}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const chevron = (
  <span className={styles.chevron}>
    <Glyph width={18}>
      <path d="M9.5 6l6 6-6 6" />
    </Glyph>
  </span>
);

/**
 * First run (board P-Welcome, behaviour B4): where Today would say no plan is
 * open, first what the person likes to eat (TasteQuestions, skipped with one
 * tap), then the ways in, the plan for several days first: that is what people
 * come for. The other preferences are one of them, not a step before the app:
 * each has a default the server generates with.
 *
 * First run means the server's `onboarding_completed` is false (a new
 * account, or one an admin sent back); MainLayout decides that. Any choice completes it, so Welcome
 * does not come back. The board draws no dismiss. A plan already open still
 * shows on Today instead (a household's, one made from New first), because
 * this only fills Today's empty slot.
 *
 * `onShown` tells MainLayout to hide its email banner while the card below
 * stands in for it: one resend state on screen, not two.
 */
export function Welcome({ onShown }: { onShown: (shown: boolean) => void }) {
  const { userId, completeOnboarding } = useAuth();
  const { t } = useI18n();
  const setMode = usePreferencesStore((s) => s.setMode);
  const { data: profile, isPending } = useUserProfile(userId);
  // An admin reset sends back somebody who has answered. Without a profile
  // (it failed to load) there is no knowing, so nothing is asked.
  const [asked, setAsked] = useState(false);
  const asking = !asked && profile !== undefined && questionsFor(profile).length > 0;
  const title = useRef<HTMLHeadingElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (wasAsking.current && !asking) title.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  // A layout effect, so the banner and the card never paint together.
  useLayoutEffect(() => {
    onShown(true);
    return () => onShown(false);
  }, [onShown]);

  const choose = (go: () => void) => {
    completeOnboarding();
    go();
  };

  if (isPending || asking)
    return (
      <div className={styles.welcome}>
        <EmailVerificationBanner card />
        {asking && <TasteQuestions profile={profile} onDone={() => setAsked(true)} />}
      </div>
    );

  return (
    <div className={styles.welcome}>
      <EmailVerificationBanner card />
      <div className={styles.head}>
        <p className={ui.eyebrow}>{t("welcome.eyebrow")}</p>
        <h2 ref={title} tabIndex={-1} className={styles.title}>
          {t("welcome.title")}
        </h2>
        <p className={styles.lead}>{t("welcome.lead")}</p>
      </div>

      <button
        type="button"
        className={`${styles.card} ${styles.recommended}`}
        onClick={() =>
          choose(() => {
            setMode("plan_ahead");
            navigate("new");
          })
        }
      >
        <span className={`${styles.icon} ${styles.iconFilled}`}>
          <Glyph width={22}>
            <path d="M4 6h16v14H4zM4 10.5h16M8.5 3.5V8M15.5 3.5V8" />
          </Glyph>
        </span>
        <span className={styles.text}>
          <span className={styles.flag}>{t("welcome.recommended")}</span>{" "}
          <span className={styles.cardTitle}>{t("welcome.planTitle")}</span>{" "}
          <span className={styles.note}>
            {t("welcome.planWhat")} {t("welcome.planNext")}
          </span>
        </span>
        {chevron}
      </button>

      {/* Through the fridge list, so the scan's way back (its Back, or adding
          the items) lands on the list it just filled, not on an empty Today. */}
      <button
        type="button"
        className={styles.card}
        onClick={() =>
          choose(() => {
            navigate("fridge");
            navigate("scan");
          })
        }
      >
        <span className={`${styles.icon} ${styles.iconOutline}`}>
          <Glyph width={22}>
            <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
            <circle cx="12" cy="13" r="3.5" />
          </Glyph>
        </span>
        <span className={styles.text}>
          <span className={styles.cardTitle}>{t("welcome.scanTitle")}</span>{" "}
          <span className={styles.note}>
            {t("welcome.scanPhoto")} {t("welcome.scanReview")}
          </span>
        </span>
        {chevron}
      </button>

      <button
        type="button"
        className={styles.card}
        onClick={() =>
          choose(() => {
            setMode("cook_now");
            navigate("new");
          })
        }
      >
        <span className={`${styles.icon} ${styles.iconOutline}`}>
          <Glyph width={22}>
            <path d="M4 10h16v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3zM2 10h20M9.5 7c0-1.2 1-1.6 1-2.8M13.5 7c0-1.2 1-1.6 1-2.8" />
          </Glyph>
        </span>
        <span className={styles.text}>
          <span className={styles.cardTitle}>{t("welcome.cookTitle")}</span>{" "}
          <span className={styles.note}>
            {t("welcome.cookOne")} {t("welcome.cookLater")}
          </span>
        </span>
        {chevron}
      </button>

      <button type="button" className={styles.prefs} onClick={() => choose(() => openSettings("preferences"))}>
        <span className={styles.prefsWhat}>{t("welcome.prefsWhat")}</span>{" "}
        <span className={styles.prefsAction}>{t("welcome.prefsAction")}</span>
      </button>
    </div>
  );
}
