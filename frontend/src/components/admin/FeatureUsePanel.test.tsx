import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FeatureUsePanel } from "./FeatureUsePanel";

describe("FeatureUsePanel", () => {
  it("says so when nothing has been counted", () => {
    render(<FeatureUsePanel stats={{ days: 30, since: null, rows: [{ screen: "Recipe", label: "Heart", customers: 0, ours: 0 }] }} />);
    expect(screen.getByText("Nothing counted yet.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows customers and ourselves apart, and a button nobody tapped", () => {
    render(
      <FeatureUsePanel
        stats={{ days: 30, since: "2027-01-04", rows: [{ screen: "Recipe", label: "Start cooking", customers: 12, ours: 3 }, { screen: "Recipe", label: "Heart", customers: 0, ours: 0 }] }}
      />,
    );
    expect(screen.getByText("Counted since 2027-01-04.")).toBeInTheDocument();
    expect(screen.getAllByRole("row").map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ["Button", "Screen", "Customers", "We and testers"], ["Start cooking", "Recipe", "12", "3"], ["Heart", "Recipe", "0", "0"],
    ]);
  });
});
