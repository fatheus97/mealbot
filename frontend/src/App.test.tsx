import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { navigate } from "./navigation/view";
import { setMobileViewport, setWideViewport } from "./test/media";
import type { ReactNode } from "react";
import ui from "./theme/ui.module.css";

// Control the auth state directly (no full provider); reassigned per test.
let mockAuth: {
  userId: number | null;
  isAdmin: boolean;
  onboardingCompleted: boolean;
  emailVerified?: boolean;
};

vi.mock("./contexts/AuthContext", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => mockAuth,
}));

// Stub the heavy authenticated-shell children so AuthRoot renders in isolation.
let mockPlans: object[] | undefined;
let mockPlansStale = false;
const mockRefetchPlans = vi.fn();
const mockReadShopping = vi.fn();
vi.mock("./hooks/useServerState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./hooks/useServerState")>()),
  usePlanList: () => ({ data: mockPlans, isStale: mockPlansStale, refetch: mockRefetchPlans }),
  useReadShoppingAtStart: (userId: number | null) => mockReadShopping(userId),
}));
vi.mock("./components/AuthBar", () => ({ AuthBar: () => <div>AUTHBAR</div> }));
// Settings stays mounted and hidden when left, so the button it focused on
// the way in keeps the focus: the mock has one, to test that hand-back.
// A question left open on Settings, in the real ConfirmDialog, when a test
// sets this. (Settings' own, log out with unsaved changes, went with the Save
// button; the dialog's behaviour on a hidden screen is what is tested.)
let mockSettingsQuestion = false;
vi.mock("./components/Settings", async () => {
  const { ConfirmDialog } = await vi.importActual<typeof import("./components/ConfirmDialog")>(
    "./components/ConfirmDialog",
  );
  return {
    Settings: () => (
      <div>
        SETTINGS
        <button type="button">Settings back</button>
        {mockSettingsQuestion && (
          <ConfirmDialog
            title="Log out without saving?"
            message="You have unsaved changes."
            confirmLabel="Discard and log out"
            cancelLabel="Keep editing"
            onConfirm={() => {}}
            onCancel={() => {}}
          />
        )}
      </div>
    ),
  };
});
let mockInApp = false;
vi.mock("./appstore/mealbotStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./appstore/mealbotStore")>()),
  inApp: () => mockInApp,
}));
vi.mock("./components/WaitingForSignal", () => ({ WaitingForSignal: () => null }));
// Into the right panel's slot when given one, as the real one does.
vi.mock("./components/Fridge", async () => {
  const { createPortal } = await vi.importActual<typeof import("react-dom")>("react-dom");
  return {
    Fridge: (p: { panel?: HTMLElement | null }) =>
      p.panel ? createPortal(<div>FRIDGE</div>, p.panel) : <div>FRIDGE</div>,
  };
});
// The stub hands back what MainLayout gives it: the plan it opened and the
// part of the planner this screen shows.
vi.mock("./components/PlanCatalog", () => ({
  PlanCatalog: (p: { onOpenPlan: (plan: unknown) => void }) => (
    <button onClick={() => p.onOpenPlan({ plan_id: 7 })}>OPEN_PLAN_7</button>
  ),
}));
// The planner's empty slot, for the tests that set this: the real planner
// shows it on Today ("plan") while it holds no plan. Shopping always has a
// list of its own.
let mockPlannerEmpty = false;
// What the planner was told the user asked Today for, a new object each time.
let mockAsks: { planId: number | null }[] = [];
// MOUNT counts mounts, so a test can tell a remount from a re-render.
vi.mock("./components/MealPlanner", async () => {
  const { useState } = await vi.importActual<typeof import("react")>("react");
  const { createPortal } = await vi.importActual<typeof import("react-dom")>("react-dom");
  const { useOptionalCookTimerActions } = await import("./contexts/CookTimerContext");
  let mounts = 0;
  return {
    MealPlanner: (p: {
      show: string;
      initialPlan: { plan_id: number } | null;
      onShownPlan: (planId: number | null) => void;
      spot?: { planId: number; day: number; meal: number } | null;
      asked: { planId: number | null; again?: boolean };
      panel?: HTMLElement | null;
      empty?: ReactNode;
      onDraftShopping?: (lines: number | null) => void;
    }) => {
      const [mount] = useState(() => ++mounts);
      const timers = useOptionalCookTimerActions();
      if (mockAsks.at(-1) !== p.asked) mockAsks.push(p.asked);
      return (
        <>
          {mockPlannerEmpty && p.show === "plan" && <div data-testid="planner-empty">{p.empty}</div>}
          {p.panel && createPortal(<div>SHOPPING_PANEL</div>, p.panel)}
          <button onClick={() => p.onDraftShopping?.(13)}>DRAFT_LINES_13</button>
          <button onClick={() => p.onDraftShopping?.(null)}>NO_DRAFT</button>
          <div>{`PLANNER:${p.show}:${p.initialPlan?.plan_id ?? "none"}`}</div>
          <span>{`MOUNT:${mount}`}</span>
          <span>{`SPOT:${p.spot ? `${p.spot.planId}-${p.spot.day}-${p.spot.meal}` : "none"}`}</span>
          <button onClick={() => p.onShownPlan(3)}>SHOW_PLAN_3</button>
          <button onClick={() => timers?.start(600, "Tomato Soup")}>START_TIMER</button>
          <button onClick={() => p.onShownPlan(p.initialPlan?.plan_id ?? null)}>SHOW_OPENED</button>
          <button onClick={() => p.onShownPlan(null)}>LET_GO</button>
        </>
      );
    },
  };
});
// The sidebar's plans read react-query; the stub shows what MainLayout hands
// it, and its All plans goes where the real one does.
vi.mock("./components/nav/SidebarPlans", async () => {
  const { navigate } = await vi.importActual<typeof import("./navigation/view")>("./navigation/view");
  return {
    SidebarPlans: (p: { onOpenPlan: (plan: unknown) => void; shownPlanId: number | null }) => (
      <>
        <button onClick={() => p.onOpenPlan({ plan_id: 5 })}>
          {`SIDEBAR_PLANS:${p.shownPlanId ?? "none"}`}
        </button>
        <button onClick={() => navigate("plans")}>All plans</button>
      </>
    ),
  };
});
vi.mock("./components/PlanCalendar", () => ({
  PlanCalendar: (p: {
    onOpenPlan: (plan: unknown, at?: { planId: number; day: number; meal: number }) => void;
  }) => (
    <section aria-label="calendar stub">
      <button onClick={() => p.onOpenPlan({ plan_id: 9 })}>CALENDAR_OPEN_9</button>
      <button onClick={() => p.onOpenPlan({ plan_id: 9 }, { planId: 9, day: 2, meal: 1 })}>
        CALENDAR_CHIP_9
      </button>
    </section>
  ),
}));
vi.mock("./components/Cookbook", () => ({
  Cookbook: () => <section aria-label="cookbook stub" />,
}));
// Welcome reads react-query; the stub keeps its one contract with MainLayout:
// it says when it is on screen, in a layout effect as the real one does.
vi.mock("./components/Welcome", async () => {
  const { useLayoutEffect } = await vi.importActual<typeof import("react")>("react");
  return {
    Welcome: ({ onShown }: { onShown: (shown: boolean) => void }) => {
      useLayoutEffect(() => {
        onShown(true);
        return () => onShown(false);
      }, [onShown]);
      return <div>WELCOME</div>;
    },
  };
});
vi.mock("./components/NewQuestions", () => ({ NewQuestions: () => <div>NEW_QUESTIONS</div> }));
vi.mock("./components/Rests", () => ({ Rests: ({ kept }: { kept?: string }) => <div>RESTS {kept}</div> }));
// RestockPrompt reads react-query; the stub shows what MainLayout hands it.
vi.mock("./components/RestockPrompt", () => ({
  RestockPrompt: (p: { restockOpen: boolean; onStartRestock: () => void }) => (
    <button onClick={p.onStartRestock}>{p.restockOpen ? "PROMPT_SUSPENDED" : "PROMPT_LIVE"}</button>
  ),
}));
vi.mock("./components/RestockDialog", () => ({
  RestockDialog: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>RESTOCK_DIALOG</button>
  ),
}));
vi.mock("./components/admin/AdminDashboard", () => ({
  AdminDashboard: ({ onExit }: { onExit: () => void }) => (
    <div>
      <span>ADMIN_DASHBOARD</span>
      <button onClick={onExit}>stub-back</button>
    </div>
  ),
}));

import App from "./App";

beforeEach(() => {
  mockAuth = { userId: 1, isAdmin: false, onboardingCompleted: true };
  mockInApp = false;
  mockPlannerEmpty = false;
  mockAsks = [];
  mockPlansStale = false;
  mockRefetchPlans.mockClear();
});

describe("App admin gating (AuthRoot)", () => {
  it("hides the Admin button for a non-admin", () => {
    mockAuth = { userId: 1, isAdmin: false, onboardingCompleted: true };
    render(<App />);
    expect(screen.queryByRole("button", { name: /admin/i })).not.toBeInTheDocument();
    expect(screen.queryByText("ADMIN_DASHBOARD")).not.toBeInTheDocument();
  });

  it("shows the Admin button for an admin and toggles into/out of the dashboard", async () => {
    mockAuth = { userId: 1, isAdmin: true, onboardingCompleted: true };
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: /admin/i }));
    expect(await screen.findByText("ADMIN_DASHBOARD")).toBeInTheDocument();

    fireEvent.click(screen.getByText("stub-back"));
    expect(screen.queryByText("ADMIN_DASHBOARD")).not.toBeInTheDocument();
  });

  it("resets to main view when the active user changes while in the admin view", async () => {
    // Regression guard for the fix: view is not keyed to userId, so without the
    // reset a force-logout in the admin view would drop the next admin straight
    // onto the dashboard.
    mockAuth = { userId: 1, isAdmin: true, onboardingCompleted: true };
    const { rerender } = render(<App />);

    fireEvent.click(screen.getByRole("button", { name: /admin/i }));
    expect(await screen.findByText("ADMIN_DASHBOARD")).toBeInTheDocument();

    // A different admin becomes the active user.
    mockAuth = { userId: 2, isAdmin: true, onboardingCompleted: true };
    rerender(<App />);

    // Must land on main, not straight onto the dashboard.
    expect(screen.queryByText("ADMIN_DASHBOARD")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /admin/i })).toBeInTheDocument();
  });
});

describe("MainLayout restock wiring", () => {
  it("suspends the prompt while the dialog it opened is open, and resumes after", () => {
    render(<App />);
    fireEvent.click(screen.getByText("PROMPT_LIVE"));
    expect(screen.getByText("RESTOCK_DIALOG")).toBeInTheDocument();
    expect(screen.getByText("PROMPT_SUSPENDED")).toBeInTheDocument();

    fireEvent.click(screen.getByText("RESTOCK_DIALOG"));
    expect(screen.queryByText("RESTOCK_DIALOG")).not.toBeInTheDocument();
    expect(screen.getByText("PROMPT_LIVE")).toBeInTheDocument();
  });
});

// B4: no forced preferences step. A first run shows Welcome on Today where it
// would say no plan is open; Welcome's own tests cover its choices.
describe("MainLayout first run", () => {
  const firstRun = { userId: 1, isAdmin: false, onboardingCompleted: false, emailVerified: false };
  const emailBanner = () => screen.queryByText("Confirm your email address");

  beforeEach(() => {
    window.history.replaceState(null, "", "/app");
    mockPlannerEmpty = true;
  });

  it("shows Welcome in Today's empty slot, and no dialog in front of the app", () => {
    mockAuth = firstRun;
    render(<App />);
    expect(within(screen.getByTestId("planner-empty")).getByText("WELCOME")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hides the email banner while Welcome's card stands in for it, and brings it back on another screen", () => {
    setMobileViewport(true);
    mockAuth = firstRun;
    render(<App />);
    expect(screen.getByText("WELCOME")).toBeInTheDocument();
    expect(emailBanner()).not.toBeInTheDocument();

    act(() => navigate("fridge"));
    expect(screen.queryByText("WELCOME")).not.toBeInTheDocument();
    expect(emailBanner()).toBeInTheDocument();
  });

  it("never shows Welcome to a returning user: Today says no plan is open", () => {
    mockAuth = { ...firstRun, onboardingCompleted: true };
    render(<App />);
    expect(screen.queryByText("WELCOME")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("planner-empty")).getByText(/No plan is open/)).toBeInTheDocument();
    expect(emailBanner()).toBeInTheDocument();
  });

  it("puts questions added since the sign-up to a returning user, on Today only", () => {
    mockAuth = firstRun;
    const first = render(<App />);
    expect(screen.queryByText("NEW_QUESTIONS")).not.toBeInTheDocument(); // Welcome asks them
    first.unmount();

    mockAuth = { ...firstRun, onboardingCompleted: true };
    render(<App />);
    expect(screen.getByText("NEW_QUESTIONS")).toBeInTheDocument();
    expect(screen.getByText("RESTS fridge")).toBeInTheDocument(); // what is left at home too
    act(() => navigate("new"));
    expect(screen.queryByText("NEW_QUESTIONS")).not.toBeInTheDocument();
    expect(screen.queryByText(/^RESTS/)).not.toBeInTheDocument();
  });

  it("does not send somebody with no plans to open one of them", () => {
    mockAuth = { ...firstRun, onboardingCompleted: true };
    mockPlans = [];
    try {
      render(<App />);
      const empty = within(screen.getByTestId("planner-empty"));
      expect(empty.getByText(/You have no meal plan yet/)).toBeInTheDocument();
      expect(empty.getAllByRole("button")).toHaveLength(1);
      expect(empty.getByRole("button", { name: "New meal" })).toBeInTheDocument();
    } finally {
      mockPlans = undefined;
    }
  });

});

describe("MainLayout on a wide computer", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/app");
    setWideViewport(true);
  });
  // By its label: Testing Library gives a hidden <aside> no landmark role.
  const panel = () => document.querySelector<HTMLElement>('aside[aria-label="Fridge and shopping"]')!;

  it("keeps the fridge and the shopping list in a right panel, and drops their sidebar links", () => {
    render(<App />);
    expect(within(panel()).getByText("FRIDGE")).toBeVisible();
    expect(within(panel()).getByText("SHOPPING_PANEL")).not.toBeVisible();
    expect(within(panel()).getByRole("button", { name: "Fridge" })).toHaveAttribute("aria-pressed", "true");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("button", { name: "Today" })).toBeInTheDocument();
    expect(within(nav).queryByRole("button", { name: "Fridge" })).toBeNull();
    expect(within(nav).queryByRole("button", { name: "Shopping" })).toBeNull();

    fireEvent.click(within(panel()).getByRole("button", { name: "Shopping" }));
    expect(within(panel()).getByText("SHOPPING_PANEL")).toBeVisible();
    expect(within(panel()).getByText("FRIDGE")).not.toBeVisible();
    expect(screen.getByText("PLANNER:plan:none")).toBeVisible();
  });

  it("counts an open draft's lines on the panel's Shopping tab, and drops the count with the draft", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "DRAFT_LINES_13" }));
    expect(within(panel()).getByRole("button", { name: "Shopping · 13" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "NO_DRAFT" }));
    expect(within(panel()).getByRole("button", { name: "Shopping" })).toBeInTheDocument();
  });

  it("opens the tab order with skip links to the screen and to the panel", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.tab();
    expect(screen.getByRole("link", { name: "Skip to main content" })).toHaveFocus();
    await user.keyboard("{Enter}");
    const main = screen.getByRole("main");
    expect(main).toHaveFocus();
    // No #hash in the address: the app routes on the path.
    expect(window.location.pathname).toBe("/app");
    expect(window.location.hash).toBe("");
    // The tabindex lasts only for the jump, or a click on empty space would
    // take the focus.
    await user.tab();
    expect(main).not.toHaveAttribute("tabindex");

    await user.click(screen.getByRole("link", { name: "Skip to fridge and shopping" }));
    expect(panel()).toHaveFocus();
    expect(window.location.hash).toBe("");
  });

  it("a fridge or shopping URL shows Today in the middle and turns the panel to it", () => {
    window.history.replaceState(null, "", "/app/shopping");
    render(<App />);
    expect(screen.getByText("PLANNER:plan:none")).toBeVisible();
    expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute("aria-current", "page");
    expect(within(panel()).getByRole("button", { name: "Shopping" })).toHaveAttribute("aria-pressed", "true");

    act(() => navigate("fridge"));
    expect(within(panel()).getByRole("button", { name: "Fridge" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("PLANNER:plan:none")).toBeVisible();
  });

  it("on a fridge or shopping URL a tab click replaces the URL with its own; elsewhere the URL stays", () => {
    window.history.replaceState(null, "", "/app/shopping");
    render(<App />);
    const scrollTo = vi.spyOn(window, "scrollTo");
    fireEvent.click(within(panel()).getByRole("button", { name: "Fridge" }));
    expect(window.location.pathname).toBe("/app/fridge");
    // Today stays in the middle: the page keeps its scroll.
    expect(scrollTo).not.toHaveBeenCalled();
    expect(within(panel()).getByRole("button", { name: "Fridge" })).toHaveAttribute("aria-pressed", "true");
    // Replaced, not pushed: Back still leaves the panel URLs.
    expect(window.history.state).toBeNull();

    act(() => navigate("calendar"));
    fireEvent.click(within(panel()).getByRole("button", { name: "Shopping" }));
    expect(window.location.pathname).toBe("/app/plans/calendar");
    expect(within(panel()).getByRole("button", { name: "Shopping" })).toHaveAttribute("aria-pressed", "true");
  });

  it("scan is full screen: the panel hides, mounted, so the lists in it stay", () => {
    window.history.replaceState(null, "", "/app/fridge/scan");
    render(<App />);
    expect(panel()).not.toBeVisible();
    // A link to a hidden panel would go nowhere.
    expect(screen.queryByRole("link", { name: "Skip to fridge and shopping" })).toBeNull();
    const fridge = within(panel()).getByText("FRIDGE");
    act(() => navigate("fridge"));
    expect(panel()).toBeVisible();
    expect(within(panel()).getByText("FRIDGE")).toBe(fridge);
  });

  it("goes inert while the fridge editor is open, as the list is on a narrow window", () => {
    render(<App />);
    act(() => navigate("fridgeItem"));
    expect(panel()).toBeVisible();
    expect(panel()).toHaveAttribute("inert");
    expect(screen.queryByRole("link", { name: "Skip to fridge and shopping" })).toBeNull();
    act(() => navigate("today"));
    expect(panel()).not.toHaveAttribute("inert");
    expect(screen.getByRole("link", { name: "Skip to fridge and shopping" })).toBeInTheDocument();
  });

  it("a window narrowing past the breakpoint takes the lists back into the screens, remounting no screen", () => {
    render(<App />);
    const mount = screen.getByText(/^MOUNT:/).textContent;
    // The mock sends no change event (useIsMobile.test.ts covers the hook
    // following one); a navigation re-renders under the new width.
    setWideViewport(false);
    act(() => navigate("fridge"));
    expect(screen.queryByRole("complementary", { name: "Fridge and shopping" })).toBeNull();
    expect(screen.getByText("FRIDGE")).toBeVisible();
    expect(screen.getByRole("button", { name: "Fridge" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText(/^MOUNT:/).textContent).toBe(mount);
  });
});

describe("MainLayout screens", () => {
  const visible = (text: string) => screen.getByText(text);

  it("opens on Today: the planner shows the open plan, the other screens are hidden", () => {
    render(<App />);
    // Without the right panel only the link to the screen opens the tab order.
    expect(screen.getAllByRole("link", { name: /^Skip to/ }).map((link) => link.textContent)).toEqual([
      "Skip to main content",
    ]);
    expect(visible("PLANNER:plan:none")).toBeVisible();
    expect(screen.getByText("FRIDGE")).not.toBeVisible();
    expect(screen.getByText("OPEN_PLAN_7")).not.toBeVisible();
    // Settings mounts on its first visit, not with the app (its sections fetch).
    expect(screen.queryByText("SETTINGS")).not.toBeInTheDocument();
    expect(screen.queryByText("AUTHBAR")).not.toBeInTheDocument();
    // The shopping list does too, but is read now, for a shop without a signal.
    expect(mockReadShopping).toHaveBeenCalledWith(mockAuth.userId);
  });

  it("keeps Settings mounted once visited, as every screen", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
    expect(window.location.pathname).toBe("/app/settings");
    expect(screen.getByText("SETTINGS")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Fridge" }));
    expect(screen.getByText("SETTINGS")).not.toBeVisible();
  });

  it("opens Settings on a phone as a sub-screen, without the tab and top bars", () => {
    setMobileViewport(true);
    window.history.replaceState(null, "", "/app/settings/pantry");
    render(<App />);
    expect(screen.getByText("SETTINGS")).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Account and settings" })).not.toBeInTheDocument();
  });

  it.each([
    ["phone", "/app"],
    ["phone", "/app/settings/pantry"],
    ["phone", "/app/fridge/scan"],
    ["phone", "/app/fridge/item"],
    ["computer", "/app"],
    ["computer", "/app/fridge/scan"],
  ])("has exactly one main heading (%s, %s)", (device, path) => {
    setMobileViewport(device === "phone");
    window.history.replaceState(null, "", path);
    render(<App />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("has the legal links on every screen of the website, and only under Settings in the phone apps", () => {
    const links = () => screen.queryAllByRole("link", { name: "Privacy Policy" });
    const { unmount } = render(<App />);
    expect(links()).toHaveLength(1);
    unmount();

    mockInApp = true;
    const app = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" })); // the app's question about AI
    expect(screen.getByText("PLANNER:plan:none")).toBeVisible();
    expect(links()).toHaveLength(0);
    act(() => navigate("account"));
    expect(links()).toHaveLength(1);
    // On a phone they are rows of the Settings list, which this file mocks.
    app.unmount();
    setMobileViewport(true);
    render(<App />);
    expect(screen.getByText("SETTINGS")).toBeVisible();
    expect(links()).toHaveLength(0);
  });

  it("puts the sign-in form in the page's main part", () => {
    mockAuth = { userId: null, isAdmin: false, onboardingCompleted: true };
    render(<App />);
    expect(within(screen.getByRole("main")).getByText("AUTHBAR")).toBeVisible();
  });

  // Settings hid the top bar, and the account button with it.
  it("gives the focus back to the account button on the way out of Settings", () => {
    setMobileViewport(true);
    render(<App />);
    // Not on load: nothing was left yet.
    expect(screen.getByRole("button", { name: "Account and settings" })).not.toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
    expect(screen.queryByRole("button", { name: "Account and settings" })).not.toBeInTheDocument();
    // Settings put the focus on its Back button, which is hidden, not gone,
    // once the screen is left.
    screen.getByRole("button", { name: "Settings back" }).focus();

    act(() => navigate("today"));

    expect(screen.getByRole("button", { name: "Account and settings" })).toHaveFocus();
    // Only a way back from Settings moves it: not one from another sub-screen,
    // which also hides the bar.
    screen.getByRole("button", { name: "Account and settings" }).blur();
    act(() => navigate("scan"));
    expect(screen.queryByRole("button", { name: "Account and settings" })).not.toBeInTheDocument();
    act(() => navigate("today"));
    expect(screen.getByRole("button", { name: "Account and settings" })).not.toHaveFocus();
  });

  // A question left open on Settings (log out with unsaved changes) is drawn
  // on <body> and hides only after the screen does: ConfirmDialog learns it
  // from a MutationObserver, after this bar's effect has run. The focus on its
  // Cancel must come back to the account button too.
  it("gives the focus back from a dialog that hides after Settings does", async () => {
    setMobileViewport(true);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
    const settings = screen.getByText("SETTINGS");
    const dialog = document.createElement("div");
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    dialog.appendChild(cancel);
    document.body.appendChild(dialog);
    // As ConfirmDialog does: the observer sets state, and the hidden attribute
    // lands with a later render, in a later task. Writes only a change, as
    // React does: an unchanged write still queues a record, and this observer
    // would feed itself.
    const observer = new MutationObserver(() => {
      const hide = settings.closest("[hidden]") !== null;
      setTimeout(() => {
        if (dialog.hidden !== hide) dialog.hidden = hide;
      }, 0);
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ["hidden"], subtree: true });
    cancel.focus();
    try {
      act(() => navigate("today"));
      // Still shown when the bar first looks: the focus stays put until it hides.
      expect(cancel).toHaveFocus();
      await waitFor(() => expect(screen.getByRole("button", { name: "Account and settings" })).toHaveFocus());
    } finally {
      observer.disconnect();
      dialog.remove();
    }
  });

  // The same with the real ConfirmDialog: the fix relies on it marking itself
  // `hidden` when its screen goes (an inline display alone would leave its
  // Cancel looking shown).
  it("gives the focus back from the real question left open on Settings", async () => {
    setMobileViewport(true);
    mockSettingsQuestion = true;
    try {
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
      const keep = await screen.findByRole("button", { name: "Keep editing" });
      keep.focus();
      act(() => navigate("today"));
      await waitFor(() => expect(screen.getByRole("button", { name: "Account and settings" })).toHaveFocus());
      expect(keep.closest("[hidden]")).not.toBeNull();
    } finally {
      mockSettingsQuestion = false;
    }
  });

  it("does not pull the focus out of a field when the top bar comes back", () => {
    setMobileViewport(true);
    const { rerender } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
    act(() => navigate("today"));
    expect(screen.getByRole("button", { name: "Account and settings" })).toHaveFocus();

    // Typing somewhere, then a rotation past the phone breakpoint and back
    // remounts the bar while it still counts as just back from Settings.
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();
    setMobileViewport(false);
    rerender(<App />);
    setMobileViewport(true);
    rerender(<App />);

    expect(field).toHaveFocus();
    field.remove();
  });

  it("moves between screens from the desktop sidebar and keeps the URL", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Fridge" }));
    expect(window.location.pathname).toBe("/app/fridge");
    expect(screen.getByText("FRIDGE")).toBeVisible();
    expect(screen.getByText(/^PLANNER:/)).not.toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "New meal" }));
    expect(visible("PLANNER:all:none")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Shopping" }));
    expect(visible("PLANNER:shopping:none")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
    expect(screen.getByText("SETTINGS")).toBeVisible();
  });

  it("starts on the screen the URL names (a reload stays put)", () => {
    window.history.replaceState(null, "", "/app/fridge");
    render(<App />);
    expect(screen.getByText("FRIDGE")).toBeVisible();
  });

  it("the desktop sidebar opens a plan on Today and is told which plan Today shows", () => {
    window.history.replaceState(null, "", "/app/fridge");
    render(<App />);
    fireEvent.click(screen.getByText("SIDEBAR_PLANS:none"));
    expect(window.location.pathname).toBe("/app");
    expect(visible("PLANNER:plan:5")).toBeVisible();
    // The planner reports the confirmed plan it holds, opened or made there.
    fireEvent.click(screen.getByText("SHOW_PLAN_3"));
    expect(screen.getByText("SIDEBAR_PLANS:3")).toBeInTheDocument();
  });

  it("reopening a plan remounts the planner, unless the planner already holds it", () => {
    render(<App />);
    const mount = () => screen.getByText(/^MOUNT:/).textContent;
    fireEvent.click(screen.getByText("SIDEBAR_PLANS:none"));
    const first = mount();
    // The planner went on to make and confirm another plan (on New).
    fireEvent.click(screen.getByText("SHOW_PLAN_3"));
    fireEvent.click(screen.getByText("SIDEBAR_PLANS:3"));
    const second = mount();
    expect(second).not.toBe(first);
    expect(visible("PLANNER:plan:5")).toBeVisible();

    // Now it holds plan 5: opening 5 again only shows it, keeping what is
    // under way in it (an edit, cook mode).
    fireEvent.click(screen.getByText("SHOW_OPENED"));
    fireEvent.click(screen.getByRole("button", { name: "Fridge" }));
    fireEvent.click(screen.getByText("SIDEBAR_PLANS:5"));
    expect(window.location.pathname).toBe("/app");
    expect(mount()).toBe(second);
  });

  it("opening a plan from the list shows it on Today", () => {
    window.history.replaceState(null, "", "/app/plans");
    render(<App />);
    fireEvent.click(screen.getByText("OPEN_PLAN_7"));
    expect(window.location.pathname).toBe("/app");
    expect(visible("PLANNER:plan:7")).toBeVisible();
  });

  it("the calendar is a section of Plans: it takes the list's place, not a dialog over it", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    expect(window.location.pathname).toBe("/app/plans/calendar");
    expect(screen.getByRole("region", { name: "calendar stub" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The list stays mounted (hidden), like every screen.
    expect(screen.getByText("OPEN_PLAN_7")).not.toBeVisible();
  });

  it("a plan opened from the calendar shows on Today", () => {
    window.history.replaceState(null, "", "/app/plans/calendar");
    render(<App />);
    fireEvent.click(screen.getByText("CALENDAR_OPEN_9"));
    expect(window.location.pathname).toBe("/app");
    expect(visible("PLANNER:plan:9")).toBeVisible();
  });

  it("a calendar chip's meal reaches the planner, also when it already shows that plan", () => {
    window.history.replaceState(null, "", "/app/plans/calendar");
    render(<App />);
    fireEvent.click(screen.getByText("CALENDAR_CHIP_9"));
    expect(visible("PLANNER:plan:9")).toBeVisible();
    expect(screen.getByText("SPOT:9-2-1")).toBeInTheDocument();
    // The planner now holds plan 9: a second chip turns it, no remount.
    fireEvent.click(screen.getByText("SHOW_OPENED"));
    const mount = screen.getByText(/^MOUNT:/).textContent;
    act(() => navigate("calendar"));
    fireEvent.click(screen.getByText("CALENDAR_OPEN_9"));
    expect(screen.getByText("SPOT:none")).toBeInTheDocument();
    act(() => navigate("calendar"));
    fireEvent.click(screen.getByText("CALENDAR_CHIP_9"));
    expect(screen.getByText("SPOT:9-2-1")).toBeInTheDocument();
    expect(screen.getByText(/^MOUNT:/).textContent).toBe(mount);
    // Once the planner lets the plan go, the chip says nothing about the next
    // one Today opens, which may be the same plan.
    fireEvent.click(screen.getByText("LET_GO"));
    expect(screen.getByText("SPOT:none")).toBeInTheDocument();
    act(() => navigate("calendar"));
    fireEvent.click(screen.getByText("CALENDAR_CHIP_9"));
    // An open from a list lands on no meal.
    act(() => navigate("plans"));
    fireEvent.click(screen.getByText("OPEN_PLAN_7"));
    expect(screen.getByText("SPOT:none")).toBeInTheDocument();
    // A tap on Today with Today open turns to the day, not back to the chip's meal.
    act(() => navigate("calendar"));
    fireEvent.click(screen.getByText("CALENDAR_CHIP_9"));
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByText("SPOT:none")).toBeInTheDocument();
  });

  it("tells the planner which plan the user opened, also one it already shows", () => {
    render(<App />);
    fireEvent.click(screen.getByText("OPEN_PLAN_7"));
    fireEvent.click(screen.getByText("SHOW_OPENED"));
    const mount = screen.getByText(/^MOUNT:/).textContent;
    fireEvent.click(screen.getByText("OPEN_PLAN_7"));
    expect(mockAsks).toEqual([{ planId: null }, { planId: 7 }, { planId: 7 }]);
    expect(screen.getByText(/^MOUNT:/).textContent).toBe(mount);
  });

  it.each([["phone", true], ["desktop", false]])("a tap on Today asks the planner for the day's own plan, on Today too (%s)", (_, phone) => {
    setMobileViewport(phone);
    window.history.replaceState(null, "", "/app/plans");
    render(<App />);
    fireEvent.click(screen.getByText("OPEN_PLAN_7"));
    expect(window.location.pathname).toBe("/app");
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const todayButton = () => screen.getByRole("button", { name: "Today" });
    fireEvent.click(todayButton());
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    act(() => navigate("plans"));
    fireEvent.click(todayButton());
    expect(window.location.pathname).toBe("/app");
    // With Today open the tap also turns its day back, coming from elsewhere it does not.
    expect(mockAsks).toEqual([{ planId: null }, { planId: 7 }, { planId: null, again: true }, { planId: null, again: false }]);
    // The other ways between screens ask nothing: Back keeps the plan opened.
    act(() => navigate("plans"));
    act(() => navigate("today"));
    expect(mockAsks).toHaveLength(4);
  });

  it("a tap on Today reads the plan list again when it is not fresh", () => {
    const { rerender } = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(mockRefetchPlans).not.toHaveBeenCalled();
    mockPlansStale = true;
    rerender(<App />);
    act(() => navigate("plans"));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(mockRefetchPlans).toHaveBeenCalledTimes(1);
  });

  it("the cookbook is a section of Plans too: the list's place, not a dialog over it", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cookbook" }));
    expect(window.location.pathname).toBe("/app/plans/cookbook");
    expect(screen.getByRole("region", { name: "cookbook stub" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("OPEN_PLAN_7")).not.toBeVisible();
    expect(screen.queryByRole("region", { name: "calendar stub" })).not.toBeInTheDocument();
  });

  it("Back from the cookbook returns to the calendar it was opened from", async () => {
    window.history.replaceState(null, "", "/app/plans/calendar");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Cookbook" }));
    expect(screen.getByRole("region", { name: "cookbook stub" })).toBeVisible();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe("/app/plans/calendar"));
    expect(screen.queryByRole("region", { name: "cookbook stub" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "calendar stub" })).toBeVisible();
  });

  it("the cookbook opens from its URL", () => {
    window.history.replaceState(null, "", "/app/plans/cookbook");
    render(<App />);
    expect(screen.getByRole("region", { name: "cookbook stub" })).toBeVisible();
    expect(screen.getByText("OPEN_PLAN_7")).not.toBeVisible();
  });

  it("on a phone: five tabs at the bottom, Plans sections on top, account in the top bar", () => {
    setMobileViewport(true);
    render(<App />);
    const tabs = within(screen.getAllByRole("navigation", { name: "Main navigation" })[0]).getAllByRole("button");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Today", "Plans", "New", "Fridge", "Shopping"]);
    expect(tabs[0]).toHaveAttribute("aria-current", "page");

    fireEvent.click(tabs[1]);
    const sections = screen.getByRole("navigation", { name: "Plan sections" });
    // The nav clips its corners, so the focus ring goes inside each section.
    for (const button of within(sections).getAllByRole("button")) expect(button).toHaveClass(ui.focusInside);
    fireEvent.click(within(sections).getByRole("button", { name: "Cookbook" }));
    expect(window.location.pathname).toBe("/app/plans/cookbook");
    // Calendar and cookbook are sections of Plans: its tab stays lit.
    expect(tabs[1]).toHaveAttribute("aria-current", "page");

    fireEvent.click(screen.getByRole("button", { name: "Account and settings" }));
    expect(screen.getByText("SETTINGS")).toBeVisible();
  });

  it("a recipe opened on a phone is its own screen: the plan, without the tab and top bars", () => {
    setMobileViewport(true);
    window.history.replaceState(null, "", "/app/recipe");
    render(<App />);
    expect(visible("PLANNER:plan:none")).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Account and settings" })).not.toBeInTheDocument();
  });

  it("a fridge item on a phone is its own screen: the fridge, without the tab and top bars", () => {
    setMobileViewport(true);
    window.history.replaceState(null, "", "/app/fridge/item");
    render(<App />);
    expect(screen.getByText("FRIDGE")).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Account and settings" })).not.toBeInTheDocument();
  });

  it("a fridge item on a desktop keeps Fridge lit in the sidebar", () => {
    window.history.replaceState(null, "", "/app/fridge/item");
    render(<App />);
    expect(screen.getByText("FRIDGE")).toBeVisible();
    expect(screen.getByRole("button", { name: "Fridge" })).toHaveAttribute("aria-current", "page");
  });

  it("scan on a phone is its own screen: the fridge, without the tab and top bars", () => {
    setMobileViewport(true);
    window.history.replaceState(null, "", "/app/fridge/scan");
    render(<App />);
    expect(screen.getByText("FRIDGE")).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Account and settings" })).not.toBeInTheDocument();
  });

  it("scan on a desktop is full screen: no sidebar, and leaving it remounts nothing", () => {
    window.history.replaceState(null, "", "/app/fridge/scan");
    render(<App />);
    expect(screen.getByText("FRIDGE")).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).not.toBeInTheDocument();
    // The sidebar's Wordmark went with it, so the heading is for screen readers.
    expect(screen.getByRole("heading", { level: 1, name: /mealbot/i })).toHaveClass(ui.srOnly);
    // The sidebar's slot stays (empty), so <main> keeps its place in the tree.
    const planner = screen.getByText(/^PLANNER:/);
    act(() => navigate("fridge"));
    expect(screen.getByRole("navigation", { name: "Main navigation" })).toBeInTheDocument();
    expect(screen.getByText(/^PLANNER:/)).toBe(planner);
  });

  it("a recipe URL on a desktop is Today, lit in the sidebar", () => {
    window.history.replaceState(null, "", "/app/recipe");
    render(<App />);
    expect(visible("PLANNER:plan:none")).toBeVisible();
    expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "New meal" })).not.toHaveAttribute("aria-current");
  });

  it("a recipe the draft opened keeps New lit, not Today", () => {
    window.history.replaceState({ from: "new" }, "", "/app/recipe");
    render(<App />);
    expect(screen.getByRole("button", { name: "New meal" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Today" })).not.toHaveAttribute("aria-current");
  });

  it("logged out: the login, no tabs and no screens", () => {
    mockAuth = { userId: null, isAdmin: false, onboardingCompleted: true };
    render(<App />);
    expect(screen.getByText("AUTHBAR")).toBeVisible();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByText(/^PLANNER:/)).not.toBeInTheDocument();
  });

  it("has one top-level heading, logged in on either layout and logged out", () => {
    const { unmount } = render(<App />);
    expect(screen.getAllByRole("heading", { level: 1, name: /mealbot/i })).toHaveLength(1);
    unmount();
    setMobileViewport(true);
    const phone = render(<App />);
    expect(screen.getAllByRole("heading", { level: 1, name: /mealbot/i })).toHaveLength(1);
    phone.unmount();
    mockAuth = { userId: null, isAdmin: false, onboardingCompleted: true };
    render(<App />);
    expect(screen.getAllByRole("heading", { level: 1, name: /mealbot/i })).toHaveLength(1);
  });

  it.each([["desktop", false], ["phone", true]])("a click on Mealbot goes to Today (%s)", (_layout, phone) => {
    setMobileViewport(phone);
    window.history.replaceState(null, "", "/app/fridge");
    render(<App />);
    fireEvent.click(within(screen.getByRole("heading", { level: 1 })).getByRole("button", { name: "Mealbot" }));
    expect(window.location.pathname).toBe("/app");
    expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps every screen mounted when the window crosses the phone breakpoint", () => {
    // A phone rotated to landscape is a desktop layout. Only the navigation
    // may change: the same planner node means nothing below it remounted, so
    // a generation in flight or an open cook mode survives the turn.
    const { rerender } = render(<App />);
    const planner = screen.getByText(/^PLANNER:/);
    setMobileViewport(true);
    rerender(<App />);
    expect(screen.getByRole("navigation", { name: "Plan sections", hidden: true })).toBeInTheDocument();
    expect(screen.getByText(/^PLANNER:/)).toBe(planner);
    setMobileViewport(false);
    rerender(<App />);
    expect(screen.getByText(/^PLANNER:/)).toBe(planner);
  });

  it("Back from the calendar returns to the plan list it was opened from", async () => {
    window.history.replaceState(null, "", "/app/fridge");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "All plans" }));
    fireEvent.click(screen.getByRole("button", { name: "Calendar" }));
    expect(screen.getByRole("region", { name: "calendar stub" })).toBeVisible();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe("/app/plans"));
    expect(screen.queryByRole("region", { name: "calendar stub" })).not.toBeInTheDocument();
    expect(screen.getByText("OPEN_PLAN_7")).toBeVisible();
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe("/app/fridge"));
    expect(screen.getByText("FRIDGE")).toBeVisible();
  });

  it("a logout leaves the screen it happened on, so the next login opens on Today", () => {
    window.history.replaceState(null, "", "/app/settings");
    const { rerender } = render(<App />);
    expect(screen.getByText("SETTINGS")).toBeVisible();
    mockAuth = { userId: null, isAdmin: false, onboardingCompleted: true };
    rerender(<App />);
    expect(window.location.pathname).toBe("/app");
    mockAuth = { userId: 2, isAdmin: false, onboardingCompleted: true };
    rerender(<App />);
    expect(screen.getByText("PLANNER:plan:none")).toBeVisible();
  });

  it("a reload keeps the timers, and a logout takes them away", () => {
    const soup = () => screen.queryByRole("group", { name: "Timer for Tomato Soup" });
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByText("START_TIMER"));
    unmount();
    const { rerender } = render(<App />);
    expect(soup()).toBeInTheDocument();
    mockAuth = { userId: null, isAdmin: false, onboardingCompleted: true };
    rerender(<App />);
    expect(soup()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("a login keeps the screen a reload or a link opened on", () => {
    // null -> user is the profile resolving, not a session ending.
    window.history.replaceState(null, "", "/app/fridge");
    mockAuth = { userId: null, isAdmin: false, onboardingCompleted: true };
    const { rerender } = render(<App />);
    mockAuth = { userId: 1, isAdmin: false, onboardingCompleted: true };
    rerender(<App />);
    expect(window.location.pathname).toBe("/app/fridge");
    expect(screen.getByText("FRIDGE")).toBeVisible();
  });
});
