/**
 * App Review Guidelines 5.1.2(i) and 5.1.1(iv): in the phone apps an account learns that
 * Google and OpenAI get what it enters before any screen exists, and nothing goes there
 * without a yes. A no opens the rest of the app. The real App, AuthProvider and requests;
 * only the screens are stand-ins.
 */
import { runAs } from "../test/shellBridge";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateRecipe, scanReceipt, submitFeedback } from "../api";
import App from "../App";
import { getI18n } from "../i18n";
import { AI_ASK_VERSION } from "../legal";
import { navigate } from "../navigation/view";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { createTestQueryClient, setMobileViewport } from "../test/test-utils";

vi.mock("../feedback/FeedbackWidget", () => ({ FeedbackWidget: () => <button>FEEDBACK</button> }));
vi.mock("./Fridge", () => ({ Fridge: () => <button>SCAN</button> }));
vi.mock("./MealPlanner", async () => {
  const { useGeneratePlan, useRegeneratePlan } = await import("../hooks/useServerState");
  const request = {} as never;
  return {
    MealPlanner: () => {
      const plan = useGeneratePlan();
      const again = useRegeneratePlan();
      return (
        <>
          <button onClick={() => plan.mutate({ userId: 1, days: 3, request })}>GENERATE</button>
          <button onClick={() => again.mutate({ planId: 7, request })}>REGENERATE</button>
          <p>{plan.error?.message ?? again.error?.message}</p>
        </>
      );
    },
  };
});
vi.mock("./PlanCatalog", () => ({ PlanCatalog: () => null }));

const PROFILE = {
  id: 1,
  email: "cook@example.com",
  onboarding_completed: false,
  is_demo: false,
  is_admin: false,
  subscription_status: "none",
  email_verified: true,
  health_consent: false,
};
const KEY = "mealbot_ai_yes";
const fetchMock = vi.fn();

/** A launch of the app (or of the page): what is in the phone's storage decides who is signed in. */
async function launch() {
  cleanup();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <App />
    </QueryClientProvider>,
  );
  await act(async () => {});
}

const signedInAs = (id: number) => localStorage.setItem("mealbot_user_id", String(id));
const question = () => screen.queryByRole("heading", { name: getI18n().t("aiAsk.title") });
/** What left the phone, apart from reading. */
const sent = () =>
  fetchMock.mock.calls.filter(([, init]) => (init?.method ?? "GET") !== "GET").map(([url]) => String(url));
const press = async (key: "aiAsk.agree" | "aiAsk.later") => {
  fireEvent.click(screen.getByRole("button", { name: getI18n().t(key) }));
  await act(async () => {});
};

beforeEach(() => {
  runAs("app");
  setMobileViewport(true);
  signedInAs(1);
  fetchMock.mockReset().mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    const id = Number(localStorage.getItem("mealbot_user_id"));
    if (url.endsWith("/users")) return Response.json({ ...PROFILE, id });
    if (url.endsWith("/auth/demo")) return Response.json({ ...PROFILE, id: 9, is_demo: true });
    if (url.endsWith("/auth/logout")) return Response.json({});
    if (url.endsWith("/config")) return Response.json({ demo_mode: true, registration_enabled: true });
    return Response.json({ detail: "not in this test" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE });
  navigate("today", { replace: true });
});

describe("the question before any AI", () => {
  it("is never shown in a browser, and nothing is stored there", async () => {
    runAs("web");
    await launch();
    expect(question()).toBeNull();
    expect(screen.getByText("GENERATE")).toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each(["app", "old app"] as const)("stands in the %s in place of every screen", async (shell) => {
    runAs(shell);
    window.history.replaceState(null, "", "/app/scan");
    await launch();

    const main = screen.getByRole("main");
    expect(main).toHaveTextContent(/Google.*OpenAI.*photos.*fridge.*shopping list.*feedback.*never add your name or email/);
    // The whole page, not only the question: no screen, no bar, no feedback bubble.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Agree and continue", "Not now"]);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/privacy"]);
    expect(screen.queryByRole("navigation")).toBeNull();
    // Read out first.
    await waitFor(() => expect(question()).toHaveFocus());

    // No way round it: not another address, not Escape.
    act(() => navigate("new"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(question()).toBeInTheDocument();
    expect(screen.queryByText("GENERATE")).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("does not come up for somebody who is signed out", async () => {
    localStorage.removeItem("mealbot_user_id");
    await launch();
    expect(question()).toBeNull();
    expect(screen.getByRole("button", { name: "I already have an account" })).toBeInTheDocument();
  });

  it("does not come up in a demo, where nothing reaches an AI", async () => {
    localStorage.removeItem("mealbot_user_id");
    await launch();
    fireEvent.click(screen.getByRole("button", { name: "Try Demo" }));
    fireEvent.click(await screen.findByText("GENERATE"));
    await waitFor(() => expect(sent().at(-1)).toContain("/plan?days=3"));
    expect(question()).toBeNull();
  });

  it("a yes opens the screen that was asked for and survives a reload", async () => {
    window.history.replaceState(null, "", "/app/fridge");
    await launch();
    await press("aiAsk.agree");
    expect(question()).toBeNull();
    expect(screen.getByText("SCAN")).toBeVisible();

    await launch();
    expect(question()).toBeNull();
    expect(screen.getByText("SCAN")).toBeVisible();
  });

  it("asks another account for itself", async () => {
    await launch();
    await press("aiAsk.agree");
    signedInAs(12);
    await launch();
    expect(question()).toBeInTheDocument();
  });

  it("asks again when the text has changed", async () => {
    localStorage.setItem(KEY, "1 2020-01-01");
    await launch();
    expect(question()).toBeInTheDocument();
    await press("aiAsk.agree");
    expect(localStorage.getItem(KEY)).toBe(`1 ${AI_ASK_VERSION}`);
  });

  it("a not now opens the app, for the next launches too", async () => {
    await launch();
    await press("aiAsk.later");
    expect(question()).toBeNull();
    expect(screen.getByText("GENERATE")).toBeVisible();

    await launch();
    expect(question()).toBeNull();
    expect(screen.getByText("GENERATE")).toBeVisible();
  });

  describe("after a not now", () => {
    beforeEach(async () => {
      localStorage.setItem(KEY, `1 ${AI_ASK_VERSION} later`);
      await launch();
    });

    it("comes back over the screen before a plan is sent, and a no sends nothing", async () => {
      const button = screen.getByText("GENERATE");
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(question()).toHaveFocus());
      expect(screen.getByRole("dialog", { name: getI18n().t("aiAsk.title") })).toBeInTheDocument();
      expect(button).toBeInTheDocument();
      expect(sent()).toEqual([]);

      await press("aiAsk.later");
      expect(await screen.findByText(getI18n().t("aiAsk.declined"))).toBeInTheDocument();
      expect(question()).toBeNull();
      expect(button).toHaveFocus();
      expect(sent()).toEqual([]);
    });

    it("a yes there sends it, and nothing asks again", async () => {
      fireEvent.click(screen.getByText("GENERATE"));
      await waitFor(() => expect(question()).toBeInTheDocument());
      await press("aiAsk.agree");
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]).toContain("/plan?days=3");

      fireEvent.click(screen.getByText("REGENERATE"));
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect(sent()[1]).toContain("/plan/7/regenerate");
      expect(question()).toBeNull();
    });

    it("Escape is a no", async () => {
      fireEvent.click(screen.getByText("REGENERATE"));
      await waitFor(() => expect(question()).toBeInTheDocument());
      fireEvent.keyDown(window, { key: "Escape" });
      expect(await screen.findByText(getI18n().t("aiAsk.declined"))).toBeInTheDocument();
      expect(sent()).toEqual([]);
    });

    const copy = { fallback: "failed", rateLimited: "slow down" };
    it.each([
      ["a recipe", () => generateRecipe({} as never)],
      ["a scan", () => scanReceipt(new File(["x"], "r.jpg"), "receipt" as never, copy as never)],
      ["feedback", () => submitFeedback({} as never)],
    ])("asks before %s", async (_, send) => {
      let failed = "";
      await act(async () => void send().catch((e: Error) => (failed = e.message)));
      expect(question()).toBeInTheDocument();
      await press("aiAsk.later");
      expect(failed).toBe(getI18n().t("aiAsk.declined"));
      expect(sent()).toEqual([]);
    });

    it("a sign-out with the question open lets the request go, unsent", async () => {
      let failed = "";
      await act(async () => void generateRecipe({} as never).catch((e: Error) => (failed = e.message)));
      act(() => void window.dispatchEvent(new Event("mealbot:logout")));
      await waitFor(() => expect(failed).toBe(getI18n().t("aiAsk.declined")));
    });
  });

  // As the screen says, and the privacy policy: what we store on the device "is cleared when you sign out".
  it("a sign-out takes the yes back", async () => {
    await launch();
    await press("aiAsk.agree");
    act(() => void window.dispatchEvent(new Event("mealbot:logout")));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("a phone that stores nothing lets the person in and asks at the next launch", async () => {
    const refuse = (name: "getItem" | "setItem") => {
      const real = localStorage[name].bind(localStorage) as (key: string, value?: string) => string | null;
      vi.spyOn(localStorage, name).mockImplementation((key: string, value?: string) => {
        if (key === KEY) throw new DOMException("no", "QuotaExceededError");
        return real(key, value);
      });
    };
    refuse("getItem");
    refuse("setItem");
    await launch();
    await press("aiAsk.agree");
    expect(screen.getByText("GENERATE")).toBeInTheDocument();

    await launch();
    expect(question()).toBeInTheDocument();
  });

  it("is all Czech in Czech, the privacy policy included", async () => {
    useLocaleStore.setState({ locale: "cs" });
    await launch();
    const main = screen.getByRole("main");
    expect(untranslatedEnglishIn(main)).toEqual([]);
    expect(within(main).getByRole("link")).toHaveAttribute("href", "/cs/privacy");
  });
});
