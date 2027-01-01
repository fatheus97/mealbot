import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import userEvent from "@testing-library/user-event";
import { FridgeItemEditor } from "./FridgeItemEditor";
import { lookupKeepTime } from "../api";
import type { FoodLookup } from "../types";
import { addDaysISO, todayISO } from "../utils/planDates";
import { useLocaleStore, DEFAULT_LOCALE } from "../store/useLocaleStore";
import { untranslatedEnglishIn } from "../test/i18nAssertions";
import { setMobileViewport } from "../test/test-utils";
import ui from "../theme/ui.module.css";
import styles from "./FridgeItemEditor.module.css";

vi.mock("../api", () => ({ lookupKeepTime: vi.fn() }));
const mockedLookup = vi.mocked(lookupKeepTime);

const defaultValues = {
  name: "", quantity_grams: 100, expiration_date: null, need_to_use: false, date_kind: null,
  unit: "g" as const, piece_grams: null,
};

// "Date from the pack?" is three radios; these read and set it by its labels.
const KIND_NAMES = { "": "No", use_by: 'Yes, "use by"', best_before: 'Yes, "best before"' } as const;
const picked = () =>
  (within(screen.getByRole("group", { name: "Date from the pack?" })).getAllByRole("radio") as HTMLInputElement[])
    .find((r) => r.checked)?.value;
const pickKind = (user: ReturnType<typeof userEvent.setup>, kind: string) =>
  user.click(screen.getByRole("radio", { name: KIND_NAMES[kind as keyof typeof KIND_NAMES] }));

// Every test starts with a table that knows nothing.
beforeEach(() => {
  mockedLookup.mockReset();
  mockedLookup.mockResolvedValue({ keeps: null });
});

describe("FridgeItemEditor", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it("leaves no untranslated English when switched to Czech, in both modes", () => {
    // BOTH modes: the title is a ternary, so one render only ever proves one
    // branch — the shape that shipped English twice in earlier slices.
    useLocaleStore.setState({ locale: "cs", explicit: true });
    for (const mode of ["add", "edit"] as const) {
      const { container, unmount } = render(
        <FridgeItemEditor mode={mode} initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
      );
      expect(untranslatedEnglishIn(container)).toEqual([]);
      unmount();
    }
  });

  it('renders "Add ingredient" title in add mode', () => {
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByText("Add ingredient")).toBeInTheDocument();
  });

  it('renders "Edit ingredient" title in edit mode', () => {
    render(
      <FridgeItemEditor mode="edit" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByText("Edit ingredient")).toBeInTheDocument();
  });

  it("pre-fills values in edit mode", () => {
    render(
      <FridgeItemEditor
        mode="edit"
        initialValues={{ name: "Eggs", quantity_grams: 200, expiration_date: "2026-04-01", need_to_use: true, date_kind: null, unit: "g", piece_grams: null }}
        onOk={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByDisplayValue("Eggs")).toBeInTheDocument();
    expect(screen.getByDisplayValue("200")).toBeInTheDocument();
    expect(screen.getByDisplayValue("2026-04-01")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Need to use" })).toBeChecked();
  });

  it("calls onOk with form values", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );

    await user.type(screen.getByPlaceholderText(/chicken breast/i), "Milk");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onOk).toHaveBeenCalledWith({
      name: "Milk",
      quantity_grams: 100,
      expiration_date: null,
      need_to_use: false,
      date_kind: null,
      unit: "g",
      piece_grams: null,
    });
  });

  it("calls onCancel from the back arrow", async () => {
    const onCancel = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={onCancel} />,
    );

    await user.click(screen.getByRole("button", { name: "Back to the fridge" }));
    expect(onCancel).toHaveBeenCalled();
  });

  it("shows validation error when name is empty", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText("Name is required")).toBeInTheDocument();
    expect(onOk).not.toHaveBeenCalled();
  });

  it("backspacing the quantity field leaves it empty (no auto-zero)", async () => {
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );

    const qty = screen.getByDisplayValue("100") as HTMLInputElement;
    await user.click(qty);
    await user.keyboard("{Backspace}{Backspace}{Backspace}");

    expect(qty.value).toBe("");
  });

  it("blocks submit and shows error when quantity is empty", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );

    await user.type(screen.getByPlaceholderText(/chicken breast/i), "Milk");
    await user.clear(screen.getByDisplayValue("100"));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText(/quantity greater than 0/i)).toBeInTheDocument();
    expect(onOk).not.toHaveBeenCalled();
  });

  it("blocks submit and shows error when quantity is zero", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );

    const qty = screen.getByDisplayValue("100") as HTMLInputElement;
    await user.type(screen.getByPlaceholderText(/chicken breast/i), "Milk");
    await user.clear(qty);
    await user.type(qty, "0");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText(/quantity greater than 0/i)).toBeInTheDocument();
    expect(onOk).not.toHaveBeenCalled();
  });

  it("accepts decimal quantities and forwards them as numbers", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );

    const qty = screen.getByDisplayValue("100") as HTMLInputElement;
    await user.type(screen.getByPlaceholderText(/chicken breast/i), "Yeast");
    await user.clear(qty);
    await user.type(qty, "12,5"); // the comma of a Czech keypad
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onOk).toHaveBeenCalledWith({
      name: "Yeast",
      quantity_grams: 12.5,
      expiration_date: null,
      need_to_use: false,
      date_kind: null,
      unit: "g",
      piece_grams: null,
    });
  });

  it("starts a new item with no amount, and asks for one before it saves", async () => {
    const onOk = vi.fn();
    render(<FridgeItemEditor mode="add" initialValues={{ ...defaultValues, quantity_grams: 0 }} onOk={onOk} onCancel={vi.fn()} />);
    const amount = screen.getByRole("textbox", { name: "Quantity" });
    expect(amount).toHaveValue("");
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "rice");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(amount).toHaveAttribute("aria-invalid", "true");
    expect(onOk).not.toHaveBeenCalled();
    await userEvent.type(amount, "500");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ name: "rice", quantity_grams: 500 }));
  });

  it("says under the need-to-use switch that New meal puts the item first (B6)", () => {
    render(
      <FridgeItemEditor mode="edit" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByRole("switch", { name: "Need to use" })).toHaveAccessibleDescription(
      "When you make your next meal, it joins the ingredients to use up.",
    );
  });

  it("hides the need-to-use switch when needToUseEnabled is false", () => {
    render(
      <FridgeItemEditor
        mode="edit"
        initialValues={{ name: "Eggs", quantity_grams: 200, expiration_date: null, need_to_use: true, date_kind: null, unit: "g", piece_grams: null }}
        onOk={vi.fn()}
        onCancel={vi.fn()}
        needToUseEnabled={false}
      />,
    );
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("submits the stored need_to_use unchanged when the switch is hidden", async () => {
    // The field is invisible, not cleared — a disabled preference masks the
    // signal server-side; it never mutates what's actually stored, so
    // re-enabling the preference restores it.
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor
        mode="edit"
        initialValues={{ name: "Eggs", quantity_grams: 200, expiration_date: null, need_to_use: true, date_kind: null, unit: "g", piece_grams: null }}
        onOk={onOk}
        onCancel={vi.fn()}
        needToUseEnabled={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onOk).toHaveBeenCalledWith({
      name: "Eggs",
      quantity_grams: 200,
      expiration_date: null,
      need_to_use: true,
      date_kind: null,
      unit: "g",
      piece_grams: null,
    });
  });

  it("rejects non-numeric input at the keystroke level", async () => {
    const user = userEvent.setup();
    render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );

    const qty = screen.getByDisplayValue("100") as HTMLInputElement;
    await user.click(qty);
    await user.keyboard("abc");

    expect(qty.value).toBe("100");
  });
});

describe("FridgeItemEditor date kind", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  const dateInput = (container: HTMLElement) =>
    container.querySelector('input[type="date"]') as HTMLInputElement;
  const estimated = {
    name: "Carrot", quantity_grams: 300, expiration_date: "2026-12-01",
    need_to_use: false, date_kind: "estimated_ai" as const, unit: "g" as const, piece_grams: null,
  };

  it("asks on an edit only once there is a date", () => {
    render(<FridgeItemEditor mode="edit" initialValues={{ ...defaultValues, name: "Rice" }} onOk={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "Date from the pack?" })).not.toBeInTheDocument();
  });

  it("asks on an add right away, and saves the kind picked from the pack", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );
    // The answer decides whether the table may suggest a date, so it comes first.
    expect(picked()).toBe("");
    await user.type(screen.getByPlaceholderText(/chicken breast/i), "Pasta");
    fireEvent.change(dateInput(container), { target: { value: "2027-03-01" } });
    expect(picked()).toBe("");
    await pickKind(user, "best_before");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(
      expect.objectContaining({ expiration_date: "2027-03-01", date_kind: "best_before" }),
    );
  });

  it("keeps an estimate while its date is untouched", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="edit" initialValues={estimated} onOk={onOk} onCancel={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ date_kind: "estimated_ai" }));
  });

  it("drops an estimate when the item is renamed, and keeps a pack kind", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(<FridgeItemEditor mode="edit" initialValues={estimated} onOk={onOk} onCancel={vi.fn()} />);
    await user.type(screen.getByDisplayValue("Carrot"), "s");
    await user.click(screen.getByRole("button", { name: "Save" }));
    // The estimate was made for "Carrot", so it says nothing about "Carrots".
    expect(onOk).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: "Carrots", expiration_date: "2026-12-01", date_kind: null }),
    );
    unmount();
    render(<FridgeItemEditor mode="edit" initialValues={{ ...estimated, date_kind: "use_by" }} onOk={onOk} onCancel={vi.fn()} />);
    await user.type(screen.getByDisplayValue("Carrot"), "s");
    await user.click(screen.getByRole("button", { name: "Save" }));
    // The pack's kind is about the pack, whatever the name.
    expect(onOk).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Carrots", date_kind: "use_by" }));
  });

  it("makes a retyped date unknown unless the pack names its kind", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <FridgeItemEditor mode="edit" initialValues={estimated} onOk={onOk} onCancel={vi.fn()} />,
    );
    fireEvent.change(dateInput(container), { target: { value: "2026-12-05" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(
      expect.objectContaining({ expiration_date: "2026-12-05", date_kind: null }),
    );
  });

  it("shows a pack kind and drops it when the user says No", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(
      <FridgeItemEditor
        mode="edit"
        initialValues={{ ...estimated, date_kind: "use_by" }}
        onOk={onOk}
        onCancel={vi.fn()}
      />,
    );
    expect(picked()).toBe("use_by");
    await pickKind(user, "");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ date_kind: null }));
  });

  it("saves no kind without a date", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <FridgeItemEditor
        mode="edit"
        initialValues={{ ...estimated, date_kind: "best_before" }}
        onOk={onOk}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(dateInput(container), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(
      expect.objectContaining({ expiration_date: null, date_kind: null }),
    );
  });

  it("leaves no untranslated English in the picker in Czech", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { container } = render(
      <FridgeItemEditor mode="edit" initialValues={estimated} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(container.querySelector('input[type="radio"]')).not.toBeNull();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe("FridgeItemEditor table suggestion", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  const chicken = { low: 4, high: 9, unit: "Days" as const, low_days: 4 };
  const dateInput = (container: HTMLElement) =>
    container.querySelector('input[type="date"]') as HTMLInputElement;
  const ok = () => screen.getByRole("button", { name: "Save" });

  /** An add with `name` typed and the table's answer shown. */
  async function addWithSuggestion(name = "Chicken breast") {
    mockedLookup.mockResolvedValue({ keeps: chicken });
    const onOk = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />,
    );
    await user.type(screen.getByPlaceholderText(/chicken breast/i), name);
    await waitFor(() => expect(dateInput(container)).toHaveValue(addDaysISO(todayISO(), 4)));
    return { onOk, user, container };
  }

  it("suggests today plus the short end, names its source and saves it as a table estimate", async () => {
    const { onOk, user } = await addWithSuggestion();
    // Looked up once, after the typing stopped, with the whole name.
    expect(mockedLookup).toHaveBeenCalledTimes(1);
    expect(mockedLookup).toHaveBeenCalledWith("Chicken breast", expect.any(AbortSignal));
    expect(screen.getByText("Usually keeps 4 to 9 days in a fridge, based on USDA FoodKeeper (US).")).toBeInTheDocument();
    await user.click(ok());
    expect(onOk).toHaveBeenCalledWith(
      expect.objectContaining({ expiration_date: addDaysISO(todayISO(), 4), date_kind: "estimated_table" }),
    );
  });

  it.each(["use_by", "best_before"])("drops the suggestion when the pack says %s (design check 2)", async (kind) => {
    const { onOk, user, container } = await addWithSuggestion();
    await pickKind(user, kind);
    expect(dateInput(container)).toHaveValue("");
    expect(screen.queryByText(/USDA FoodKeeper/)).not.toBeInTheDocument();
    // The emptied field says why, and what goes in it.
    expect(screen.getByText("Type the date printed on the pack.")).toBeInTheDocument();
    await user.click(ok());
    // A table date never stands under a pack kind: no date, so no kind.
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ expiration_date: null, date_kind: null }));
  });

  it("takes the pack's date once the user types it under a pack kind", async () => {
    const { onOk, user, container } = await addWithSuggestion();
    await pickKind(user, "use_by");
    fireEvent.change(dateInput(container), { target: { value: "2027-01-02" } });
    // The date is there now, so the line asking for it goes.
    expect(screen.queryByText("Type the date printed on the pack.")).not.toBeInTheDocument();
    await user.click(ok());
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ expiration_date: "2027-01-02", date_kind: "use_by" }));
  });

  it("ends the suggestion for good once the user touches the date", async () => {
    const { onOk, user, container } = await addWithSuggestion();
    fireEvent.change(dateInput(container), { target: { value: "" } });
    // Cleared on purpose: no new suggestion, even after a lookup would have answered.
    await user.type(screen.getByPlaceholderText(/chicken breast/i), "s");
    await new Promise((r) => setTimeout(r, 600));
    expect(dateInput(container)).toHaveValue("");
    await user.click(ok());
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ expiration_date: null, date_kind: null }));
  });

  it("makes a date typed over the suggestion unknown", async () => {
    const { onOk, user, container } = await addWithSuggestion();
    fireEvent.change(dateInput(container), { target: { value: "2099-01-02" } });
    expect(screen.queryByText(/USDA FoodKeeper/)).not.toBeInTheDocument();
    await user.click(ok());
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ expiration_date: "2099-01-02", date_kind: null }));
  });

  it("never saves an answer for an earlier name", async () => {
    const { onOk, user, container } = await addWithSuggestion("Chicken");
    // Typing on: the shown answer was for "Chicken", so it goes at once.
    await user.type(screen.getByPlaceholderText(/chicken breast/i), " nuggets");
    expect(dateInput(container)).toHaveValue("");
    mockedLookup.mockResolvedValue({ keeps: null });
    await user.click(ok());
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ name: "Chicken nuggets", expiration_date: null, date_kind: null }));
  });

  it("suggests nothing for a name the table lacks, or when the lookup fails", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    await user.type(screen.getByPlaceholderText(/chicken breast/i), "Mystery");
    await waitFor(() => expect(mockedLookup).toHaveBeenCalled());
    mockedLookup.mockRejectedValue(new Error("down"));
    await user.type(screen.getByPlaceholderText(/chicken breast/i), " box");
    await waitFor(() => expect(mockedLookup).toHaveBeenCalledTimes(2));
    expect(dateInput(container)).toHaveValue("");
  });

  it("never looks up on an edit", async () => {
    render(
      <FridgeItemEditor mode="edit" initialValues={{ ...defaultValues, name: "Chicken breast" }} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    await new Promise((r) => setTimeout(r, 600));
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  it.each([
    ["en", { low: 2, high: 2, unit: "Weeks" as const, low_days: 14 }, "Usually keeps 2 weeks in a fridge, based on USDA FoodKeeper (US)."],
    ["en", { low: 2, high: 3, unit: "Weeks" as const, low_days: 14 }, "Usually keeps 2 to 3 weeks in a fridge, based on USDA FoodKeeper (US)."],
    ["cs", { low: 1, high: 2, unit: "Days" as const, low_days: 1 }, "V lednici obvykle vydrží 1 až 2 dny, podle USDA FoodKeeper (USA)."],
    ["cs", { low: 7, high: 10, unit: "Days" as const, low_days: 7 }, "V lednici obvykle vydrží 7 až 10 dní, podle USDA FoodKeeper (USA)."],
    ["cs", { low: 1, high: 1, unit: "Weeks" as const, low_days: 7 }, "V lednici obvykle vydrží 1 týden, podle USDA FoodKeeper (USA)."],
    ["cs", { low: 4, high: 6, unit: "Weeks" as const, low_days: 28 }, "V lednici obvykle vydrží 4 až 6 týdnů, podle USDA FoodKeeper (USA)."],
  ])("words the source line in %s for %o", async (locale, keeps, line) => {
    useLocaleStore.setState({ locale: locale as "en" | "cs", explicit: true });
    mockedLookup.mockResolvedValue({ keeps });
    const user = userEvent.setup();
    const { container } = render(
      <FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />,
    );
    await user.type(screen.getByRole("textbox", { name: locale === "cs" ? /název/i : /name/i }), "x");
    await waitFor(() => expect(screen.getByText(line)).toBeInTheDocument());
    expect(dateInput(container)).toHaveValue(addDaysISO(todayISO(), keeps.low_days));
    if (locale === "cs") expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe("FridgeItemEditor in the new look", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    setMobileViewport(false);
  });
  afterEach(() => setMobileViewport(false));

  // jsdom applies no module CSS, so a rule is read from the sheet itself.
  const sheet = readFileSync(resolve(process.cwd(), "src/components/FridgeItemEditor.module.css"), "utf-8");
  const moduleRule = (selector: string) => {
    const at = sheet.indexOf(`${selector} {`);
    return at < 0 ? "" : sheet.slice(at, sheet.indexOf("}", at));
  };
  const estimated = {
    name: "Carrot", quantity_grams: 300, expiration_date: "2026-12-01",
    need_to_use: false, date_kind: "estimated_ai" as const, unit: "g" as const, piece_grams: null,
  };

  it("is its own screen: a back arrow and the title in a bar, the pack it is over the form", () => {
    const onCancel = vi.fn();
    render(
      <FridgeItemEditor mode="edit" initialValues={estimated} context="Carrot · batch 2 of 2" onOk={vi.fn()} onCancel={onCancel} />,
    );
    const screenEl = screen.getByRole("region", { name: "Edit ingredient" });
    expect(screenEl).toHaveClass(styles.screen);
    const back = screen.getByRole("button", { name: "Back to the fridge" });
    expect(back).toHaveClass(ui.iconButton);
    expect(back.parentElement).toHaveClass(ui.subBar);
    expect(screen.getByRole("heading", { name: "Edit ingredient" })).toHaveClass(ui.subTitle);
    expect(screen.getByText("Carrot · batch 2 of 2")).toHaveClass(ui.eyebrow);
    // Each field keeps its label as its name, in the board's label style.
    for (const label of ["Name", "Quantity", "Date"]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
      expect(screen.getByText(label)).toHaveClass(ui.eyebrow);
    }
  });

  it("shows no eyebrow without a pack to name", () => {
    const { container } = render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    // The field labels share the eyebrow style; nothing else may.
    const eyebrows = Array.from(container.querySelectorAll(`.${ui.eyebrow}`)).map((e) => e.textContent);
    expect(eyebrows).toEqual(["Name", "Quantity", "Date", "Date from the pack?"]);
  });

  it("asks the date's source with three choices in one row, the chosen in ink", async () => {
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    const group = screen.getByRole("group", { name: "Date from the pack?" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.closest("label")?.textContent)).toEqual(Object.values(KIND_NAMES));
    for (const radio of radios) expect(radio.closest("label")).toHaveClass(styles.kind);
    await pickKind(user, "use_by");
    expect(picked()).toBe("use_by");
    expect(moduleRule(".kind:has(:checked)")).toMatch(/background: var\(--fg\);[\s\S]*color: var\(--bg\);/);
    // The radio is hidden, so its keyboard focus must show on the label.
    expect(moduleRule(".kind:has(:focus-visible)")).toMatch(/outline: 2px solid var\(--fg\)/);
  });

  it("tags an estimated date, and drops the tag once Save would no longer keep it", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<FridgeItemEditor mode="edit" initialValues={estimated} onOk={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText("Estimate")).toHaveClass(ui.tag);
    await user.type(screen.getByLabelText("Name"), "s");
    expect(screen.queryByText("Estimate")).not.toBeInTheDocument();
    unmount();

    render(<FridgeItemEditor mode="edit" initialValues={{ ...estimated, date_kind: "use_by" }} onOk={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText("Estimate")).not.toBeInTheDocument();
  });

  it("tags the table's suggestion as an estimate, until a pack kind takes it away", async () => {
    mockedLookup.mockResolvedValue({ keeps: { low: 4, high: 9, unit: "Days", low_days: 4 } });
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText("Estimate")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), "Chicken breast");
    await waitFor(() => expect(screen.getByText("Estimate")).toHaveClass(ui.tag));
    await pickKind(user, "best_before");
    expect(screen.queryByText("Estimate")).not.toBeInTheDocument();
  });

  it("ties an error to its field, which keeps its name", async () => {
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Save" }));
    const field = screen.getByLabelText("Name");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("Name is required");
    expect(screen.getByText("Name is required")).toHaveClass(styles.error);
    expect(moduleRule(".error")).toMatch(/color: var\(--accent-text\)/);
  });

  it("marks use soon with a switch", async () => {
    const user = userEvent.setup();
    const onOk = vi.fn();
    render(<FridgeItemEditor mode="add" initialValues={{ ...defaultValues, name: "Milk" }} onOk={onOk} onCancel={vi.fn()} />);
    await user.click(screen.getByRole("switch", { name: "Need to use" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ need_to_use: true }));
  });

  it("ends an edit with Remove in accent and Save, an add with Save alone", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    const onOk = vi.fn();
    const { unmount } = render(
      <FridgeItemEditor mode="edit" initialValues={estimated} onOk={onOk} onCancel={vi.fn()} onRemove={onRemove} />,
    );
    const remove = screen.getByRole("button", { name: "Remove" });
    const save = screen.getByRole("button", { name: "Save" });
    expect(remove).toHaveClass(ui.secondary, styles.remove);
    expect(save).toHaveClass(ui.primary, styles.save);
    expect(remove.parentElement).toBe(save.parentElement);
    expect(remove.parentElement).toHaveClass(styles.footer);
    expect(moduleRule(".footer .remove")).toMatch(/border-color: var\(--accent-text\);[\s\S]*color: var\(--accent-text\);/);
    await user.click(remove);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onOk).not.toHaveBeenCalled();
    unmount();

    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} onRemove={onRemove} />);
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
  });

  it.each([
    [true, true],
    [false, false],
  ])("makes the footer buttons tall on a phone (%s)", (mobile, tall) => {
    setMobileViewport(mobile);
    render(<FridgeItemEditor mode="edit" initialValues={estimated} onOk={vi.fn()} onCancel={vi.fn()} onRemove={vi.fn()} />);
    for (const name of ["Remove", "Save"]) {
      const button = screen.getByRole("button", { name });
      if (tall) expect(button).toHaveClass(ui.tall);
      else expect(button).not.toHaveClass(ui.tall);
    }
  });

  it("leaves no untranslated English in Czech, eyebrow and footer included", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { container } = render(
      <FridgeItemEditor mode="edit" initialValues={estimated} context="Mrkev · balení 2 z 2" onOk={vi.fn()} onCancel={vi.fn()} onRemove={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Zpět do lednice" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Odebrat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Uložit" })).toBeInTheDocument();
    expect(screen.getByText("Odhad")).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

// The unit (Q85 A): what the amount is typed in. Grams stay what is stored.
describe("FridgeItemEditor unit", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  const sheet = readFileSync(resolve(process.cwd(), "src/components/FridgeItemEditor.module.css"), "utf-8");
  const eggs = { ...defaultValues, name: "Vejce", quantity_grams: 350, unit: "ks" as const, piece_grams: 60 };
  const weightField = () => screen.getByLabelText("Weight of one piece in grams");
  const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Save" }));

  it("offers g, ml and pieces next to the amount, in the pack kinds' choice look", () => {
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    const units = within(screen.getByRole("radiogroup", { name: "Unit" })).getAllByRole("radio");
    expect(units.map((r) => r.closest("label")?.textContent)).toEqual(["g", "ml", "pcs"]);
    for (const radio of units) expect(radio.closest("label")).toHaveClass(styles.kind, styles.unit);
    expect(screen.getByRole("radio", { name: "g" })).toBeChecked();
    expect(sheet).toMatch(/\.units \{[^}]*grid-template-columns: repeat\(3, 52px\);/);
    expect(sheet).toMatch(/\.units \.unit \{[^}]*font-size: 14px;[^}]*font-weight: 600;/);
    // No piece weight until pieces are picked.
    expect(screen.queryByLabelText("Weight of one piece in grams")).not.toBeInTheDocument();
  });

  it("keeps the number from g to ml: 1 ml is 1 g", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />);
    await user.type(screen.getByLabelText("Name"), "Milk");
    await user.click(screen.getByRole("radio", { name: "ml" }));
    expect(screen.getByLabelText("Quantity")).toHaveValue("100");
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ quantity_grams: 100, unit: "ml", piece_grams: null }));
  });

  it("asks for the count on a switch to pieces, the weight prefilled for a known food, and saves grams", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />);
    await user.type(screen.getByLabelText("Name"), "Egg");
    await user.click(screen.getByRole("radio", { name: "pcs" }));
    // The 100 g are not turned into a guessed count.
    expect(screen.getByLabelText("Quantity")).toHaveValue("");
    expect(weightField()).toHaveValue("55");
    expect(screen.getByText(/1 pc ≈/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Quantity"), "6");
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ name: "Egg", quantity_grams: 330, unit: "ks", piece_grams: 55 }));
  });

  it("weighs a tin without its liquid, and says so", async () => {
    mockedLookup.mockResolvedValue({ keeps: null, tin: { grams: 240, total_grams: 400 } });
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />);
    await user.type(screen.getByLabelText("Name"), "tinned beans");
    expect(
      await screen.findByText("Counted without the liquid: an ordinary can of 400 g leaves 240 g."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "pcs" }));
    expect(weightField()).toHaveValue("240");
    await user.type(screen.getByLabelText("Quantity"), "2");
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ quantity_grams: 480, unit: "ks", piece_grams: 240 }));
  });

  it("fills in the weight of a tin when the answer comes after pieces were picked", async () => {
    let answer: (found: FoodLookup) => void = () => undefined;
    mockedLookup.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    await user.type(screen.getByLabelText("Name"), "tinned beans");
    await user.click(screen.getByRole("radio", { name: "pcs" }));
    expect(weightField()).toHaveValue("");
    await waitFor(() => expect(mockedLookup).toHaveBeenCalled());
    answer({ keeps: null, tin: { grams: 240, total_grams: 400 } });
    await waitFor(() => expect(weightField()).toHaveValue("240"));
  });

  it("says it on an edit too, until the name is another food's", async () => {
    const user = userEvent.setup();
    render(
      <FridgeItemEditor
        mode="edit" initialValues={{ ...defaultValues, name: "tinned beans" }}
        tin={{ grams: 240, total_grams: 400 }} onOk={vi.fn()} onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/Counted without the liquid/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Name"), " soup");
    expect(screen.queryByText(/Counted without the liquid/)).not.toBeInTheDocument();
  });

  it("needs the weight of an unknown piece: a message, never a default", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={onOk} onCancel={vi.fn()} />);
    await user.type(screen.getByLabelText("Name"), "Vejce");
    await user.click(screen.getByRole("radio", { name: "pcs" }));
    expect(weightField()).toHaveValue("");
    await user.type(screen.getByLabelText("Quantity"), "6");
    await save(user);
    expect(screen.getByText("Enter how much one piece weighs, up to 5000 g")).toBeInTheDocument();
    expect(weightField()).toHaveAttribute("aria-invalid", "true");
    expect(onOk).not.toHaveBeenCalled();

    // Over the server's bound is refused too.
    await user.type(weightField(), "5000.5");
    await save(user);
    expect(onOk).not.toHaveBeenCalled();

    await user.clear(weightField());
    await user.type(weightField(), "60");
    expect(screen.queryByText("Enter how much one piece weighs, up to 5000 g")).not.toBeInTheDocument();
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ quantity_grams: 360, unit: "ks", piece_grams: 60 }));
  });

  it("shows a stored piece item as a count, and an untouched save keeps its exact grams", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="edit" initialValues={eggs} onOk={onOk} onCancel={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "pcs" })).toBeChecked();
    // 350 / 60 = 5.83: shown to one decimal, but 5.8 × 60 would be 348 g.
    expect(screen.getByLabelText("Quantity")).toHaveValue("5.8");
    expect(weightField()).toHaveValue("60");
    await user.click(screen.getByRole("switch", { name: "Need to use" }));
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ quantity_grams: 350, unit: "ks", piece_grams: 60 }));
  });

  it("converts a typed count with the typed weight", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    render(<FridgeItemEditor mode="edit" initialValues={eggs} onOk={onOk} onCancel={vi.fn()} />);
    await user.clear(screen.getByLabelText("Quantity"));
    await user.type(screen.getByLabelText("Quantity"), "4");
    await user.clear(weightField());
    await user.type(weightField(), "55");
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ quantity_grams: 220, unit: "ks", piece_grams: 55 }));
  });

  it("goes back from pieces to the grams they hold, or to what grams held before", async () => {
    const onOk = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(<FridgeItemEditor mode="edit" initialValues={eggs} onOk={onOk} onCancel={vi.fn()} />);
    await user.click(screen.getByRole("radio", { name: "g" }));
    expect(screen.getByLabelText("Quantity")).toHaveValue("350");
    await save(user);
    expect(onOk).toHaveBeenCalledWith(expect.objectContaining({ quantity_grams: 350, unit: "g", piece_grams: null }));
    unmount();

    render(<FridgeItemEditor mode="add" initialValues={defaultValues} onOk={vi.fn()} onCancel={vi.fn()} />);
    await user.click(screen.getByRole("radio", { name: "pcs" }));
    await user.click(screen.getByRole("radio", { name: "ml" }));
    expect(screen.getByLabelText("Quantity")).toHaveValue("100");
  });

  it("asks for the piece weight in Czech, with nothing left in English", () => {
    useLocaleStore.setState({ locale: "cs", explicit: true });
    const { container } = render(<FridgeItemEditor mode="edit" initialValues={eggs} onOk={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "ks" })).toBeChecked();
    expect(screen.getByText(/1 ks ≈/)).toBeInTheDocument();
    expect(screen.getByLabelText("Hmotnost jednoho kusu v gramech")).toHaveValue("60");
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});
