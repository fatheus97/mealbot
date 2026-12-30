import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/test-utils";
import { FoodNamesPanel } from "./FoodNamesPanel";
import * as api from "../../api";
import type { FoodNameRow } from "../../types";

vi.mock("../../api", () => ({
  // AuthProvider calls authFetch("/config") on mount.
  authFetch: vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })),
  fetchFoodNames: vi.fn(),
  decideFoodName: vi.fn(),
}));

const row = (over: Partial<FoodNameRow>): FoodNameRow => ({
  lang: "cs", name: "kozí rohy", shelf: "kozí rohy", seen: 3, good: 0, bad: 0, ...over,
});
const doubted = row({ name: "grana padano", shelf: "tvrdý sýr", seen: 0, good: 1, bad: 2 });
const list = (rows: FoodNameRow[], total = rows.length) => vi.mocked(api.fetchFoodNames).mockResolvedValue({ rows, total });
const item = async (name: string) => (await screen.findByText(name)).closest("li")!;

describe("FoodNamesPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.decideFoodName).mockResolvedValue(undefined);
  });

  it("says what is known of a name and proposes what the fridge calls it now", async () => {
    list([doubted, row({})], 140);
    renderWithProviders(<FoodNamesPanel />);
    const first = await item("grana padano");
    expect(within(first).getByText("Czech · 2 said wrong · 1 said right")).toBeInTheDocument();
    expect(within(first).getByRole("textbox", { name: "In the fridge: grana padano" })).toHaveValue("tvrdý sýr");
    expect(within(await item("kozí rohy")).getByText("Czech · scanned 3×")).toBeInTheDocument();
    expect(screen.getByText("2 of 140 waiting")).toBeInTheDocument();
  });

  it("saves with Enter, takes the row off and goes on to the next", async () => {
    list([doubted, row({})]);
    const user = userEvent.setup();
    renderWithProviders(<FoodNamesPanel />);
    const field = within(await item("grana padano")).getByRole("textbox");
    await user.clear(field);
    await user.type(field, "parmazán{Enter}");
    expect(api.decideFoodName).toHaveBeenCalledWith("cs", "grana padano", "parmazán");
    await waitFor(() => expect(screen.queryByText("grana padano")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "In the fridge: kozí rohy" })).toHaveFocus();
    expect(screen.getByText("1 waiting")).toBeInTheDocument();
    expect(api.fetchFoodNames).toHaveBeenCalledTimes(1);
  });

  it("marks a word that is no food, and loads more when the page is done", async () => {
    list([row({})], 5);
    const user = userEvent.setup();
    renderWithProviders(<FoodNamesPanel />);
    await item("kozí rohy");
    list([doubted], 4);
    await user.click(screen.getByRole("button", { name: "Not food" }));
    expect(api.decideFoodName).toHaveBeenCalledWith("cs", "kozí rohy", null);
    expect(await screen.findByText("grana padano")).toBeInTheDocument();
  });

  it("keeps the row and says why when the server refuses", async () => {
    list([row({})]);
    vi.mocked(api.decideFoodName).mockRejectedValue(new Error('"x" says nothing of: Milk.'));
    const user = userEvent.setup();
    renderWithProviders(<FoodNamesPanel />);
    await item("kozí rohy");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("says nothing of: Milk");
    expect(screen.getByRole("textbox")).toHaveValue("kozí rohy");
  });

  it("does not save an empty name, and says so when nothing waits", async () => {
    list([row({})]);
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<FoodNamesPanel />);
    await user.clear(within(await item("kozí rohy")).getByRole("textbox"));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    unmount();
    list([]);
    renderWithProviders(<FoodNamesPanel />);
    expect(await screen.findByText("Nothing waits for you.")).toBeInTheDocument();
  });
});
