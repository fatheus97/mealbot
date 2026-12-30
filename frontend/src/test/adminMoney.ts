// Made-up answers of /admin/stats/usage and /admin/stats/costs, for the admin's tests.
import type { CostMonth, CostStatsResponse, UsageStatsResponse, UsageTotals } from "../types";

const used = (calls: number, prompt: number, total: number, czk: number): UsageTotals => ({
  calls, prompt_tokens: prompt, total_tokens: total, czk,
});

export const usageStats = (over: Partial<UsageStatsResponse> = {}): UsageStatsResponse => ({
  from_date: "2026-12-01",
  to_date: "2026-12-03",
  granularity: "day",
  totals: used(5, 200_000, 250_000, 12.5),
  previous: used(4, 100_000, 125_000, 10),
  people: 2,
  series: [
    { period: "2026-12-01", ...used(2, 80_000, 100_000, 5) },
    { period: "2026-12-02", ...used(0, 0, 0, 0) },
    { period: "2026-12-03", ...used(3, 120_000, 150_000, 7.5) },
  ],
  by_surface: [
    { key: "receipt_scan", ...used(4, 150_000, 200_000, 2.5) },
    { key: "meal_plan", ...used(1, 50_000, 50_000, 10) },
  ],
  by_model: [{ key: "flash-lite", ...used(5, 200_000, 250_000, 12.5) }],
  by_payer: [{ key: "paying", ...used(5, 200_000, 250_000, 12.5) }],
  top_people: [
    { user_id: 1, email: "alice@example.com", payer: "paying", ...used(3, 150_000, 190_000, 9.5) },
    { user_id: 2, email: "max@example.com", payer: "ours", ...used(2, 50_000, 60_000, 3) },
  ],
  tests: [
    { month: "2026-12-01", provider: "gemini", czk: 80, read_on: "2026-12-29" },
    { month: "2026-12-01", provider: "openai", czk: 7.5, read_on: "2026-12-30" },
  ],
  ...over,
});

export const costMonth = (over: Partial<CostMonth> = {}): CostMonth => ({
  month: "2026-12-01", revenue: 0, ai_app: 0, fees: 0, ads: 0, ai_tests: 0, servers: 0, tools: 0, accounts: 0, other: 0,
  variable: 0, fixed: 0, result: 0, not_final: [], ...over,
});

export const costStats = (over: Partial<CostStatsResponse> = {}): CostStatsResponse => ({
  months: [
    costMonth({ month: "2026-11-01", revenue: 125, fees: 9, variable: 9, servers: 250, fixed: 250, result: -134 }),
    costMonth({
      revenue: 250, ai_app: 0.3, ai_tests: 40.7, fees: 19, ads: 800, variable: 860, servers: 250, accounts: 2400,
      fixed: 2650, result: -3260, not_final: ["openai"],
    }),
  ],
  items: [
    { id: 7, name: "Server", category: "servers", every: "month", czk: 250, starts: "2026-11-05", ends: null, note: "in Nuremberg" },
    { id: 8, name: "Autumn ads", category: "ads", every: "once", czk: 800, starts: "2026-12-18", ends: null, note: "" },
  ],
  bills: [{ month: "2026-12-01", provider: "gemini", app_czk: 0.3, tests_czk: 40.7, billed_czk: 41, billed_on: "2026-12-29", final: false }],
  break_even: {
    fixed_czk: 450,
    plans: [
      { plan: "monthly", price_czk: 125, fee_czk: 9.25, ai_czk: 5, left_czk: 110.75, needed: 5, missing: 3 },
      { plan: "yearly", price_czk: 74.75, fee_czk: 2.19, ai_czk: 5, left_czk: 67.56, needed: 7, missing: 4 },
    ],
    paying: 2,
    covered_czk: 221.5,
    in_profit_by: null,
  },
  eur_czk_rate: 25,
  other_currency_sales: 0,
  ...over,
});
