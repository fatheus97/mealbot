import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AdMoneyPanel } from "./AdMoneyPanel";
import type { AdMoneyRow } from "../../types";

const row = (over: Partial<AdMoneyRow>): AdMoneyRow => ({
  ad: "cs-benefit-1-trial",
  access_requests: 4,
  signups: 2,
  trials: 1,
  judged: 1,
  paid_eur: 4.99,
  refunded_eur: 0,
  ai_cost_eur: 0.37,
  net_eur: 4.62,
  ...over,
});

describe("AdMoneyPanel", () => {
  it("says so when no ad has brought anyone", () => {
    render(<AdMoneyPanel stats={{ window_days: 60, ads: [] }} />);
    expect(screen.getByText("No ad traffic yet.")).toBeInTheDocument();
  });

  it("shows the counts and the money in euros for a judged ad", () => {
    render(<AdMoneyPanel stats={{ window_days: 60, ads: [row({ net_eur: -1.25 })] }} />);
    const cells = within(screen.getByRole("row", { name: /cs-benefit-1-trial/ }))
      .getAllByRole("cell")
      .map((c) => c.textContent);
    expect(cells).toEqual(["cs-benefit-1-trial", "4", "2", "1", "1", "€4.99", "€0.00", "€0.37", "-€1.25"]);
  });

  it("shows no money for an ad whose signups are all too young to judge", () => {
    render(<AdMoneyPanel stats={{ window_days: 60, ads: [row({ ad: "en-new", judged: 0, paid_eur: 0, net_eur: 0 })] }} />);
    const r = screen.getByRole("row", { name: /en-new/ });
    expect(within(r).getByText("not judged yet")).toBeInTheDocument();
    expect(within(r).queryByText("€0.00")).toBeNull();
  });
});
