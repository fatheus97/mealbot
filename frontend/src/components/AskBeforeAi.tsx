import { useEffect, useRef, useState, type ReactNode } from "react";
import { answerAiRequests } from "../aiYes";
import { inApp } from "../appstore/mealbotStore";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useI18n } from "../i18n";
import { legalHref } from "../i18n/localeFormat";
import { Trans } from "../i18n/Trans";
import { AI_ASK_VERSION } from "../legal";
import ui from "../theme/ui.module.css";
import styles from "./AskBeforeAi.module.css";
import { ModalShell } from "./ModalShell";
import { Wordmark } from "./nav/Navigation";

/** On this phone only: whose answer, to which text, and " later" for "Not now".
 *  Signing out takes it back (AuthContext.clearLocal), as the screen says. */
const KEY = "mealbot_ai_yes";
type Answer = "yes" | "later";
const VALUE: Record<Answer, (userId: number) => string> = {
  yes: (userId) => `${userId} ${AI_ASK_VERSION}`,
  later: (userId) => `${userId} ${AI_ASK_VERSION} later`,
};

function kept(userId: number): Answer | null {
  try {
    const value = window.localStorage.getItem(KEY);
    return (["yes", "later"] as const).find((a) => value === VALUE[a](userId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * In the phone apps, the question before anything reaches an AI: Google and
 * OpenAI receive what is entered, yes or not now. Apple wants third-party AI
 * disclosed and allowed first (App Review Guideline 5.1.2(i)), and an app that
 * still works for somebody who says no (5.1.1(iv)).
 *
 * The first time it stands in place of the screens, so nothing is behind it.
 * After "Not now" the app is open, and the question comes back over the screen
 * when a request would reach an AI (aiYes.ts). A browser never sees it, nor does
 * a demo: its plans and scans are made up on our server, and it sends no
 * feedback. Keyed by the account in App.tsx.
 *
 * This is not the consent to diets and allergies (HealthConsentCheckbox): the
 * server records that one and checks it.
 */
export function AskBeforeAi({ children }: { children: ReactNode }) {
  const { userId, isDemo } = useAuth();
  const { t } = useI18n();
  const fullScreen = useIsMobile();
  const free = !inApp() || userId === null || isDemo;
  // Read once: the screens must not vanish while somebody is using them.
  const [said, setSaid] = useState(() => (userId === null ? null : kept(userId)));
  const [ask, setAsk] = useState<{ reply: (yes: boolean) => void } | null>(null);

  const allowed = free || said === "yes";
  useEffect(() => answerAiRequests((reply) => (allowed ? reply(true) : setAsk({ reply }))), [allowed]);
  // Signed out with the question open: that request must not wait for ever.
  useEffect(() => () => ask?.reply(false), [ask]);

  const answer = (now: Answer) => {
    try {
      if (userId !== null) window.localStorage.setItem(KEY, VALUE[now](userId));
    } catch {
      // Not kept: good until the app closes, then it asks again.
    }
    setSaid(now);
    ask?.reply(now === "yes");
    setAsk(null);
  };

  if (!free && said === null) {
    const start = (now: Answer) => {
      answer(now);
      // With large text the answer was far down the page.
      window.scrollTo(0, 0);
    };
    return (
      <main className={styles.screen}>
        <Question onAnswer={start} />
      </main>
    );
  }
  return (
    <>
      {children}
      {ask && (
        <ModalShell onClose={() => answer("later")} ariaLabel={t("aiAsk.title")} zIndex={1300}>
          <div className={`${ui.dialog} ${fullScreen ? ui.dialogFull : ""} ${styles.dialog}`}>
            <Question onAnswer={answer} />
          </div>
        </ModalShell>
      )}
    </>
  );
}

function Question({ onAnswer }: { onAnswer: (answer: Answer) => void }) {
  const { t, locale } = useI18n();
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    titleRef.current?.focus({ preventScroll: true });
    // Over a screen: back to the button that asked.
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    <>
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
        <button type="button" onClick={() => onAnswer("yes")} className={`${ui.primary} ${ui.tall}`}>
          {t("aiAsk.agree")}
        </button>
        <button type="button" onClick={() => onAnswer("later")} className={`${ui.secondary} ${ui.tall}`}>
          {t("aiAsk.later")}
        </button>
      </div>
    </>
  );
}
