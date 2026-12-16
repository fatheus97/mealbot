import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { useI18n } from "../i18n";
import { SCRIM } from "../theme/tokens";
import ui from "../theme/ui.module.css";
import { DialogError } from "./DialogError";
import styles from "./ConfirmDialog.module.css";

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  loading?: boolean;
  loadingLabel?: string;
  error?: string | null;
  destructive?: boolean;
  /**
   * Optional content rendered between the message and the buttons — e.g. the
   * fridge's "ate it / threw it out" choice. Plain composition rather than a
   * prop per use case; anything focusable in here is picked up by the focus
   * trap below, which queries the live DOM rather than assuming two buttons.
   */
  children?: ReactNode;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  loading = false,
  loadingLabel,
  error = null,
  destructive = true,
  children,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  // Resolved at RENDER, not as parameter defaults: a default expression cannot
  // call a hook, and an English literal there is what every caller silently
  // inherited.
  const confirmText = confirmLabel ?? t("confirm.delete");
  const cancelText = cancelLabel ?? t("confirm.cancel");
  const loadingText = loadingLabel ?? t("confirm.deleting");
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const backdrop = useBackdropDismiss(() => {
    if (!loading) onCancel();
  });
  const titleId = useId();
  // The message as the dialog's description, so a screen reader announces the
  // question with the title, not the title alone.
  const messageId = useId();

  // The dialog is drawn on <body> (see the return), so it asks a marker
  // left where the caller renders it whether the caller's screen shows.
  // Screens stay mounted under `hidden` (App.tsx): a dialog left up over the
  // screen Back went to would act on the one the user left, so it hides
  // with its screen, Escape included, and comes back with it. Watched, not
  // re-checked on a view change: the right panel's tabs and a window
  // crossing its breakpoint hide a screen with the view unchanged. Hidden,
  // not unmounted: what a caller put inside keeps its state while away (a
  // long list's scroll, a field).
  const anchor = useRef<HTMLSpanElement | null>(null);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => {
    const check = () => setShown(!anchor.current?.parentElement?.closest("[hidden]"));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { attributes: true, attributeFilter: ["hidden"], subtree: true });
    return () => observer.disconnect();
  }, []);

  // Closed, the dialog hands the focus back to what opened it: its own
  // buttons go with it, which would leave the keyboard on <body>. Not when
  // something else has taken the focus meanwhile, or the opener is gone (a
  // deleted row). Taken once, as it first shows and before Cancel has it: a
  // dialog that hid with its screen and came back must not hand it to
  // whatever the user reached meanwhile, and one that opened hidden (from
  // an effect, on another screen) takes it from the screen it shows on.
  // undefined until taken; null when nothing had the focus.
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  useEffect(
    () => () => {
      const el = opener.current;
      const active = document.activeElement;
      if (el?.isConnected && (active === null || active === document.body)) el.focus();
    },
    [],
  );

  // Cancel takes the focus whenever the dialog shows: the safer choice for a
  // destructive prompt.
  useEffect(() => {
    if (!shown) return;
    if (opener.current === undefined) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    cancelRef.current?.focus();
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) {
        // Stop other window-level Escape listeners (e.g. ModalShell,
        // which also closes on Escape) from firing in the same tick. The
        // confirm dialog must consume the Escape so the parent surface
        // stays open.
        e.stopImmediatePropagation();
        onCancel();
      }
    };
    // Capture phase so we beat any bubble-phase listener attached to window
    // by an ancestor modal — bubble vs. capture order isn't well-defined
    // when both register on `window`, so capture is the safer guarantee.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel, loading, shown]);

  // Focus trap: cycle Tab/Shift+Tab within the dialog so keyboard users can't
  // reach the page underneath.
  //
  // This QUERIES the live DOM instead of cycling the Cancel/Confirm refs, and
  // that is load-bearing now that `children` exists. The ref-pair version was
  // documented as "exhaustive" because the dialog only ever had two tabbable
  // controls — the moment a caller renders a focusable child, Shift+Tab off
  // that child matched none of its cases and fell through to the browser
  // default, escaping the dialog entirely. A trap that silently stops trapping
  // when the markup grows is worse than no trap, because nothing looks broken.
  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const tabbable = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
      // A disabled control is not tabbable, and neither is a non-checked radio
      // in a group that has a checked member — but the browser handles the
      // latter's arrow-key roving itself, and treating the group as one stop
      // here would fight it. Filtering on `disabled` alone is enough to keep
      // the first/last ends correct, which is all the cycle needs.
    ).filter((el) => !el.hasAttribute("disabled"));
    if (tabbable.length === 0) return;
    const first = tabbable[0];
    const last = tabbable[tabbable.length - 1];
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && e.currentTarget.contains(active);
    if (e.shiftKey) {
      if (!inside || active === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (!inside || active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // On <body>, not in place: a caller may sit in an element that clips or
  // stacks it (the right panel scrolls and is sticky). Where it shows is the
  // marker's call, above.
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <div
          role="dialog"
          hidden={!shown}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={message ? messageId : undefined}
          onKeyDown={handleDialogKeyDown}
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: SCRIM,
            // An inline display would beat the hidden attribute's own.
            display: shown ? "flex" : "none",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1100,
            padding: "1rem",
            boxSizing: "border-box",
          }}
          {...backdrop}
        >
          {/* The shared panel (token surface, anchored at the top), as a column so
              a caller's scrolling list can shrink. Busy buttons take their look
              from the shared :disabled rule. */}
          <div className={`${ui.dialog} ${styles.panel}`}>
            <h3 id={titleId} className={ui.dialogTitle}>
              {title}
            </h3>
            <p id={messageId} className={styles.message}>
              {message}
            </p>

            {children}

            <div className={ui.dialogActions}>
              <button ref={cancelRef} type="button" onClick={onCancel} disabled={loading} className={ui.secondary}>
                {cancelText}
              </button>
              <button
                ref={confirmRef}
                type="button"
                onClick={onConfirm}
                disabled={loading}
                className={destructive ? ui.danger : ui.primary}
              >
                {loading ? loadingText : confirmText}
              </button>
            </div>

            {/* Under the buttons, so a failed confirm moves nothing the user is
                about to click again. Keyed on `shown`: an error that lands while
                the dialog is hidden (Back during a removal) is inserted again as
                it shows, so it is announced and scrolled into view then; on a
                hidden element both go nowhere. */}
            <DialogError key={shown ? "shown" : "hidden"} message={error} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
