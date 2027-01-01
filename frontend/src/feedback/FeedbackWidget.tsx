import { type CSSProperties, useCallback, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { TAB_BAR_TOP_EDGE } from "../components/nav/Navigation";
import { useI18n } from "../i18n";
import { FeedbackModal } from "../components/FeedbackModal";
import type { FeedbackContext } from "../types";
import { FEEDBACK_UI_ATTR, buildContext, screenOf, visibleLabel, type Pick } from "./context";
import { PickLayer } from "./PickLayer";
import styles from "./FeedbackWidget.module.css";

interface Report {
  page: string;
  context: FeedbackContext;
  about: string | null;
}

/**
 * The feedback bubble: a round button in the bottom-right corner, on a phone
 * above the tab bar (the bottom-left corner belongs to the cooking timers,
 * which stop short of this one). It opens pick mode, then the feedback form with what
 * was picked. Shown only when the server says this user may send feedback
 * (UserRead.can_send_feedback: feedback on, user in FEEDBACK_AUDIENCE).
 *
 * What was picked is read off the page AT PICK TIME and kept as plain data:
 * the element may re-render or vanish while the form is open.
 */
export function FeedbackWidget() {
  const { canSendFeedback } = useAuth();
  const { t, locale } = useI18n();
  const isMobile = useIsMobile();
  const [stage, setStage] = useState<"idle" | "picking" | "form">("idle");
  const [report, setReport] = useState<Report | null>(null);

  const finishPick = useCallback(
    (pick: Pick | null) => {
      const el = pick?.element ?? null;
      const label = el ? visibleLabel(el) : "";
      setReport({
        page: screenOf(el),
        context: buildContext(pick, locale),
        about: !pick
          ? null
          : label
            ? t("feedback.aboutElement", { label })
            : pick.area && !el
              ? t("feedback.aboutArea")
              : t("feedback.aboutSomething"),
      });
      setStage("form");
    },
    [locale, t],
  );
  const onPicked = useCallback((pick: Pick) => finishPick(pick), [finishPick]);
  const onSkip = useCallback(() => finishPick(null), [finishPick]);
  const onCancel = useCallback(() => setStage("idle"), []);

  if (!canSendFeedback) return null;

  return (
    <>
      {stage === "idle" && (
        <button
          type="button"
          data-used="feedback"
          onClick={() => setStage("picking")}
          aria-label={t("feedback.bubbleLabel")}
          title={t("feedback.bubbleLabel")}
          {...{ [FEEDBACK_UI_ATTR]: "" }}
          className={styles.bubble}
          style={isMobile ? onPhone : undefined}
        >
          <SayIcon />
        </button>
      )}
      {stage === "picking" && (
        <PickLayer onPicked={onPicked} onSkip={onSkip} onCancel={onCancel} />
      )}
      {stage === "form" && report && (
        <FeedbackModal
          page={report.page}
          context={report.context}
          about={report.about}
          onRepick={() => setStage("picking")}
          onClose={() => {
            setStage("idle");
            setReport(null);
          }}
        />
      )}
    </>
  );
}

/** A speech bubble: most of what people have to say is not about a bug. */
function SayIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 4h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6l-5 4v-4H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z" />
      <path d="M8 9h8M8 12.5h5" />
    </svg>
  );
}

// Same offsets as the timer bubble on the left (FloatingTimers).
const onPhone: CSSProperties = {
  right: "0.75rem",
  bottom: `calc(${TAB_BAR_TOP_EDGE} + 0.75rem)`,
};
