import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AiCostPanel } from "./AiCostPanel";
import type { AiCostRow } from "../../types";

const row = (over: Partial<AiCostRow>): AiCostRow => ({
  month: "2026-12-01", provider: "gemini", app_czk: 5.3, billed_czk: 105.8, billed_on: "2026-12-29", ...over,
});
const cells = (name: RegExp) =>
  within(screen.getByRole("row", { name })).getAllByRole("cell").map((c) => c.textContent?.replace(/\u00a0/g, " "));

describe("AiCostPanel", () => {
  it("shows what of the bill the app used and what our tests did", () => {
    render(<AiCostPanel rows={[row({})]} />);
    expect(cells(/gemini/)).toEqual(["Dec 2026", "gemini", "5,30 Kč", "100,50 Kč", "105,80 Kčread 29 Dec"]);
  });

  it("does not guess the tests while the bill is not in, nor below zero", () => {
    render(<AiCostPanel rows={[row({ provider: "openai", billed_czk: null, billed_on: null }), row({ billed_czk: 5 })]} />);
    expect(cells(/openai/)).toEqual(["Dec 2026", "openai", "5,30 Kč", "?", "?"]);
    expect(cells(/gemini/)[3]).toBe("0,00 Kč");
  });

  it("says so before the first call", () => {
    render(<AiCostPanel rows={[]} />);
    expect(screen.getByText("No AI calls yet.")).toBeInTheDocument();
  });
});
