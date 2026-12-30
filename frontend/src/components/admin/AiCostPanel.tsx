import { colors } from "./theme";
import type { AiCostRow } from "../../types";

const czk = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "CZK" });
const date = (day: string, parts: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC", ...parts });

/** AI costs in crowns (owner, 2026-12-29). Our own tests are what the provider
 *  billed and the app did not use, so they are known only once a bill is in. */
export function AiCostPanel({ rows }: { rows: AiCostRow[] }) {
  if (rows.length === 0) {
    return <div style={{ color: colors.textMuted, fontSize: 13 }}>No AI calls yet.</div>;
  }
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
        <thead>
          <tr>
            {["Month", "Provider", "The app", "Our tests", "Billed"].map((h, i) => (
              <th key={h} style={{ ...cell, ...(i < 2 && left), color: colors.textMuted, fontWeight: 600 }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.month} ${r.provider}`}>
              <td style={{ ...cell, ...left }}>{date(r.month, { year: "numeric" })}</td>
              <td style={{ ...cell, ...left }}>{r.provider}</td>
              <td style={cell}>{czk.format(r.app_czk)}</td>
              <td style={cell}>{r.tests_czk === null ? "?" : czk.format(r.tests_czk)}</td>
              <td style={{ ...cell, fontWeight: 600 }}>
                {r.billed_czk === null ? "?" : czk.format(r.billed_czk)}
                {r.billed_on && (
                  <div style={{ color: colors.textMuted, fontSize: 12, fontWeight: 400 }}>
                    read {date(r.billed_on, { day: "numeric" })}{!r.final && ", not final"}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const cell: React.CSSProperties = {
  textAlign: "right",
  padding: "0.4rem 0.5rem",
  borderBottom: `1px solid ${colors.borderSubtle}`,
  color: colors.text,
  whiteSpace: "nowrap",
};
const left: React.CSSProperties = { textAlign: "left" };
