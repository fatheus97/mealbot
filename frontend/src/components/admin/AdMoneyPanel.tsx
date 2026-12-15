import { colors } from "./theme";
import type { AdMoneyResponse } from "../../types";

const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });

const HEADERS = ["Ad", "Requests", "Signups", "Trials", "Judged", "Paid", "Refunded", "AI cost", "Net"];

/**
 * Money per ad (owner, Q62): one row per ad tag, the counts every ad gets at
 * once, and the money only for signups old enough to judge (`judged`). Spend
 * lives in Meta, so "per euro" is divided out there.
 *
 * Rendered inside AdminDashboard, which pins its own light surface, so explicit
 * colors here are safe in both OS colour schemes.
 */
export function AdMoneyPanel({ stats }: { stats: AdMoneyResponse }) {
  if (stats.ads.length === 0) {
    return <div style={{ color: colors.textMuted, fontSize: 13 }}>No ad traffic yet.</div>;
  }
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13, minWidth: 720 }}>
        <thead>
          <tr>
            {HEADERS.map((h, i) => (
              <th
                key={h}
                style={{
                  textAlign: i === 0 ? "left" : "right",
                  padding: "0.4rem 0.6rem",
                  borderBottom: `1px solid ${colors.border}`,
                  color: colors.textMuted,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {stats.ads.map((row) => (
            <tr key={row.ad}>
              <td style={{ ...cellStyle, textAlign: "left", fontWeight: 600 }}>{row.ad}</td>
              <td style={cellStyle}>{row.access_requests}</td>
              <td style={cellStyle}>{row.signups}</td>
              <td style={cellStyle}>{row.trials}</td>
              <td style={cellStyle}>{row.judged}</td>
              {/* Money means nothing before a signup is old enough to judge. */}
              {row.judged === 0 ? (
                <td style={{ ...cellStyle, color: colors.textMuted }} colSpan={4}>
                  not judged yet
                </td>
              ) : (
                <>
                  <td style={cellStyle}>{eur.format(row.paid_eur)}</td>
                  <td style={cellStyle}>{eur.format(row.refunded_eur)}</td>
                  <td style={cellStyle}>{eur.format(row.ai_cost_eur)}</td>
                  <td style={{ ...cellStyle, fontWeight: 600 }}>{eur.format(row.net_eur)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const cellStyle: React.CSSProperties = {
  textAlign: "right",
  padding: "0.4rem 0.6rem",
  borderBottom: `1px solid ${colors.borderSubtle}`,
  color: colors.text,
  whiteSpace: "nowrap",
};
