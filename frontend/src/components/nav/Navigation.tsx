import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import type { TranslationKey } from "../../i18n";
import { isActive, navigate, PANEL_VIEWS, type View } from "../../navigation/view";
import { SCRIM, T } from "../../theme/tokens";
import ui from "../../theme/ui.module.css";
import { useIsWide } from "../../hooks/useIsMobile";

/**
 * The frame of the new look (docs/visual-remake-build.md, step 3): a phone top
 * bar and five-tab bottom bar, a desktop sidebar. Colours are theme tokens
 * only, so both schemes come from the brand pairs.
 */

/** Height of the phone tab bar. Anything else pinned to the bottom of a phone
 *  screen sits above it. */
export const TAB_BAR_HEIGHT = 64;

/** The phone tab bar floats this far above the bottom edge, as iOS's own
 *  floating tab bars do, so the page runs on under it to the rounded corners.
 *  20px clears the home indicator; a page that reaches under the device's safe
 *  area (viewport-fit=cover) gets that inset instead when it is larger. */
export const TAB_BAR_BOTTOM = "max(20px, env(safe-area-inset-bottom))";

/** From the bottom edge of a phone screen to the top of the tab bar. */
export const TAB_BAR_TOP_EDGE = `calc(${TAB_BAR_HEIGHT}px + ${TAB_BAR_BOTTOM})`;

/** Bottom padding of a phone screen: the tab bar, plus room for the timer
 *  bubbles that float 0.75rem above it, so the last line of a screen can
 *  always be scrolled clear of both. Room for one is always there;
 *  FloatingTimers publishes the height of more. */
export const PHONE_BOTTOM_CLEARANCE = `calc(${TAB_BAR_TOP_EDGE} + max(4.5rem, var(--timers-h, 0px) + 1.5rem))`;

/** Desktop: the sidebar column and the whole frame's width. Anything fixed in
 *  a bottom corner (the timer bubble) starts right of the sidebar. */
export const SIDEBAR_WIDTH = 240;
export const LAYOUT_MAX_WIDTH = 1240;

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const ICONS: Record<"today" | "plans" | "new" | "fridge" | "shopping" | "account", ReactNode> = {
  today: (
    <Icon>
      <rect x="4" y="5" width="16" height="15" rx="1.5" />
      <path d="M4 10h16M9 3v4M15 3v4" />
    </Icon>
  ),
  plans: (
    <Icon>
      <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
    </Icon>
  ),
  new: (
    <Icon>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  ),
  fridge: (
    <Icon>
      <rect x="6" y="3" width="12" height="18" rx="1.5" />
      <path d="M6 10h12M9 6v2M9 13v3" />
    </Icon>
  ),
  shopping: (
    <Icon>
      <path d="M5 8h14l-1.2 11.1a1 1 0 0 1-1 .9H7.2a1 1 0 0 1-1-.9L5 8Z" />
      <path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </Icon>
  ),
  account: (
    <Icon>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </Icon>
  ),
};

/** Looks like the plain heading around it. The padding is a finger's worth of
 *  room (44px); the margin takes it back, so nothing around moves. */
const wordmarkButton: CSSProperties = {
  display: "block",
  margin: "-12px 0",
  padding: "12px 0",
  border: "none",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  letterSpacing: "inherit",
  textTransform: "inherit",
  cursor: "pointer",
};

/** The page's one h1: each layout renders exactly one Wordmark. With `onHome`
 *  a click on it goes to Today; before the sign-in there is nowhere to go. */
export function Wordmark({ onHome }: { onHome?: () => void }) {
  return (
    <h1 style={{ margin: 0, lineHeight: 1.2, fontWeight: 700, letterSpacing: "0.14em", textTransform: "uppercase", fontSize: 17, color: T.fg }}>
      {onHome ? (
        <button type="button" onClick={onHome} style={wordmarkButton}>
          Mealbot
        </button>
      ) : (
        "Mealbot"
      )}
    </h1>
  );
}

const quietButton: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 44,
  minHeight: 44,
  padding: "0 0.5rem",
  border: "none",
  background: "transparent",
  color: T.fg,
  cursor: "pointer",
};

const adminButton: CSSProperties = {
  minHeight: 36,
  padding: "0 0.75rem",
  border: `1px solid ${T.lineStrong}`,
  borderRadius: "var(--radius)",
  background: "transparent",
  color: T.fg,
  cursor: "pointer",
  fontSize: 14,
  whiteSpace: "nowrap",
};

function AdminButton({ onOpenAdmin }: { onOpenAdmin: () => void }) {
  // Admin is English everywhere, the dashboard included (owner's call).
  return (
    <button type="button" onClick={onOpenAdmin} style={adminButton}>
      Admin
    </button>
  );
}

/** Phone: wordmark, and the way to the account screen. `onToday` as in TabBar. */
export function TopBar({
  view,
  onToday,
  onOpenAdmin,
  focusAccount = false,
}: {
  view: View;
  onToday: () => void;
  onOpenAdmin?: () => void;
  /** Back from Settings, which hid this bar: the focus returns to its opener. */
  focusAccount?: boolean;
}) {
  const { t } = useI18n();
  const accountButton = useRef<HTMLButtonElement>(null);
  // Only when the focus was lost with Settings. Settings stays mounted and is
  // only hidden, so its Back button still holds the focus when this runs: the
  // browser drops it to the body later, or never. Inside a hidden screen counts
  // as lost. The prop stays true while the screen does, and a remount (a
  // rotation across the phone breakpoint) must not pull the focus out of a
  // field being typed in.
  // Checked now, and again whenever something hides soon after: a question
  // left open on Settings (ConfirmDialog, drawn on <body>) hides only in a
  // later render, once its own MutationObserver has seen the screen go, so
  // its Cancel still looks focused and shown at first. Waiting for its
  // `hidden` instead of a set delay: no frame or timer is sure to come after
  // that render.
  // ponytail: watches for a second; a dialog that hides later than that
  // leaves the focus on <body>, as before.
  useEffect(() => {
    if (!focusAccount) return;
    const rescue = (): void => {
      const active = document.activeElement;
      if (active === null || active === document.body || active.closest("[hidden]") !== null) {
        accountButton.current?.focus({ preventScroll: true });
      }
    };
    rescue();
    const observer = new MutationObserver(rescue);
    observer.observe(document.body, { attributes: true, attributeFilter: ["hidden"], subtree: true });
    const stop = window.setTimeout(() => observer.disconnect(), 1000);
    return () => {
      observer.disconnect();
      window.clearTimeout(stop);
    };
  }, [focusAccount]);
  return (
    <header
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "0.5rem",
        minHeight: 52,
        marginBottom: "1rem",
        borderBottom: `1px solid ${T.line}`,
      }}
    >
      <Wordmark onHome={onToday} />
      <div style={{ display: "flex", alignItems: "center", gap: "0.25rem" }}>
        {onOpenAdmin && <AdminButton onOpenAdmin={onOpenAdmin} />}
        <button
          ref={accountButton}
          type="button"
          aria-label={t("nav.account")}
          aria-current={view === "account" ? "page" : undefined}
          onClick={() => navigate("account")}
          style={quietButton}
        >
          {ICONS.account}
        </button>
      </div>
    </header>
  );
}

const TABS: { view: View; label: TranslationKey; icon: keyof typeof ICONS }[] = [
  { view: "today", label: "nav.today", icon: "today" },
  { view: "plans", label: "nav.plans", icon: "plans" },
  { view: "new", label: "nav.new", icon: "new" },
  { view: "fridge", label: "nav.fridge", icon: "fridge" },
  { view: "shopping", label: "nav.shopping", icon: "shopping" },
];

const TAB: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 2,
  padding: 0,
  minHeight: 44,
  border: "none",
  // Not a full capsule: its curve would cut into the label row, and a bold
  // "Shopping" fills the whole column on a 360-375px phone.
  borderRadius: 16,
  background: "transparent",
  color: T.fgMuted,
  fontSize: 12,
  fontWeight: 500,
  lineHeight: 1.2,
  cursor: "pointer",
};

/** The open tab sits on a chip of the page ground, as in iOS's floating bars. */
const OPEN_TAB: CSSProperties = { ...TAB, background: T.bg, color: T.fg, fontWeight: 600 };

/** Phone: the five tabs in a bar that floats above the bottom edge. `onToday`
 *  goes to Today, also when it is open already: it may show another day's plan. */
export function TabBar({ view, onToday }: { view: View; onToday: () => void }) {
  const { t } = useI18n();
  return (
    <nav
      aria-label={t("nav.main")}
      style={{
        position: "fixed",
        left: 16,
        right: 16,
        bottom: TAB_BAR_BOTTOM,
        zIndex: 60,
        display: "grid",
        gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
        height: TAB_BAR_HEIGHT,
        padding: 4,
        boxSizing: "border-box",
        borderRadius: TAB_BAR_HEIGHT / 2,
        background: T.surface,
        color: T.fg,
        // Stronger than T.line, so the edge still reads over a card of the same
        // surface colour, in both schemes.
        border: `1px solid color-mix(in srgb, ${T.fgMuted} 45%, ${T.surface})`,
        boxShadow: `0 4px 20px color-mix(in srgb, ${SCRIM} 35%, transparent)`,
      }}
    >
      {TABS.map((tab) => {
        const active = isActive(tab.view, view);
        const isNew = tab.view === "new";
        return (
          <button
            key={tab.view}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={tab.view === "today" ? onToday : () => navigate(tab.view)}
            style={active ? OPEN_TAB : TAB}
          >
            {isNew ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 28,
                  height: 28,
                  borderRadius: "var(--radius)",
                  background: T.primary,
                  color: T.onPrimary,
                }}
              >
                {/* A shorter cross than ICONS.new, in proportion to the smaller square. */}
                <Icon>
                  <path d="M12 7v10M7 12h10" />
                </Icon>
              </span>
            ) : (
              // Same box as the + square, so every label sits on one line.
              <span style={{ display: "inline-flex", alignItems: "center", height: 28 }}>{ICONS[tab.icon]}</span>
            )}
            {/* An Android phone set to large text draws the label up to twice this size. */}
            <span style={{ maxWidth: "100%", overflowX: "clip", textOverflow: "ellipsis" }}>{t(tab.label)}</span>
          </button>
        );
      })}
    </nav>
  );
}

const SECTIONS: { view: View; label: TranslationKey }[] = [
  { view: "plans", label: "nav.mealPlans" },
  { view: "calendar", label: "nav.calendar" },
  { view: "cookbook", label: "nav.cookbook" },
];

/** Phone: Meal plans / Calendar / Cookbook at the top of the Plans tab. */
export function PlanSections({ view }: { view: View }) {
  const { t } = useI18n();
  return (
    <nav aria-label={t("nav.planSections")} style={{ display: "flex", flexWrap: "wrap", marginBottom: "1rem", border: `1px solid ${T.lineStrong}`, borderRadius: "var(--radius)", overflow: "hidden" }}>
      {SECTIONS.map((section) => {
        const active = section.view === view;
        return (
          <button
            key={section.view}
            type="button"
            aria-current={active ? "page" : undefined}
            data-used={usedView(section.view)}
            onClick={() => navigate(section.view)}
            // The focus ring inside the button: the nav's overflow:hidden
            // would clip one drawn outside it.
            className={ui.focusInside}
            style={{
              flex: 1,
              minHeight: 44,
              padding: "0 0.5rem",
              border: "none",
              borderRadius: 0,
              background: active ? T.fg : T.surface,
              color: active ? T.bg : T.fg,
              fontWeight: active ? 600 : 500,
              cursor: "pointer",
            }}
          >
            {t(section.label)}
          </button>
        );
      })}
    </nav>
  );
}

// Plans has its own block below the screens (SidebarPlans), ending in its
// "All plans" link.
const SIDEBAR: { view: View; label: TranslationKey }[] = [
  { view: "today", label: "nav.today" },
  { view: "calendar", label: "nav.calendar" },
  { view: "cookbook", label: "nav.cookbook" },
  { view: "fridge", label: "nav.fridge" },
  { view: "shopping", label: "nav.shopping" },
];

/** The screens one looks for among the plans are counted like a button (utils/featureUse.ts). */
const usedView = (view: View) => (view === "calendar" || view === "cookbook" ? view : undefined);

export function SidebarLink({
  view,
  current,
  onClick = () => navigate(view),
  children,
}: {
  view: View;
  current: View;
  onClick?: () => void;
  children: ReactNode;
}) {
  // Calendar and cookbook have their own links here, so Plans is lit on its
  // own screen only (on a phone its tab covers all three).
  const active = view === "plans" ? current === "plans" : isActive(view, current);
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      data-used={usedView(view)}
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.6rem",
        width: "100%",
        minHeight: 44,
        padding: "0 0.75rem",
        border: "none",
        borderRadius: "var(--radius)",
        background: active ? T.fg : "transparent",
        color: active ? T.bg : T.fg,
        fontWeight: active ? 600 : 500,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      {children}
    </button>
  );
}

/** Desktop: wordmark, New meal, the screens, the plans (`plans`, given by
 *  App, which opens them), the account at the bottom. `onToday` as in TabBar. */
export function Sidebar({
  view,
  onToday,
  plans,
  onOpenAdmin,
}: {
  view: View;
  onToday: () => void;
  plans?: ReactNode;
  onOpenAdmin?: () => void;
}) {
  const { t } = useI18n();
  // On a wide computer Fridge and Shopping are the right panel's tabs.
  const wide = useIsWide();
  return (
    <aside
      style={{
        position: "sticky",
        top: 0,
        alignSelf: "start",
        height: "100vh",
        boxSizing: "border-box",
        // A short viewport (a phone on its side) must still reach Account.
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: "1rem",
        padding: "1.5rem 1rem",
        borderRight: `1px solid ${T.line}`,
        color: T.fg,
      }}
    >
      <Wordmark onHome={onToday} />
      <button
        type="button"
        aria-current={isActive("new", view) ? "page" : undefined}
        onClick={() => navigate("new")}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "0.4rem",
          minHeight: 48,
          border: "none",
          borderRadius: "var(--radius)",
          background: T.primary,
          color: T.onPrimary,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {ICONS.new}
        {t("nav.newMeal")}
      </button>
      <nav aria-label={t("nav.main")} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {SIDEBAR.filter((item) => !wide || !PANEL_VIEWS.includes(item.view)).map((item) => (
          <SidebarLink
            key={item.view}
            view={item.view}
            current={view}
            onClick={item.view === "today" ? onToday : undefined}
          >
            {t(item.label)}
          </SidebarLink>
        ))}
      </nav>
      {plans}
      <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        {onOpenAdmin && <AdminButton onOpenAdmin={onOpenAdmin} />}
        <SidebarLink view="account" current={view}>
          {ICONS.account}
          {t("nav.account")}
        </SidebarLink>
      </div>
    </aside>
  );
}
