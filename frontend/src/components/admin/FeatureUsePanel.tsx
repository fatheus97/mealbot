import type { FeatureUseResponse } from "../../types";
import { colors } from "./theme";

/**
 * Which buttons of the app people tap, those of customers first. One nobody
 * tapped stays in the list with a zero: that is what it is read for.
 *
 * Rendered inside AdminDashboard, which pins its own light surface.
 */
export function FeatureUsePanel({ stats }: { stats: FeatureUseResponse }) {
  if (stats.since === null) {
    return <div style={{ color: colors.textMuted, fontSize: 13 }}>Nothing counted yet.</div>;
  }
  return (
    <>
      <p style={{ margin: "0 0 0.6rem", color: colors.textMuted, fontSize: 13 }}>Counted since {stats.since}.</p>
      <div style={{ overflow: "auto", maxHeight: 420 }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
          <thead>
            <tr>
              {["Button", "Screen", "Customers", "We and testers"].map((h, i) => (
                <th key={h} scope="col" style={{ ...cell, textAlign: i < 2 ? "left" : "right", color: colors.textMuted, fontWeight: 600 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stats.rows.map((row) => (
              <tr key={`${row.screen}|${row.label}`}>
                <th scope="row" style={{ ...cell, textAlign: "left", fontWeight: 400 }}>{row.label}</th>
                <td style={cell}>{row.screen}</td>
                <td style={{ ...cell, textAlign: "right" }}>{row.customers.toLocaleString()}</td>
                <td style={{ ...cell, textAlign: "right" }}>{row.ours.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const cell: React.CSSProperties = { padding: "0.4rem 0.6rem", borderBottom: `1px solid ${colors.borderSubtle}`, color: colors.text };
