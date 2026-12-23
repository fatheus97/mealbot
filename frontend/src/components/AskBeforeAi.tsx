import { useEffect, useRef, useState, type ReactNode } from "react";
import { inApp } from "../appstore/mealbotStore";
import { useAuth } from "../contexts/AuthContext";
import { focusIfLost } from "../hooks/useWait";
import { useI18n } from "../i18n";
import { legalHref } from "../i18n/localeFormat";
import { Trans } from "../i18n/Trans";
import { AI_ASK_VERSION } from "../legal";
import ui from "../theme/ui.module.css";
import styles from "./AskBeforeAi.module.css";
import { Wordmark } from "./nav/Navigation";

/** On this phone only: whose yes, and to which text. Signing out takes it back
 *  (AuthContext.clearLocal), as the screen says. */
const KEY = "mealbot_ai_yes";
const yesOf = (userId: number) => `${userId} ${AI_ASK_VERSION}`;

function saidYes(userId: number): boolean {
  try {
    return window.localStorage.getItem(KEY) === yesOf(userId);
  } catch {
    return false;
  }
}

/**
 * In the iPhone app, the one question before a signed-in account gets to any
 * screen: Google and OpenAI receive what it enters, yes or sign out. Apple wants
 * third-party AI disclosed and allowed first (App Review Guideline 5.1.2(i)).
 *
 * It stands in place of the screens, not over them, so there is nothing behind
 * it to reach, and the first run, the paywall and the diet consent all come
 * after it. A browser never sees it. Keyed by the account in App.tsx.
 *
 * This is not the consent to diets and allergies (HealthConsentCheckbox): the
 * server records that one and checks it.
 */
export function AskBeforeAi({ children }: { children: ReactNode }) {
  const { userId, logout } = useAuth();
  const { t, locale } = useI18n();
  // Read once: the screens must not vanish while somebody is using them.
  const [open, setOpen] = useState(() => !inApp() || userId === null || saidYes(userId));
  const [leaving, setLeaving] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => focusIfLost(titleRef.current, true), []);

  if (open || userId === null) return children;

  const agree = () => {
    try {
      window.localStorage.setItem(KEY, yesOf(userId));
    } catch {
      // Not kept: good until the app closes, then it asks again.
    }
    setOpen(true);
    // With large text the answer was far down the page.
    window.scrollTo(0, 0);
  };

  return (
    <main className={styles.screen}>
      <Wordmark />
      <h2 ref={titleRef} tabIndex={-1} className={styles.title}>
        {t("aiAsk.title")}
      </h2>
      <p>{t("aiAsk.does")}</p>
      <p>{t("aiAsk.sent")}</p>
      <ul>
        <li>{t("aiAsk.sentPlan")}</li>
        <li>{t("aiAsk.sentScan")}</li>
        <li>{t("aiAsk.sentFeedback")}</li>
      </ul>
      <p>{t("aiAsk.anthropic")}</p>
      <p>{t("aiAsk.identity")}</p>
      <p>
        {t("aiAsk.health")} {t("aiAsk.healthWhen")}
      </p>
      <p>
        <Trans
          k="aiAsk.more"
          nodes={{
            privacy: (
              <a href={legalHref(locale, "privacy")} target="_blank" rel="noopener noreferrer" className={styles.link}>
                {t("aiAsk.more.privacyLink")}
              </a>
            ),
          }}
        />
      </p>
      <p>
        {t("aiAsk.needed")} {t("aiAsk.withdraw")}
      </p>
      <div className={styles.actions}>
        <button type="button" onClick={agree} disabled={leaving} className={`${ui.primary} ${ui.tall}`}>
          {t("aiAsk.agree")}
        </button>
        <button
          type="button"
          onClick={() => {
            setLeaving(true);
            void logout();
          }}
          disabled={leaving}
          className={`${ui.secondary} ${ui.tall}`}
        >
          {t("auth.logout")}
        </button>
      </div>
    </main>
  );
}
