import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageStepsPanel } from "./PageStepsPanel";
import type { PageStepRow } from "../../types";

const row = (over: Partial<PageStepRow>): PageStepRow => ({
  day: "2026-12-19",
  locale: "cs",
  utm_source: "meta",
  utm_campaign: "cs-test-1",
  utm_content: "c-0012",
  landing: 12,
  register_open: 3,
  register_sent: 0,
  demo: 1,
  ...over,
});

const cells = (name: RegExp) =>
  within(screen.getByRole("row", { name })).getAllByRole("cell").map((c) => c.textContent);

describe("PageStepsPanel", () => {
  it("says so when nothing has been counted", () => {
    render(<PageStepsPanel stats={{ days: 30, rows: [] }} />);
    expect(screen.getByText("Nothing counted yet.")).toBeInTheDocument();
  });

  it("shows a row per day and link with the steps as columns, and the total on top", () => {
    render(
      <PageStepsPanel
        stats={{
          days: 30,
          rows: [
            row({}),
            row({ locale: "en", utm_source: "", utm_campaign: "", utm_content: "", landing: 5, register_sent: 1 }),
            row({ day: "2026-12-18", utm_source: "other", utm_campaign: "", utm_content: "", landing: 2 }),
          ],
        }}
      />,
    );
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Day", "Link tags", "Language", "Page opened", "Registration opened", "Registration sent", "Demo started",
    ]);
    expect(screen.getAllByRole("row")[1]).toHaveTextContent(/^Total/);
    expect(cells(/^Total/)).toEqual(["Total", "19", "9", "1", "3"]);
    expect(cells(/c-0012/)).toEqual(["2026-12-19", "meta / cs-test-1 / c-0012", "cs", "12", "3", "0", "1"]);
    expect(cells(/no tags/)).toEqual(["2026-12-19", "no tags", "en", "5", "3", "1", "1"]);
    expect(cells(/other/)).toEqual(["2026-12-18", "other", "cs", "2", "3", "0", "1"]);
  });
});
