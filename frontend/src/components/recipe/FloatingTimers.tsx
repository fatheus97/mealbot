import { createPortal } from "react-dom";
import { useCookTimers } from "../../contexts/CookTimerContext";
import { openExactAlarmSetting } from "../../contexts/timerNotifications";
import { formatClock } from "./cookMode.utils";
import { publishHeight } from "../../hooks/publishHeight";
import { useIsMobile, useIsWide } from "../../hooks/useIsMobile";
import { useI18n } from "../../i18n";
import { LAYOUT_MAX_WIDTH, SIDEBAR_WIDTH, TAB_BAR_TOP_EDGE } from "../nav/Navigation";
import { PANEL_WIDTH } from "../nav/RightPanel";
import ui from "../../theme/ui.module.css";
import styles from "./FloatingTimers.module.css";

// The floating bubble: what a running timer looks like once you've left cook
// mode. Hidden while cook mode is open, since that surface shows the same
// timers in its own bar.
//
// Colour comes from the tokens (FloatingTimers.module.css), so it follows the
// page in both schemes.
//
// Layout: `position: fixed` is out of flow, so appearing and disappearing
// shifts nothing (the CLS trap the admin bulk-actions bar hit in #268). Anchored
// bottom-left, over the content: on a phone above the tab bar, on a desktop
// right of the sidebar (its Account link sits in that corner). Capped in width
// so it never reaches the bottom-right corner.

// The page's bottom padding on a phone (PHONE_BOTTOM_CLEARANCE) grows with it.
const stack = publishHeight("--timers-h");

// Icons, not words, for Pause and Resume: at 320px a word ("Pozastavit")
// left the timer's name no room at all. The words are their names.
const PAUSE_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="6" y="5" width="4" height="14" rx="1" />
    <rect x="14" y="5" width="4" height="14" rx="1" />
  </svg>
);
const RESUME_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5.5v13l11-6.5z" />
  </svg>
);

// Wraps the clock + name in a button when there's somewhere to go back to, and
// leaves them as plain text otherwise — rather than rendering a dead button.
// Its name replaces what it shows, so a screen reader would not hear the time:
// a finished timer says so in the name, a running one in the description,
// because a name that changes every second would be read out again and again.
function ReopenTarget({
  onReopen,
  label,
  finished,
  clockId,
  children,
}: {
  onReopen?: () => void;
  label: string;
  finished: boolean;
  clockId: string;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  if (!onReopen) return <div className={styles.reopen}>{children}</div>;
  const back = t("cook.backToCooking", { label });
  const name = finished ? `${t("cook.timeUp")} ${back}` : back;
  return (
    <button
      type="button"
      onClick={onReopen}
      aria-label={name}
      aria-describedby={finished ? undefined : clockId}
      title={name}
      className={styles.reopen}
    >
      {children}
    </button>
  );
}

const LOCK_NOTES = { silent: "cook.lockNote", late: "cook.lockNoteLate", quiet: "cook.lockNoteQuiet" } as const;

/** Beside the running timers, here and in cook mode, when they will not ring on a
 *  locked phone, or only late (Android), or not on silent (iPhone). Nothing in a browser. */
export function LockNote() {
  const { lockNote, hideLockNote } = useCookTimers();
  const { t } = useI18n();
  if (!lockNote) return null;
  return (
    <div className={styles.note}>
      <p>{t(LOCK_NOTES[lockNote])}</p>
      {lockNote === "late" && (
        <button type="button" className={ui.secondary} onClick={openExactAlarmSetting}>
          {t("cook.lockNoteAllow")}
        </button>
      )}
      <button type="button" className={styles.button} onClick={hideLockNote} aria-label={t("cook.dismiss")}>
        ✕
      </button>
    </div>
  );
}

export function FloatingTimers() {
  const { timers, bubbleVisible, toggle, dismiss, getReopen } = useCookTimers();
  const isMobile = useIsMobile();
  const isWide = useIsWide();
  const { t } = useI18n();

  if (!bubbleVisible) return null;

  // The frame is centred at its max width (plus the right panel on a wide
  // computer), so the sidebar starts at the side margin, not the window edge.
  const frame = LAYOUT_MAX_WIDTH + (isWide ? PANEL_WIDTH : 0);
  const left = isMobile
    ? "0.75rem"
    : `calc(max(0px, (100vw - ${frame}px) / 2) + ${SIDEBAR_WIDTH}px + 1.5rem)`;

  return createPortal(
    <div
      ref={stack}
      className={styles.stack}
      style={{
        // On a phone the tab bar owns the bottom edge; sit above it.
        bottom: isMobile ? `calc(${TAB_BAR_TOP_EDGE} + 0.75rem)` : "1.5rem",
        left,
        // Never grow into the column on the right (the feedback button).
        maxWidth: `min(22rem, calc(100vw - ${left} - 5.5rem))`,
      }}
    >
      {timers.map((timer) => (
        <div
          key={timer.id}
          className={`${styles.bubble}${timer.finished ? ` ${styles.finished}` : ""}`}
          role="group"
          aria-label={t("cook.timerFor", { label: timer.label })}
        >
          {/* The clock + name are one target that takes you back into cooking,
              landing on the step you left (cook mode restores it from
              localStorage). The handler is resolved from the LIVE registry on
              every render, so it degrades to plain text the moment nothing can
              show that meal — its tab unmounted, or it stopped being cookable.
              Pause and ✕ stay separate controls so tapping "back to cooking"
              can't cancel the timer instead. */}
          <ReopenTarget
            onReopen={getReopen(timer.reopenKey)}
            label={timer.label}
            finished={timer.finished}
            clockId={`timer-clock-${timer.id}`}
          >
            <span
              id={`timer-clock-${timer.id}`}
              aria-label={t("cook.timerRemaining", { clock: formatClock(timer.remaining) })}
              className={styles.clock}
            >
              {formatClock(timer.remaining)}
            </span>
            <span className={styles.label} title={timer.label}>
              {timer.finished ? t("cook.timeUp") : timer.label}
            </span>
          </ReopenTarget>
          {!timer.finished && (
            <button
              type="button"
              className={styles.button}
              onClick={() => toggle(timer.id)}
              aria-label={timer.running ? t("cook.pause") : t("cook.resume")}
              title={timer.running ? t("cook.pause") : t("cook.resume")}
            >
              {timer.running ? PAUSE_ICON : RESUME_ICON}
            </button>
          )}
          {/* A running timer is cancelled (its alarm will not ring), a
              finished one only dismissed; the name says which. */}
          <button
            type="button"
            className={styles.button}
            onClick={() => dismiss(timer.id)}
            aria-label={t(timer.finished ? "cook.dismissTimer" : "cook.cancelTimer", { label: timer.label })}
          >
            ✕
          </button>
        </div>
      ))}
      <LockNote />
    </div>,
    document.body,
  );
}
