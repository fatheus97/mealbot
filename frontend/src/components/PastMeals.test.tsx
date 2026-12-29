import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as AuthCtx from "../contexts/AuthContext";
import { DEFAULT_LOCALE, useLocaleStore } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import type { AuthState, PastMeal } from "../types";
import { PastMeals } from "./PastMeals";

vi.mock("../api", () => ({ authFetch: vi.fn() }));
import { authFetch } from "../api";

const SOUP: PastMeal = { meal_entry_id: 11, day: "2026-12-25", name: "Carrot Soup", meal_type: "soup" };
const STEW: PastMeal = { meal_entry_id: 12, day: "2026-12-26", name: "Beef Stew", meal_type: "hot_dinner" };

let past: PastMeal[] = [];
let refuse = false;
const cooked: number[][] = [];

const reply = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response;

beforeEach(() => {
  localStorage.clear();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  vi.spyOn(AuthCtx, "useAuth").mockReturnValue({ userId: 1 } as unknown as AuthState);
  past = [SOUP, STEW];
  refuse = false;
  cooked.length = 0;
  vi.mocked(authFetch).mockImplementation(async (url, opts) => {
    if (url === "/plan/past-meals") return reply(past);
    if (url === "/plan/past-meals/cook") {
      if (refuse) return reply({}, 500);
      const ids = (JSON.parse(String(opts?.body)) as { meal_entry_ids: number[] }).meal_entry_ids;
      cooked.push(ids);
      past = past.filter((m) => !ids.includes(m.meal_entry_id));
      return reply(past);
    }
    return reply({ items: [], ticked: [] });
  });
});

afterEach(() => vi.restoreAllMocks());

function Harness() {
  const scan = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button" ref={scan}>Scan</button>
      <PastMeals focusAfter={scan} />
    </>
  );
}

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { user: userEvent.setup(), ...render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>) };
}

const NOTICE = /2 meals from past days aren't marked as cooked/;

describe("PastMeals", () => {
  it("marks the ticked meals as cooked, and does not ask about the others again", async () => {
    const { user, unmount } = show();
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Go through them" }));

    const dialog = screen.getByRole("dialog", { name: "Which of these did you cook?" });
    const boxes = within(dialog).getAllByRole("checkbox");
    boxes.forEach((box) => expect(box).toBeChecked());
    expect(within(dialog).getByText(/^Fri Dec 25 · Soup$/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: /Beef Stew/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cooked).toEqual([[11]]);
    // The stew is still not cooked, and was answered.
    expect(screen.queryByText(/from past days/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Scan" })).toHaveFocus());

    unmount();
    show();
    await waitFor(() => expect(vi.mocked(authFetch).mock.calls.filter(([url]) => url === "/plan/past-meals").length).toBeGreaterThan(1));
    expect(screen.queryByText(/from past days/)).toBeNull();
  });

  it("asks about a new one after the others were answered", async () => {
    localStorage.setItem("mealbot_past_meals_not_cooked", "[11]");
    show();
    expect(await screen.findByText(/^1 meal from past days isn't marked as cooked/)).toBeInTheDocument();
  });

  it("sends nothing when none was cooked", async () => {
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: "Go through them" }));
    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByText(/from past days/)).toBeNull());
    expect(cooked).toEqual([]);
  });

  it("changes nothing on Cancel, and keeps the answers when the save fails", async () => {
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: "Go through them" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(NOTICE)).toBeInTheDocument();

    refuse = true;
    await user.click(screen.getByRole("button", { name: "Go through them" }));
    await user.click(screen.getByRole("checkbox", { name: /Beef Stew/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saving failed. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Beef Stew/ })).not.toBeChecked();
    expect(localStorage.getItem("mealbot_past_meals_not_cooked")).toBeNull();
  });

  it("says nothing when every past meal is marked", async () => {
    past = [];
    show();
    await waitFor(() => expect(authFetch).toHaveBeenCalled());
    expect(screen.queryByText(/from past days/)).toBeNull();
  });

  it("leaves no untranslated English in Czech", async () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    past = [{ ...SOUP, name: "Mrkvová polévka" }, { ...STEW, name: "Hovězí guláš" }];
    const { user } = show();
    await user.click(await screen.findByRole("button", { name: "Projít" }));
    expect(screen.getByText(/^U 2 jídel/)).toBeInTheDocument();
    expect(untranslatedEnglishIn(screen.getByRole("dialog"))).toEqual([]);
  });
});
