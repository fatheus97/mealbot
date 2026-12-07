import { type CSSProperties, useCallback, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { TAB_BAR_HEIGHT } from "../components/nav/Navigation";
import { useI18n } from "../i18n";
import { FeedbackModal } from "../components/FeedbackModal";
import type { FeedbackContext } from "../types";
import { FEEDBACK_UI_ATTR, buildContext, screenOf, visibleLabel, type Pick } from "./context";
import { PickLayer } from "./PickLayer";

interface Report {
  page: string;
  context: FeedbackContext;
  about: string | null;
}

/**
 * The feedback bubble: a bug button in the bottom-right corner, on a phone
 * above the tab bar (the bottom-left corner belongs to the cooking timers,
 * which stop short of this one). It opens pick mode, then the feedback form with what
 * was picked. Shown only when the server says this user may send feedback
 * (UserRead.can_send_feedback: feedback on, user in FEEDBACK_AUDIENCE, not a
 * demo account).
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
          onClick={() => setStage("picking")}
          aria-label={t("feedback.bubbleLabel")}
          title={t("feedback.bubbleLabel")}
          {...{ [FEEDBACK_UI_ATTR]: "" }}
          style={isMobile ? { ...bubble, ...onPhone } : bubble}
        >
          <BugIcon />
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

function BugIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 7.5a3 3 0 0 1 6 0" />
      <rect x="7" y="7.5" width="10" height="12" rx="5" />
      <path d="M12 11v8.5M3.5 10.5l3.5 1.5M20.5 10.5 17 12M3.5 18.5 7 16.5M20.5 18.5 17 16.5M3 14.5h4M21 14.5h-4" />
    </svg>
  );
}

const bubble: CSSProperties = {
  position: "fixed",
  right: "1.5rem",
  bottom: "1.5rem",
  width: 44,
  height: 44,
  borderRadius: "50%",
  // The feedback accent (the pick outline and the form's Send use it too):
  // a coloured dot reads on the dark page AND the light one, where a near-black
  // one vanished into the dark theme. White on it is 6.3:1.
  border: "2px solid #ffffff",
  background: "#4f46e5",
  color: "#ffffff",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
  boxShadow: "0 2px 8px rgba(0,0,0,0.3)",
  zIndex: 50,
  padding: 0,
};

// Same offsets as the timer bubble on the left (FloatingTimers).
const onPhone: CSSProperties = {
  right: "0.75rem",
  bottom: `calc(${TAB_BAR_HEIGHT}px + env(safe-area-inset-bottom) + 0.75rem)`,
};
