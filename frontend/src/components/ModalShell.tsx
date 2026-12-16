import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { useIsMobile } from "../hooks/useIsMobile";
import { useView } from "../navigation/view";
import { SCRIM } from "../theme/tokens";
import { lockPageScroll } from "../utils/pageScrollLock";

interface ModalShellProps {
  /** Dismiss handler — fired on a backdrop click (and on Escape when
   *  {@link ModalShellProps.closeOnEscape} is on). */
  onClose: () => void;
  /** Accessible name for the dialog (screen-reader label on the backdrop). */
  ariaLabel: string;
  /**
   * On phone-sized viewports, fill the whole screen edge-to-edge (no gutter, no
   * rounded corners) instead of floating a centered card. Height is `100dvh`
   * (dynamic viewport) so the mobile browser's URL bar can't clip the bottom.
   * The child is expected to render at `width/height: 100%` (and drop its own
   * border-radius) to fill this. Defaults to true — it's what a modal almost
   * always wants on a phone, and where the app's earlier "big edges on mobile"
   * bug lived.
   */
  mobileFullScreen?: boolean;
  /**
   * Close on Escape. Defaults true. Opt OUT when the modal has bespoke Escape
   * semantics (e.g. the cookbook maps Escape to "spread → index" before close),
   * so ModalShell and the consumer don't both handle the same keypress.
   */
  closeOnEscape?: boolean;
  /**
   * While true, Escape and a backdrop click do nothing. For a modal whose
   * request cannot be called back once sent (password, email, account
   * deletion): closing mid-request would let the user believe they cancelled
   * a change that still lands. The consumer disables its own Cancel too.
   */
  busy?: boolean;
  /**
   * Freeze background scroll while open (the shared count in
   * utils/pageScrollLock, so overlapping dialogs give it back only once).
   * Defaults true — a full-screen mobile modal with the page scrolling behind
   * it is a bug. Opt out if the consumer already manages this itself.
   */
  lockBodyScroll?: boolean;
  /** Stacking order of the backdrop. Defaults 1000 (the app's modal layer). */
  zIndex?: number;
  children: ReactNode;
}

/**
 * Shared backdrop + positioning shell for the app's full-screen-capable modals.
 *
 * - **Desktop:** a dimmed backdrop that centers the child; the child sets its
 *   own size (so `min(…, Npx)` widths resolve against the viewport as before).
 * - **Mobile:** edge-to-edge full screen (see {@link ModalShellProps.mobileFullScreen}).
 *
 * **Dismiss:** a click pressed and let go on the backdrop *itself* closes (see
 * {@link useBackdropDismiss}). Clicks, mousedowns and mouseups bubbling up from
 * the child reach the same handlers and are filtered out there (their target
 * is not the backdrop), so children don't each need to `stopPropagation`. On
 * mobile full-screen there is no exposed backdrop, so dismissal is via the
 * child's own close control — a full-screen page has no "outside" to click,
 * by design.
 *
 * The app is 100% inline-styled (CSS `@media` can't reach inline styles), so the
 * responsive branch is JS-driven via {@link useIsMobile}, like the rest of the app.
 */
export function ModalShell({
  onClose,
  ariaLabel,
  mobileFullScreen = true,
  closeOnEscape = true,
  busy = false,
  lockBodyScroll = true,
  zIndex = 1000,
  children,
}: ModalShellProps) {
  const isMobile = useIsMobile();
  const fullScreen = isMobile && mobileFullScreen;
  // A modal stays mounted when Back or a tab hides its screen (App.tsx keeps
  // every screen mounted). Hidden, it must not hold the scroll lock or answer
  // Escape for the screen the user is on now. `view` re-runs both effects on
  // every screen change, so returning to the screen takes them back.
  const view = useView();
  const ref = useRef<HTMLDivElement>(null);
  const backdrop = useBackdropDismiss(() => {
    if (!busy) onClose();
  });

  // ponytail: busy has no client timeout, and in prod nothing upstream has one
  // either. /api/* goes Caddy straight to the backend (Caddyfile:31-32, `handle
  // /api/*` -> `reverse_proxy backend:8000`, no response timeout), and uvicorn
  // has no request timeout (backend/Dockerfile CMD), so a hung backend keeps
  // the busy modal open until the user reloads. nginx's proxy_read_timeout
  // (120 s, frontend/nginx.conf) only caps it in the bare docker-compose.yml
  // setup, where nginx proxies /api/ and there is no Caddy. No client abort on
  // purpose: aborting a request that may already have landed would report
  // failure for a change that happened. Upgrade path: after N seconds, re-read
  // the profile (GET /users) and report what actually happened.
  useEffect(() => {
    if (!closeOnEscape || busy || ref.current?.closest("[hidden]")) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeOnEscape, busy, onClose, view]);

  useEffect(() => {
    if (!lockBodyScroll || ref.current?.closest("[hidden]")) return;
    return lockPageScroll();
  }, [lockBodyScroll, view]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      {...backdrop}
      style={{
        position: "fixed",
        // Full-screen uses left/right:0 (not 100vw) to avoid a scrollbar-width
        // horizontal overflow, and 100dvh so mobile browser chrome can't clip it.
        ...(fullScreen
          ? { top: 0, left: 0, right: 0, height: "100dvh" }
          : { inset: 0 }),
        backgroundColor: SCRIM,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex,
        padding: fullScreen ? 0 : "1rem",
        boxSizing: "border-box",
      }}
    >
      {children}
    </div>
  );
}
