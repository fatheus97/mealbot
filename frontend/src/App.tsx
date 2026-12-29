import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { CookTimerProvider } from "./contexts/CookTimerContext";
import { FloatingTimers } from "./components/recipe/FloatingTimers";
import { useIsMobile, useIsWide } from "./hooks/useIsMobile";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { AppFooter } from "./components/AppFooter";
import { AskBeforeAi } from "./components/AskBeforeAi";
import { AuthBar } from "./components/AuthBar";
import { Fridge } from "./components/Fridge";
import { PlanCatalog } from "./components/PlanCatalog";
import { MealPlanner } from "./components/MealPlanner";
import { NewQuestions } from "./components/NewQuestions";
import { Welcome } from "./components/Welcome";
import { Rests } from "./components/Rests";
import { RestockDialog } from "./components/RestockDialog";
import { InstallApp } from "./components/InstallApp";
import { RestockPrompt } from "./components/RestockPrompt";
import { FeedbackWidget } from "./feedback/FeedbackWidget";
import { SubscriptionBanner } from "./components/billing/SubscriptionBanner";
import { inApp } from "./appstore/mealbotStore";
import { AppStorePaywall } from "./components/billing/AppStorePaywall";
import { PaywallModal } from "./components/billing/PaywallModal";
import { BillingReturnHandler } from "./components/billing/BillingReturnHandler";
import { ResetPasswordModal } from "./components/ResetPasswordModal";
import { EmailVerificationBanner } from "./components/auth/EmailVerificationBanner";
import { TermsUpdateBanner } from "./components/auth/TermsUpdateBanner";
import { VerifyEmailHandler } from "./components/auth/VerifyEmailHandler";
import { AccountDeletedToast } from "./components/auth/AccountDeletedToast";
import { WaitingForSignal } from "./components/WaitingForSignal";
import { InviteRegisterModal } from "./components/InviteRegisterModal";
import { PlanCalendar } from "./components/PlanCalendar";
import { Settings } from "./components/Settings";
import { TodayEmpty } from "./components/TodayEmpty";
import { Cookbook } from "./components/Cookbook";
import {
  LAYOUT_MAX_WIDTH,
  PHONE_BOTTOM_CLEARANCE,
  PlanSections,
  SIDEBAR_WIDTH,
  Sidebar,
  TabBar,
  TopBar,
  Wordmark,
} from "./components/nav/Navigation";
import { SidebarPlans } from "./components/nav/SidebarPlans";
import { PANEL_WIDTH, RightPanel, type PanelTab } from "./components/nav/RightPanel";
import { SCREEN_ID, SkipLinks } from "./components/nav/SkipLinks";
import { usePlanList, useReadShoppingAtStart } from "./hooks/useServerState";
import { notePlanOpened, type PlanSpot, type TodayAsk } from "./hooks/useOpenPlan";
import { navigate, PANEL_VIEWS, useMainView, useView, type View } from "./navigation/view";
import ui from "./theme/ui.module.css";
import type { MealPlanResponse } from "./types";

interface OpenedPlan {
  plan: MealPlanResponse;
  /** Counts opens. The planner remounts on each, even onto the same plan id:
   *  by then it may hold another plan, one made on New. */
  seq: number;
}

/** The screens that show the one MealPlanner (see its `show` prop). */
const PLANNER_VIEWS: View[] = ["today", "recipe", "new", "shopping"];
/** Phone sub-screens: their own back bar replaces both bars
 *  (docs/visual-remake-inventory.md, "Sub-screens"). */
const SUB_SCREENS: View[] = ["recipe", "fridgeItem", "scan", "account"];
/** Desktop screens without the sidebar, their own bar on top (D-Scan). */
const FULL_SCREENS: View[] = ["scan"];
const PLANS_VIEWS: View[] = ["plans", "calendar", "cookbook"];
// Its own file: one person opens it, and everyone else would download it.
const AdminDashboard = lazy(() =>
  import("./components/admin/AdminDashboard").then((m) => ({ default: m.AdminDashboard })),
);
const FRIDGE_VIEWS: View[] = ["fridge", "fridgeItem", "scan"];

function MainLayout({ onOpenAdmin }: { onOpenAdmin?: () => void }) {
  const { userId, onboardingCompleted } = useAuth();
  // First run: the server has not recorded onboarding_completed (a new
  // account, or one an admin sent back). Today then shows Welcome where it
  // would say no plan is open; any choice on it completes onboarding
  // (AuthContext.completeOnboarding).
  const firstRun = !onboardingCompleted;
  // Welcome carries the email card in the banner's place: one at a time.
  const [welcomeShown, setWelcomeShown] = useState(false);
  const isMobile = useIsMobile();
  const isWide = useIsWide();
  const view = useView();
  // On a wide computer Fridge and Shopping are the right panel's tabs, not
  // screens: their URLs show Today in the middle and pick the tab.
  const mainView = useMainView();
  const [panelTab, setPanelTab] = useState<PanelTab>(view === "shopping" ? "shopping" : "fridge");
  // The panel's slots, set by RightPanel's refs; null while it is not there.
  const [fridgeSlot, setFridgeSlot] = useState<HTMLElement | null>(null);
  const [shoppingSlot, setShoppingSlot] = useState<HTMLElement | null>(null);
  // The open draft's line count for the panel's Shopping tab (B9).
  const [draftLines, setDraftLines] = useState<number | null>(null);
  // openedPlan and other component-local state in this subtree are scoped to a
  // single user session — see AuthRoot below for the userId-keyed remount that
  // discards them on logout/login transitions.
  const [openedPlan, setOpenedPlan] = useState<OpenedPlan | null>(null);
  // The plan the planner holds, a draft included, opened or made here: the
  // sidebar marks it while Today shows it.
  const [shownPlanId, setShownPlanId] = useState<number | null>(null);
  // The meal the last open landed on (a calendar chip), if any.
  const [spot, setSpot] = useState<PlanSpot | null>(null);
  // What the user last asked Today for, for the planner: which plan it shows.
  const [asked, setAsked] = useState<TodayAsk>({ planId: null });
  // Gone with the plan it was opened in: the running plan Today takes next,
  // maybe the same one, opens on today.
  const onShownPlan = useCallback((planId: number | null) => {
    setShownPlanId(planId);
    if (planId === null) setSpot(null);
  }, []);
  // Start fresh lives here, not in Fridge, so every entry point (the Fridge
  // button and RestockPrompt) opens the same dialog.
  const [restockOpen, setRestockOpen] = useState(false);
  // Settings mounts on its first visit, not with the app: its sections fetch
  // the profile, staples, household and the country list.
  // Then it stays mounted like every screen, so unsaved edits survive.
  const [settingsMounted, setSettingsMounted] = useState(view === "account");
  // The screen just left, for focus on the way back from a sub-screen.
  const [shownView, setShownView] = useState(view);
  const [leftView, setLeftView] = useState<View | null>(null);
  if (view !== shownView) {
    setLeftView(shownView);
    setShownView(view);
    // A way into the fridge or the shopping list turns the panel to it.
    if (view === "shopping") setPanelTab("shopping");
    else if (FRIDGE_VIEWS.includes(view)) setPanelTab("fridge");
  }
  if (view === "account" && !settingsMounted) setSettingsMounted(true);
  // On a panel URL the tab IS the URL: a click replaces it, so a way back
  // to it (out of the fridge editor) keeps the tab the user chose. On any
  // other screen the URL is the middle screen's and stays. Today stays in
  // the middle either way, so the page keeps its scroll.
  const choosePanelTab = (tab: PanelTab) => {
    setPanelTab(tab);
    if (PANEL_VIEWS.includes(view) && view !== tab) navigate(tab, { replace: true, scroll: false });
  };

  const openPlan = (plan: MealPlanResponse, at?: PlanSpot) => {
    notePlanOpened();
    setSpot(at ?? null);
    setAsked({ planId: plan.plan_id });
    // The planner already holds it (opened, or confirmed on New): just show
    // it. A remount would drop an edit or a cook mode in progress for nothing.
    if (plan.plan_id != null && plan.plan_id === shownPlanId) {
      navigate("today");
      return;
    }
    setOpenedPlan((prev) => ({ plan, seq: (prev?.seq ?? 0) + 1 }));
    navigate("today");
  };
  // Also when Today is open: it may show a plan opened from a list, and goes
  // to the day's own one then (MealPlanner), read from its top, or another day
  // of that one, and turns back to today.
  const { isStale: plansStale, refetch: readPlansAgain } = usePlanList(userId);
  useReadShoppingAtStart(userId);
  const goToToday = () => {
    const again = mainView === "today" || mainView === "recipe";
    setAsked({ planId: null, again });
    if (again) setSpot(null);
    // A partner may have confirmed the day's plan since.
    if (plansStale) void readPlansAgain();
    navigate("today");
    window.scrollTo(0, 0);
  };
  const banners = (
    <>
      {!welcomeShown && <EmailVerificationBanner />}
      <TermsUpdateBanner open={mainView === "today"} />
      {userId && <SubscriptionBanner inSettings={view === "account"} />}
    </>
  );

  const dialogs = (
    <>
      {restockOpen && <RestockDialog onClose={() => setRestockOpen(false)} />}
      <RestockPrompt restockOpen={restockOpen} onStartRestock={() => setRestockOpen(true)} />
    </>
  );

  if (!userId) {
    return (
      <div style={{ maxWidth: 960, margin: "0 auto", padding: isMobile ? "1.25rem 0.75rem 2rem" : "2rem 1rem" }}>
        {banners}
        <header style={{ minHeight: 52, display: "flex", alignItems: "center", marginBottom: "1rem" }}>
          <Wordmark />
        </header>
        <main>
          <AuthBar />
        </main>
        <AppFooter />
        {dialogs}
      </div>
    );
  }

  // Every screen stays MOUNTED and is only hidden, as on the single page they
  // replace: a generation in flight, a half-filled form or an open fridge
  // editor survives a tab switch. The calendar and the cookbook are sections
  // of Plans in the list's place, mounted only while shown (each fetches its
  // own data).
  const screens = (
    <>
      {banners}
      <div hidden={!PLANNER_VIEWS.includes(mainView)}>
        {mainView === "today" && <Rests kept="fridge" />}
        <MealPlanner
          key={openedPlan ? `open-${openedPlan.seq}` : "new"}
          initialPlan={openedPlan?.plan ?? null}
          onExitPlan={() => setOpenedPlan(null)}
          onShownPlan={onShownPlan}
          onDraftShopping={setDraftLines}
          spot={spot}
          asked={asked}
          show={mainView === "today" || mainView === "recipe" ? "plan" : mainView === "shopping" ? "shopping" : "all"}
          empty={firstRun ? <Welcome onShown={setWelcomeShown} /> : <TodayEmpty onOpenPlan={openPlan} />}
          panel={shoppingSlot}
        />
        {mainView === "today" && <InstallApp />}
        {/* On the first run Welcome asks them. */}
        {mainView === "today" && !firstRun && <NewQuestions />}
      </div>
      <div hidden={!PLANS_VIEWS.includes(view)}>
        {isMobile && <PlanSections view={view} />}
        <div hidden={view !== "plans"}>
          <PlanCatalog onOpenPlan={openPlan} />
        </div>
        {view === "calendar" && <PlanCalendar onOpenPlan={openPlan} />}
        {view === "cookbook" && <Cookbook />}
      </div>
      <div hidden={!FRIDGE_VIEWS.includes(mainView)}>
        <Fridge onStartRestock={() => setRestockOpen(true)} panel={fridgeSlot} />
      </div>
      <div hidden={view !== "account"}>{settingsMounted && <Settings />}</div>
      {/* Legal footer on every screen (the consent checkbox at registration was
          the only other route to these documents). In the phone apps they are
          rows of the Settings list, or this footer under the wide Settings: a
          page footer on every screen is what a website has (App Review
          Guideline 4.2). */}
      {(!inApp() || (view === "account" && !isMobile)) && <AppFooter />}
      {dialogs}
    </>
  );

  // ONE tree for both layouts: the screens always sit in the same <main> at
  // the same position, so crossing 640px (a phone rotated, a window resized)
  // only swaps the navigation around them. Two returns would differ in that
  // slot and remount every screen, losing a generation in flight. A full
  // screen leaves the sidebar's slot empty (false), so <main> keeps it too.
  const fullScreen = !isMobile && FULL_SCREENS.includes(view);
  // The panel link only while the panel takes the focus: not hidden by a
  // full screen, not inert under the fridge editor.
  const panelReachable = isWide && !fullScreen && view !== "fridgeItem";
  // Neither bar is there, and the page's one h1, the Wordmark, went with it.
  const noWordmark = fullScreen || (isMobile && SUB_SCREENS.includes(view));
  return (
    <div
      style={
        isMobile
          ? { padding: `8px 0.75rem ${PHONE_BOTTOM_CLEARANCE}` }
          : {
              display: "grid",
              gridTemplateColumns: fullScreen
                ? "minmax(0, 1fr)"
                : `${SIDEBAR_WIDTH}px minmax(0, 1fr)${isWide ? ` ${PANEL_WIDTH}px` : ""}`,
              maxWidth: LAYOUT_MAX_WIDTH + (isWide ? PANEL_WIDTH : 0),
              margin: "0 auto",
            }
      }
    >
      <SkipLinks panel={panelReachable} />
      {isMobile ? (
        !SUB_SCREENS.includes(view) && (
          <TopBar view={view} onToday={goToToday} onOpenAdmin={onOpenAdmin} focusAccount={leftView === "account"} />
        )
      ) : (
        !fullScreen && (
          <Sidebar
            view={mainView}
            onToday={goToToday}
            plans={<SidebarPlans onOpenPlan={openPlan} shownPlanId={shownPlanId} />}
            onOpenAdmin={onOpenAdmin}
          />
        )
      )}
      <main
        id={SCREEN_ID}
        style={
          isMobile
            ? undefined
            : fullScreen
              ? { minWidth: 0, width: "100%", maxWidth: 1120, margin: "0 auto", boxSizing: "border-box", padding: "1rem 2rem 0" }
              : { minWidth: 0, maxWidth: 960, padding: "2rem 2rem 3rem" }
        }
      >
        {noWordmark && <h1 className={ui.srOnly}>Mealbot</h1>}
        {screens}
      </main>
      {/* After <main>, so the screens keep their slot when a window crosses
          the wide breakpoint; mounted through scan (hidden), so the lists
          portalled into it stay put. */}
      {isWide && (
        <RightPanel
          tab={panelTab}
          onTab={choosePanelTab}
          hidden={fullScreen}
          inert={view === "fridgeItem"}
          fridgeSlot={setFridgeSlot}
          shoppingSlot={setShoppingSlot}
          shoppingCount={draftLines}
        />
      )}
      {isMobile && !SUB_SCREENS.includes(view) && <TabBar view={view} onToday={goToToday} />}
      {/* After <main>, so the screens keep their slot; fixed, so placement
          here is only about staying mounted on every screen. */}
      <FeedbackWidget />
    </div>
  );
}

function AuthRoot() {
  const { userId, isAdmin } = useAuth();
  const [view, setView] = useState<"main" | "admin">("main");
  const [seenUserId, setSeenUserId] = useState<number | null>(userId);
  // Reset the view whenever the active user changes (login / logout / switch).
  // `view` lives here (not keyed to userId), so without this a force-logout that
  // happened while in the admin view would carry `view="admin"` into the next
  // session and drop the next admin straight onto the dashboard. Adjusting state
  // during render (the React "reset on prop change" pattern) re-renders
  // immediately with the corrected view — no flash.
  if (userId !== seenUserId) {
    setSeenUserId(userId);
    setView("main");
  }
  // The screen lives in the URL, outside the userId-keyed remount, so a session
  // that ends (logout, forced logout, a switch) would hand its screen, or an
  // open calendar, to the next one. Not on null -> user: a reload or deep link
  // keeps its screen while the profile resolves. An effect, not the render
  // block above: navigate() re-renders other components.
  const sessionUser = useRef(userId);
  useEffect(() => {
    if (sessionUser.current !== null && userId !== sessionUser.current) {
      navigate("today", { replace: true });
    }
    sessionUser.current = userId;
  }, [userId]);
  // The `&& isAdmin` guard also means a logout (isAdmin → false) drops out of the
  // admin view immediately.
  // Around every screen, so in the iPhone app none of them exists before the yes.
  return (
    <AskBeforeAi key={userId ?? "anon"}>
      {view === "admin" && isAdmin ? (
        <Suspense fallback={null}>
          <AdminDashboard onExit={() => setView("main")} />
        </Suspense>
      ) : (
        <MainLayout onOpenAdmin={isAdmin ? () => setView("admin") : undefined} />
      )}
    </AskBeforeAi>
  );
}

function UserCookTimers({ children }: { children: ReactNode }) {
  return <CookTimerProvider owner={useAuth().userId}>{children}</CookTimerProvider>;
}

export default function App() {
  return (
    <ErrorBoundary>
      {/* Cooking timers are app-level, NOT owned by the cook-mode modal: closing
          the overlay to check the fridge must not destroy a running countdown.
          It also sits OUTSIDE MainLayout for the same reason that subtree is
          keyed by userId — anything inside it remounts when login resolves.
          But inside AuthProvider: they end with the session. */}
      <AuthProvider>
      <UserCookTimers>
        <AuthRoot />
        {/* Global billing surfaces — the paywall opens on any 402, and the
            return handler re-syncs after a Stripe redirect. Both are inert
            (render null) until triggered. The iPhone app sells through Apple
            and must never show Stripe's (src/test/noStripeInApp.test.tsx). */}
        {inApp() ? <AppStorePaywall /> : <PaywallModal />}
        <BillingReturnHandler />
        {/* Reset-link landing (`/?reset_token=…`). Renders null unless the
            token is present; global so it works logged in or out. */}
        <ResetPasswordModal />
        {/* Confirmation-link landing (`/app?verify_token=…`). MUST live here at
            the root, NOT inside MainLayout: that subtree is keyed by userId, so
            logging in (or the bootstrap /users call resolving) remounts it — and
            because the effect strips the token from the URL on its first run, the
            remount finds nothing, silently discarding the result of a redemption
            that already burned the single-use token. */}
        <VerifyEmailHandler />
        <AccountDeletedToast />
        <WaitingForSignal />
        {/* Invite-link landing (`/?invite=…`). Same pattern — lets a hand-picked
            beta tester self-register while public registration is closed. */}
        <InviteRegisterModal />
        {/* Running cooking timers, reachable from anywhere once cook mode is
            closed. Renders null while cook mode is open (it shows its own bar)
            and whenever no timer is running. */}
        <FloatingTimers />
      </UserCookTimers>
      </AuthProvider>
    </ErrorBoundary>
  );
}
