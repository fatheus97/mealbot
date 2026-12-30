import { useState, type CSSProperties } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchAdminActivity, fetchAdminUsage } from "../../api";
import type { StatGranularity, UsageShare, UsageTotals } from "../../types";
import { InfoHint } from "../InfoHint";
import { BarChart } from "./BarChart";
import { count, czk, day, month, percent } from "./numbers";
import { Choice, QueryState, Section, StatCard, StatRow } from "./parts";
import { ShareBars } from "./ShareBars";
import { FEATURES, PAYERS } from "./usageNames";
import { chart, colors } from "./theme";

type Period = "7" | "30" | "90" | "365";
const PERIODS = [["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "A year"]] as const;
const BARS: Record<Period, StatGranularity> = { "7": "day", "30": "day", "90": "week", "365": "month" };
type Unit = "czk" | "tokens";
const UNITS = [["czk", "Crowns"], ["tokens", "Tokens"]] as const;

/** The last `days` days, today counted: UTC days, as the server keeps them. */
function windowOf(days: number): { from: string; to: string } {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: iso(now - (days - 1) * 86_400_000), to: iso(now) };
}

function change(now: number, before: number, days: string): string {
  if (before === 0) return `nothing in the ${days} days before`;
  const by = Math.round((now / before - 1) * 100);
  return by === 0 ? `the same as the ${days} days before` : `${count(Math.abs(by))} % ${by > 0 ? "more" : "less"} than the ${days} days before`;
}

/** The AI the app used: one switch between crowns and tokens for the whole tab. */
export function UsagePanel() {
  const [period, setPeriod] = useState<Period>("30");
  const [unit, setUnit] = useState<Unit>("czk");
  const { from, to } = windowOf(Number(period));
  const bars = BARS[period];
  const usage = useQuery({
    queryKey: ["admin", "usage", from, to, bars],
    queryFn: () => fetchAdminUsage(from, to, bars),
    placeholderData: keepPreviousData,
  });
  const activity = useQuery({
    queryKey: ["admin", "activity", from, to, bars],
    queryFn: () => fetchAdminActivity(from, to, bars),
    placeholderData: keepPreviousData,
  });

  const of = (t: UsageTotals) => (unit === "czk" ? t.czk : t.total_tokens);
  const say = unit === "czk" ? czk : count;
  const stacked = unit === "czk" && bars === "month";
  const other = (t: UsageTotals) => (unit === "czk" ? `${count(t.total_tokens)} tokens` : czk(t.czk));
  const calls = (n: number) => `${count(n)} ${n === 1 ? "call" : "calls"}`;
  const when = (iso: string) => (bars === "month" ? { label: month(iso) }
    : bars === "week" ? { label: `week of ${day(iso)}`, tick: day(iso) } : { label: day(iso) });
  const shares = (rows: UsageShare[], names: Record<string, string> = {}) =>
    rows.map((r) => ({ label: names[r.key] ?? r.key, value: of(r), note: calls(r.calls) }));
  const data = usage.data;
  const each = (n: number, by: number) => (by ? n / by : 0);
  const ofPeople = data?.by_payer.filter((p) => p.key !== "job" && p.key !== "gone").reduce((sum, p) => sum + of(p), 0) ?? 0;
  // Known from the bills only, so in crowns and by whole months.
  const tests = data?.tests ?? [];
  const testsCzk = (rows = tests) => rows.reduce((sum, row) => sum + row.czk, 0);
  const months = [...new Set(tests.map((row) => row.month))].sort();
  const allOf = months.length > 1 ? `${month(months[0])} to ${month(months.at(-1)!)}` : months.map(month).join();
  const read = tests.map((row) => row.read_on).sort().at(-1);
  const spent = data && (
    <StatCard key="czk" label="Spent by the app" value={czk(data.totals.czk)} sub={change(data.totals.czk, data.previous.czk, period)} />
  );
  const tokens = data && (
    <StatCard
      key="tokens" label="Tokens" value={count(data.totals.total_tokens)}
      sub={
        <>
          {change(data.totals.total_tokens, data.previous.total_tokens, period)}
          <br />
          {count(data.totals.prompt_tokens)} in, {count(data.totals.total_tokens - data.totals.prompt_tokens)} out
        </>
      }
    />
  );

  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center" }}>
        <Choice label="Period" options={PERIODS} value={period} onChange={setPeriod} />
        <Choice label="Show in" options={UNITS} value={unit} onChange={setUnit} />
        <InfoHint
          label="About usage"
          text="What the app itself used, worked out from its own calls at list prices, so it can differ a little from the bill. Tokens in are what we send, tokens out what comes back, the model's thinking included. Our own tests run outside the app: they are what the provider's bill holds besides it, so they are known by the month, in crowns, and only up to the day the bill was read. Days are UTC days."
        />
      </div>

      <QueryState isLoading={usage.isLoading} error={usage.error}>
        {data && (
          <div style={{ opacity: usage.isPlaceholderData ? 0.6 : 1 }}>
            <div style={{ marginTop: "1rem" }}>
              <StatRow>
                {unit === "czk" ? [spent, tokens] : [tokens, spent]}
                <StatCard label="Calls" value={count(data.totals.calls)} sub={`${say(each(of(data.totals), data.totals.calls))} each`} />
                <StatCard
                  label="Our tests" value={read ? czk(testsCzk()) : "?"}
                  sub={read ? `all of ${allOf}, by the bill of ${day(read)}. On top of what the app spent.` : "no bill typed in for these months yet"}
                />
                <StatCard label="People" value={count(data.people)} sub={`${say(each(ofPeople, data.people))} each on average`} />
              </StatRow>
            </div>

            <Section title={`${unit === "czk" ? "Spent" : "Tokens"} by ${bars}`}>
              <BarChart
                data={data.series.map((b) => {
                  const bar = { ...when(b.period), value: of(b), note: `${other(b)}, ${calls(b.calls)}` };
                  if (!stacked) return bar;
                  const ours = testsCzk(tests.filter((row) => row.month === b.period));
                  return {
                    ...bar, value: bar.value + ours,
                    parts: [{ name: "The app", value: bar.value, color: chart.fixed }, { name: "Our tests", value: ours, color: chart.ai }],
                  };
                })}
                title={unit === "czk" ? "Crowns" : "Tokens"}
                formatValue={say}
              />
              {read && !stacked && (
                <p style={{ margin: "0.5rem 0 0", fontSize: 13, color: colors.textMuted }}>
                  The app only. Our tests are known by the month, {unit === "czk" ? "“A year” shows them in the bars" : "and in crowns"}.
                </p>
              )}
            </Section>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", columnGap: "2rem" }}>
              <Section title="What for"><ShareBars rows={shares(data.by_surface, FEATURES)} formatValue={say} /></Section>
              <Section title="Whom for">
                <ShareBars
                  rows={[
                    ...shares(data.by_payer, PAYERS),
                    ...(unit === "czk" && testsCzk() > 0 ? [{ label: "Our tests", value: testsCzk(), note: `all of ${allOf}` }] : []),
                  ]}
                  formatValue={say}
                />
              </Section>
              <Section title="Which model"><ShareBars rows={shares(data.by_model)} formatValue={say} /></Section>
            </div>

            <Section title="Who used the most">
              {data.top_people.length === 0 ? (
                <div style={{ color: colors.textMuted, fontSize: 13 }}>Nobody in this period</div>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                    <thead>
                      <tr>
                        {["Person", "Account", "Calls", "Tokens", "Spent", "Share"].map((h, i) => (
                          <th key={h} style={{ ...cell, ...(i < 2 && left), color: colors.textMuted, fontWeight: 600 }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.top_people.map((p) => (
                        <tr key={p.user_id}>
                          <td style={{ ...cell, ...left }}>{p.email}</td>
                          <td style={{ ...cell, ...left }}>{PAYERS[p.payer] ?? p.payer}</td>
                          <td style={cell}>{count(p.calls)}</td>
                          <td style={cell}>{count(p.total_tokens)}</td>
                          <td style={cell}>{czk(p.czk)}</td>
                          <td style={cell}>{percent(of(p), of(data.totals))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
          </div>
        )}
      </QueryState>

      <Section title={`What people had made, by ${bars}`}>
        <QueryState isLoading={activity.isLoading} error={activity.error}>
          {activity.data && (
            <>
              <BarChart data={activity.data.series.map((b) => ({ ...when(b.period), value: b.generations }))} title="Plans, recipes and scans" height={120} />
              {activity.data.by_surface.length > 0 && <div style={{ marginTop: "1.25rem" }}>
                <ShareBars rows={activity.data.by_surface.map((s) => ({ label: FEATURES[s.surface] ?? s.surface, value: s.count }))} />
              </div>}
            </>
          )}
        </QueryState>
      </Section>
    </>
  );
}

const cell: CSSProperties = {
  textAlign: "right", padding: "6px 8px", whiteSpace: "nowrap", color: colors.text,
  borderBottom: `1px solid ${colors.borderSubtle}`, fontVariantNumeric: "tabular-nums",
};
const left: CSSProperties = { textAlign: "left" };
