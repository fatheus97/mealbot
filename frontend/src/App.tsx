import { useState } from "react";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { CookTimerProvider } from "./contexts/CookTimerContext";
import { FloatingTimers } from "./components/recipe/FloatingTimers";
import { useIsMobile } from "./hooks/useIsMobile";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { AppFooter } from "./components/AppFooter";
import { AuthBar } from "./components/AuthBar";
import { DemoBanner } from "./components/DemoBanner";
import { Fridge } from "./components/Fridge";
import { PlanCatalog } from "./components/PlanCatalog";
import { MealPlanner } from "./components/MealPlanner";
import { OnboardingModal } from "./components/OnboardingModal";
import { RestockDialog } from "./components/RestockDialog";
import { RestockPrompt } from "./components/RestockPrompt";
import { CookbookFab } from "./components/CookbookFab";
import { CalendarFab } from "./components/CalendarFab";
import { FeedbackWidget } from "./feedback/FeedbackWidget";
import { AdminDashboard } from "./components/admin/AdminDashboard";
import { SubscriptionBanner } from "./components/billing/SubscriptionBanner";
import { PaywallModal } from "./components/billing/PaywallModal";
import { BillingReturnHandler } from "./components/billing/BillingReturnHandler";
import { ResetPasswordModal } from "./components/ResetPasswordModal";
import { EmailVerificationBanner } from "./components/auth/EmailVerificationBanner";
import { TermsUpdateBanner } from "./components/auth/TermsUpdateBanner";
import { VerifyEmailHandler } from "./components/auth/VerifyEmailHandler";
import { InviteRegisterModal } from "./components/InviteRegisterModal";
import type { MealPlanResponse, MealPlanSummary } from "./types";

interface OpenedPlan {
  plan: MealPlanResponse;
  summary: MealPlanSummary;
}

function MainLayout({ onOpenAdmin }: { onOpenAdmin?: () => void }) {
  const { userId, onboardingCompleted, isDemo } = useAuth();
  const isMobile = useIsMobile();
  // openedPlan and other component-local state in this subtree are scoped to a
  // single user session — see AuthRoot below for the userId-keyed remount that
  // discards them on logout/login transitions.
  const [openedPlan, setOpenedPlan] = useState<OpenedPlan | null>(null);
  // Start fresh lives here, not in Fridge, so every entry point (the Fridge
  // button, RestockPrompt, and onboarding) opens the same dialog.
  const [restockOpen, setRestockOpen] = useState(false);

  // Extra bottom padding on mobile so the last rows can scroll clear of the
  // fixed CookbookFab (bottom-right) instead of hiding under it.
  const padding = isMobile
    ? isDemo
      ? "48px 0.75rem 5rem"
      : "1.25rem 0.75rem 5rem"
    : isDemo
      ? "52px 1rem 2rem"
      : "2rem 1rem";

  return (
    <div style={{ maxWidth: 960, margin: "0 auto", padding, fontFamily: "sans-serif" }}>
      <DemoBanner />
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
          borderBottom: "2px solid #333",
          paddingBottom: "0.5rem",
        }}
      >
        <h1 style={{ margin: 0 }}>🤖 Mealbot Planner</h1>
        {onOpenAdmin && (
          <button
            onClick={onOpenAdmin}
            style={{
              padding: "0.35rem 0.75rem",
              border: "1px solid #d1d5db",
              borderRadius: 6,
              background: "#fff",
              color: "#111827",
              cursor: "pointer",
              fontSize: 14,
              whiteSpace: "nowrap",
            }}
          >
            🛠️ Admin
          </button>
        )}
      </div>
      <AuthBar />
      <EmailVerificationBanner />
      <TermsUpdateBanner />
      {userId && <SubscriptionBanner />}
      <Fridge onStartRestock={() => setRestockOpen(true)} />
      <PlanCatalog onOpenPlan={(plan, summary) => setOpenedPlan({ plan, summary })} />
      <MealPlanner
        key={openedPlan?.plan.plan_id ?? "new"}
        initialPlan={openedPlan?.plan ?? null}
        initialSummary={openedPlan?.summary}
        onExitPlan={() => setOpenedPlan(null)}
      />
      {/* Legal footer, unconditional (logged in or not — the consent checkbox at
          registration was the only other route to these documents). Inside the
          padded container so the mobile FAB clearance applies to it too. */}
      <AppFooter />
      {userId && !onboardingCompleted && !isDemo && (
        <OnboardingModal onStartRestock={() => setRestockOpen(true)} />
      )}
      {restockOpen && <RestockDialog onClose={() => setRestockOpen(false)} />}
      <RestockPrompt restockOpen={restockOpen} onStartRestock={() => setRestockOpen(true)} />
      {userId && <CookbookFab />}
      {userId && (
        <CalendarFab onOpenPlan={(plan, summary) => setOpenedPlan({ plan, summary })} />
      )}
      {userId && <FeedbackWidget />}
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
  // The `&& isAdmin` guard also means a logout (isAdmin → false) drops out of the
  // admin view immediately.
  if (view === "admin" && isAdmin) {
    return <AdminDashboard key={userId ?? "anon"} onExit={() => setView("main")} />;
  }
  return (
    <MainLayout
      key={userId ?? "anon"}
      onOpenAdmin={isAdmin ? () => setView("admin") : undefined}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      {/* Cooking timers are app-level, NOT owned by the cook-mode modal: closing
          the overlay to check the fridge must not destroy a running countdown.
          It also sits OUTSIDE MainLayout for the same reason that subtree is
          keyed by userId — anything inside it remounts when login resolves. */}
      <CookTimerProvider>
      <AuthProvider>
        <AuthRoot />
        {/* Global billing surfaces — the paywall opens on any 402, and the
            return handler re-syncs after a Stripe redirect. Both are inert
            (render null) until triggered. */}
        <PaywallModal />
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
        {/* Invite-link landing (`/?invite=…`). Same pattern — lets a hand-picked
            beta tester self-register while public registration is closed. */}
        <InviteRegisterModal />
        {/* Running cooking timers, reachable from anywhere once cook mode is
            closed. Renders null while cook mode is open (it shows its own bar)
            and whenever no timer is running. */}
        <FloatingTimers />
      </AuthProvider>
      </CookTimerProvider>
    </ErrorBoundary>
  );
}
