import { useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchAdminCosts, writeAdminCosts } from "../../api";
import type { CostCategory, CostEvery, CostItem, CostItemBody, CostMonth, CostStatsResponse, PlanMargin } from "../../types";
import { ConfirmDialog } from "../ConfirmDialog";
import { InfoHint } from "../InfoHint";
import { AiCostPanel } from "./AiCostPanel";
import { BarChart } from "./BarChart";
import { count, czk, fullDay, month, monthsBetween, monthsFrom, statement } from "./numbers";
import { QueryState, Section, StatCard, StatRow } from "./parts";
import { cardStyle, chart, colors } from "./theme";

const CATEGORIES: Record<CostCategory, string> = {
  servers: "Server, domain, backups",
  tools: "Tools for building",
  accounts: "Store accounts",
  other: "Other fixed costs",
  ads: "Ads",
};
const EVERY: Record<CostEvery, string> = { month: "every month", year: "every year", once: "once" };
const PROVIDERS = ["gemini", "openai", "anthropic", "deepseek"];
const NEW_COST: CostItemBody = { name: "", category: "servers", every: "month", czk: 0, starts: "", ends: null, note: "" };
const today = () => new Date().toISOString().slice(0, 10);

type Write = Parameters<typeof writeAdminCosts>;

function useWrite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: Write) => writeAdminCosts(...args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "costs"] }),
  });
}

/** Costs against revenue as an accountant would lay them out, how many customers
 *  cover them, and where both are typed in (owner, 2026-12-30). */
export function CostsPanel() {
  const costs = useQuery({ queryKey: ["admin", "costs"], queryFn: fetchAdminCosts });
  return (
    <QueryState isLoading={costs.isLoading} error={costs.error}>
      {costs.data && <Costs stats={costs.data} />}
    </QueryState>
  );
}

function Costs({ stats }: { stats: CostStatsResponse }) {
  const now = stats.months[stats.months.length - 1];
  const sum = (of: keyof Omit<CostMonth, "month" | "not_final">) => stats.months.reduce((all, m) => all + m[of], 0);
  const spent = (m: CostMonth) => m.variable + m.fixed;
  return (
    <>
      <StatRow>
        <StatCard label="Costs this month" value={czk(spent(now))} sub={`${czk(now.fixed)} fixed, ${czk(now.variable)} variable`} />
        <StatCard label="Revenue this month" value={czk(now.revenue)} sub="after refunds" />
        <StatCard label="Result this month" value={czk(now.result)} sub={now.result < 0 ? "a loss" : "in profit"} />
        <StatCard label="Result since the start" value={czk(sum("result"))} sub={`${czk(sum("revenue"))} in, ${czk(sum("variable") + sum("fixed"))} out since ${month(stats.months[0].month)}`} />
      </StatRow>

      <Section
        title="The way to profit"
        hint={
          <InfoHint
            label="About the way to profit"
            text="What one customer pays, less the payment fee and the AI a paying household used in the last 30 days on average (while nobody pays, any household that used it). The fixed costs divided by what is left is how many customers cover them. A yearly fee counts as a twelfth. Ads and tests of the AI come on top. Before taxes."
          />
        }
      >
        <WayToProfit stats={stats} />
      </Section>

      <Section title="Costs by month">
        <BarChart
          title="Crowns"
          formatValue={czk}
          data={stats.months.map((m) => ({
            label: month(m.month),
            value: spent(m),
            note: `${czk(m.revenue)} came in`,
            parts: [
              { name: "Fixed costs", value: m.fixed, color: chart.fixed },
              { name: "AI", value: m.ai_app + m.ai_tests, color: chart.ai },
              { name: "Ads and payment fees", value: m.ads + m.fees, color: chart.selling },
            ],
          }))}
        />
      </Section>

      <Section
        title="Revenue and costs"
        hint={
          <InfoHint
            label="About revenue and costs"
            text={`In whole crowns, as the money moved: a yearly fee stands in the month it was paid. The AI stands in the month it was used. Euros count as ${count(stats.eur_czk_rate)} crowns. Payment fees are worked out from Stripe's price list. What Apple and Google pay out is not here yet.`}
          />
        }
      >
        <Statement stats={stats} />
      </Section>

      <Section title="What we pay for"><CostItems items={stats.items} /></Section>

      <Section
        title="AI bills"
        hint={
          <InfoHint
            label="About AI bills"
            text="The app is worked out from its own calls at list prices. Billed is what the provider's page says for all our keys, typed in by hand on the day under it. Our tests are what the bill held on that day and the app had not used. A question mark means that nobody has typed the bill in yet; not final, that it was read before the month ended."
          />
        }
      >
        <AiCostPanel rows={stats.bills} />
        <BillForm />
      </Section>
    </>
  );
}

function WayToProfit({ stats }: { stats: CostStatsResponse }) {
  const write = useWrite();
  const { plans, paying, covered_czk, fixed_czk, in_profit_by } = stats.break_even;
  const thisMonth = `${today().slice(0, 7)}-01`;
  const months = monthsFrom(thisMonth, 25);
  if (in_profit_by && !months.includes(in_profit_by)) months.unshift(in_profit_by);
  const missing = plans[0].missing; // new customers are taken to pay by the month
  const left = in_profit_by ? monthsBetween(thisMonth, in_profit_by) : null;

  let verdict = "At these costs a customer leaves nothing, so no number of them is enough.";
  if (fixed_czk === 0) verdict = "No fixed costs are running now.";
  else if (missing === 0) verdict = "The fixed costs are covered.";
  else if (missing !== null) {
    verdict = `${count(missing)} more paying ${missing === 1 ? "customer" : "customers"} and the fixed costs are covered.`;
    if (left !== null && left > 0) {
      verdict += ` That is ${count(Math.ceil(missing / left))} a month until ${month(in_profit_by!)}.`;
    } else if (left !== null) verdict += left === 0 ? " The goal is this month." : ` The goal was ${month(in_profit_by!)}.`;
  }

  return (
    <div style={cardStyle}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem 2rem", justifyContent: "space-between", alignItems: "flex-end" }}>
        <div style={{ fontSize: 15, color: colors.textBody }}>
          <span style={{ fontSize: 34, fontWeight: 700, color: colors.text }}>{count(paying)}</span>
          {fixed_czk > 0 && missing !== null && <> of {count(paying + missing)}</>} paying customers
        </div>
        <label style={fieldStyle}>
          In profit by
          <select
            style={input}
            value={in_profit_by ?? ""}
            disabled={write.isPending}
            onChange={(e) => write.mutate(["PUT", "/admin/costs/goal", { in_profit_by: e.target.value || null }])}
          >
            <option value="">no goal yet</option>
            {months.map((m) => <option key={m} value={m}>{month(m)}</option>)}
          </select>
        </label>
      </div>
      {fixed_czk > 0 && missing !== null && (
        <div aria-hidden style={{ height: 10, margin: "0.6rem 0", background: colors.border, borderRadius: 5 }}>
          <div style={{ height: "100%", width: `${Math.max(0, Math.min(100, (covered_czk / fixed_czk) * 100))}%`, background: colors.accent, borderRadius: 5 }} />
        </div>
      )}
      <p style={{ margin: "0.5rem 0 1rem", color: colors.text }}>{verdict}</p>
      <Failed error={write.error} />
      <div style={{ overflowX: "auto" }}>
        <table style={table}>
          <thead>
            <tr>
              <th style={{ ...head, ...leftward, whiteSpace: "normal" }}>One customer a month</th>
              {plans.map((p) => <th key={p.plan} style={head}>{p.plan === "monthly" ? "Pays monthly" : "Pays yearly"}</th>)}
            </tr>
          </thead>
          <tbody>
            {([
              ["Pays", (p) => czk(p.price_czk)],
              ["Payment fee", (p) => czk(-p.fee_czk)],
              ["AI", (p) => czk(-p.ai_czk)],
              ["Leaves us", (p) => czk(p.left_czk), true],
              [`Customers to cover ${czk(fixed_czk)} of fixed costs`, (p) => (p.needed === null ? "never" : count(p.needed)), true],
            ] satisfies [string, (p: PlanMargin) => string, true?][]).map(([name, of, strong]) => (
              <tr key={name}>
                <th scope="row" style={{ ...cell, ...leftward, whiteSpace: "normal", fontWeight: strong ? 700 : 400 }}>{name}</th>
                {plans.map((p) => <td key={p.plan} style={{ ...cell, fontWeight: strong ? 700 : 400 }}>{of(p)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type Line = { name: string; of: (m: CostMonth) => number; strong?: true; aside?: (m: CostMonth) => string | false };

const LINES: (Line | string)[] = [
  { name: "Revenue after refunds", of: (m) => m.revenue, strong: true },
  "Variable costs",
  { name: "AI, the app", of: (m) => m.ai_app },
  { name: "AI, our tests", of: (m) => m.ai_tests, aside: (m) => m.not_final.length > 0 && "?" },
  { name: "Payment fees", of: (m) => m.fees },
  { name: "Ads", of: (m) => m.ads },
  { name: "Variable together", of: (m) => m.variable, strong: true },
  "Fixed costs",
  { name: CATEGORIES.servers, of: (m) => m.servers },
  { name: CATEGORIES.tools, of: (m) => m.tools },
  { name: CATEGORIES.accounts, of: (m) => m.accounts },
  { name: CATEGORIES.other, of: (m) => m.other },
  { name: "Fixed together", of: (m) => m.fixed, strong: true },
  { name: "Result", of: (m) => m.result, strong: true },
];

function Statement({ stats }: { stats: CostStatsResponse }) {
  const months = [...stats.months].reverse();
  const open = months.filter((m) => m.not_final.length > 0);
  return (
    <>
      <div style={{ overflowX: "auto" }}>
        <table style={table}>
          <thead>
            <tr>
              <th style={{ ...head, ...leftward, ...sticky }}>Crowns</th>
              <th style={head}>Together</th>
              {months.map((m) => <th key={m.month} style={head}>{month(m.month)}</th>)}
            </tr>
          </thead>
          <tbody>
            {LINES.map((line) =>
              typeof line === "string" ? (
                <tr key={line}><th colSpan={months.length + 2} style={{ ...head, ...leftward, paddingTop: 14 }}>{line}</th></tr>
              ) : (
                <tr key={line.name}>
                  <th scope="row" style={{ ...cell, ...leftward, ...sticky, fontWeight: line.strong ? 700 : 400 }}>{line.name}</th>
                  {[null, ...months].map((m) => {
                    const amount = m ? line.of(m) : months.reduce((all, one) => all + line.of(one), 0);
                    return (
                      <td key={m?.month ?? "all"} style={{ ...cell, fontWeight: line.strong ? 700 : 400, color: amount < 0 ? colors.danger : amount === 0 ? colors.textMuted : colors.text }}>
                        {statement(amount)}{m && line.aside?.(m)}
                      </td>
                    );
                  })}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {(open.length > 0 || stats.other_currency_sales > 0) && (
        <p style={{ fontSize: 13, color: colors.textMuted, margin: "0.6rem 0 0" }}>
          {open.length > 0 && `? Maybe not all of it: the final bill is not typed in for ${open.map((m) => `${m.not_final.join(" and ")} in ${month(m.month)}`).join(", ")}. `}
          {stats.other_currency_sales > 0 && `${count(stats.other_currency_sales)} sales in other currencies are left out.`}
        </p>
      )}
    </>
  );
}

function CostItems({ items }: { items: CostItem[] }) {
  // The cost in the form: null closed, "new", or one that is there.
  const [edited, setEdited] = useState<CostItem | "new" | null>(null);
  const [leaving, setLeaving] = useState<CostItem | null>(null);
  const remove = useWrite();
  return (
    <>
      {items.length === 0 ? (
        <p style={{ color: colors.textMuted, fontSize: 13, margin: 0 }}>Nothing yet. The AI and the payment fees count themselves.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={table}>
            <thead>
              <tr>{["What", "Crowns", "How often", "Kind", "From", "Until", ""].map((h, i) => <th key={h} style={{ ...head, ...(i !== 1 && leftward) }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td style={{ ...cell, ...leftward, whiteSpace: "normal", minWidth: 120 }}>
                    {item.name}
                    {item.note && <div style={{ fontSize: 12, color: colors.textMuted }}>{item.note}</div>}
                  </td>
                  <td style={cell}>{czk(item.czk)}</td>
                  <td style={{ ...cell, ...leftward }}>{EVERY[item.every]}</td>
                  <td style={{ ...cell, ...leftward }}>{CATEGORIES[item.category]}</td>
                  <td style={{ ...cell, ...leftward }}>{fullDay(item.starts)}</td>
                  <td style={{ ...cell, ...leftward }}>{item.ends && fullDay(item.ends)}</td>
                  <td style={cell}>
                    <button type="button" style={{ ...linkButton, ...(edited && { color: colors.textMuted, cursor: "default" }) }} disabled={edited !== null} aria-label={`Change ${item.name}`} onClick={() => setEdited(item)}>Change</button>
                    <button type="button" style={linkButton} aria-label={`Delete ${item.name}`} onClick={() => { remove.reset(); setLeaving(item); }}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edited ? (
        <CostForm key={edited === "new" ? "new" : edited.id} item={edited} onDone={() => setEdited(null)} />
      ) : (
        <button type="button" style={{ ...button, marginTop: "0.75rem" }} onClick={() => setEdited("new")}>Add a cost</button>
      )}
      {leaving && (
        <ConfirmDialog
          title={`Delete ${leaving.name}?`}
          message="It disappears from every month, the past ones too. For something we stopped paying, change it and fill in Until."
          confirmLabel="Delete"
          loading={remove.isPending}
          error={remove.error?.message}
          onCancel={() => setLeaving(null)}
          onConfirm={() => remove.mutate(["DELETE", `/admin/costs/items/${leaving.id}`], { onSuccess: () => setLeaving(null) })}
        />
      )}
    </>
  );
}

function CostForm({ item, onDone }: { item: CostItem | "new"; onDone: () => void }) {
  const old = item === "new" ? { ...NEW_COST, starts: today() } : item;
  const [body, setBody] = useState<CostItemBody>(() => ({
    name: old.name, category: old.category, every: old.every, czk: old.czk, starts: old.starts, ends: old.ends, note: old.note,
  }));
  const write = useWrite();
  const set = (part: Partial<CostItemBody>) => setBody((b) => ({ ...b, ...part }));
  const save = (e: FormEvent) => {
    e.preventDefault();
    const sent = { ...body, ends: body.every === "once" ? null : body.ends };
    write.mutate(item === "new" ? ["POST", "/admin/costs/items", sent] : ["PUT", `/admin/costs/items/${item.id}`, sent], { onSuccess: onDone });
  };
  return (
    <form onSubmit={save} aria-label={item === "new" ? "Add a cost" : `Change ${item.name}`} style={{ ...cardStyle, marginTop: "0.75rem" }}>
      <div style={formRow}>
        <Field label="What"><input style={input} required maxLength={80} value={body.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Kind">
          <select style={input} value={body.category} onChange={(e) => set({ category: e.target.value as CostCategory })}>
            {Object.entries(CATEGORIES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </Field>
        <Field label="Crowns, as they left the account">
          <input style={input} type="number" required min="0.01" max="99999999" step="0.01" value={body.czk || ""} onChange={(e) => set({ czk: e.target.valueAsNumber || 0 })} />
        </Field>
        <Field label="How often">
          <select style={input} value={body.every} onChange={(e) => set({ every: e.target.value as CostEvery })}>
            {Object.entries(EVERY).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </Field>
        <Field label={body.every === "once" ? "Paid on" : "First paid on"}>
          <input style={input} type="date" required min="2020-01-01" max="2100-01-01" value={body.starts} onChange={(e) => set({ starts: e.target.value })} />
        </Field>
        {body.every !== "once" && (
          <Field label="Until (empty: it goes on)">
            <input style={input} type="date" min={body.starts || "2020-01-01"} max="2100-01-01" value={body.ends ?? ""} onChange={(e) => set({ ends: e.target.value || null })} />
          </Field>
        )}
        <Field label="Note"><input style={input} maxLength={200} value={body.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </div>
      <Failed error={write.error} />
      <button type="submit" style={primary} disabled={write.isPending}>{write.isPending ? "Saving…" : "Save"}</button>
      <button type="button" style={linkButton} onClick={onDone}>Cancel</button>
    </form>
  );
}

/** The month, the provider and what its page says, for all our keys together. */
function BillForm() {
  const [bill, setBill] = useState({ month: `${today().slice(0, 7)}-01`, provider: PROVIDERS[0], czk: "" });
  const write = useWrite();
  const save = (e: FormEvent) => {
    e.preventDefault();
    write.mutate(["PUT", "/admin/costs/bill", { ...bill, czk: Number(bill.czk) }], { onSuccess: () => setBill((b) => ({ ...b, czk: "" })) });
  };
  const months = monthsFrom(`${Number(today().slice(0, 4)) - 1}-${today().slice(5, 7)}-01`, 13).reverse();
  return (
    <form onSubmit={save} aria-label="Type in a bill" style={{ ...cardStyle, marginTop: "0.75rem" }}>
      <div style={formRow}>
        <Field label="Month">
          <select style={input} value={bill.month} onChange={(e) => setBill({ ...bill, month: e.target.value })}>
            {months.map((m) => <option key={m} value={m}>{month(m)}</option>)}
          </select>
        </Field>
        <Field label="Provider">
          <select style={input} value={bill.provider} onChange={(e) => setBill({ ...bill, provider: e.target.value })}>
            {PROVIDERS.map((p) => <option key={p}>{p}</option>)}
          </select>
        </Field>
        <Field label="Billed so far, crowns">
          <input style={input} type="number" required min="0" max="99999999" step="0.01" value={bill.czk} onChange={(e) => setBill({ ...bill, czk: e.target.value })} />
        </Field>
      </div>
      <Failed error={write.error} />
      <button type="submit" style={primary} disabled={write.isPending}>{write.isPending ? "Saving…" : "Save the bill"}</button>
    </form>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label style={fieldStyle}>{label}{children}</label>;
}

function Failed({ error }: { error: Error | null }) {
  return error && <div role="alert" style={{ color: colors.danger, fontSize: 13, marginBottom: 8 }}>{error.message}</div>;
}

const table: CSSProperties = { borderCollapse: "collapse", width: "100%", fontSize: 13 };
const cell: CSSProperties = {
  textAlign: "right", padding: "0.4rem 0.6rem", whiteSpace: "nowrap", color: colors.text,
  borderBottom: `1px solid ${colors.border}`, fontVariantNumeric: "tabular-nums",
};
const head: CSSProperties = { ...cell, color: colors.textMuted, fontWeight: 600 };
const leftward: CSSProperties = { textAlign: "left" };
// The names stay in sight while the months scroll under them.
const sticky: CSSProperties = { position: "sticky", left: 0, background: colors.surface };
const formRow: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.75rem", marginBottom: "0.75rem" };
const fieldStyle: CSSProperties = { display: "grid", gap: 4, fontSize: 13, color: colors.textBody };
const input: CSSProperties = {
  padding: "0.45rem 0.6rem", border: `1px solid ${colors.borderStrong}`, borderRadius: 6, fontSize: 16,
  background: colors.card, color: colors.text, colorScheme: "light", minWidth: 0, width: "100%", boxSizing: "border-box",
};
const button: CSSProperties = {
  padding: "0.5rem 1rem", border: `1px solid ${colors.borderStrong}`, borderRadius: 6, fontSize: 14, cursor: "pointer",
  background: colors.card, color: colors.text,
};
const primary: CSSProperties = { ...button, borderColor: colors.accent, background: colors.accent, color: colors.card };
const linkButton: CSSProperties = { border: "none", background: "none", color: colors.accent, cursor: "pointer", fontSize: 13, padding: "0.4rem 0.6rem" };
