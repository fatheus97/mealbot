import { colors } from "./theme";
import type { PageStepRow, PageStepsResponse } from "../../types";

const STEPS = [
  ["landing", "Page opened"],
  ["register_open", "Registration opened"],
  ["register_sent", "Registration sent"],
  ["demo", "Demo started"],
] as const satisfies readonly (readonly [keyof PageStepRow, string])[];

const linkTags = (r: PageStepRow): string =>
  [r.utm_source, r.utm_campaign, r.utm_content].filter(Boolean).join(" / ") || "no tags";

/**
 * Where visitors stop before they have an account (owner, Q88): the anonymous
 * daily totals, one row per day, link tags and page language, with the total of
 * the whole period on top.
 *
 * Rendered inside AdminDashboard, which pins its own light surface, so explicit
 * colors here are safe in both OS colour schemes.
 */
export function PageStepsPanel({ stats }: { stats: PageStepsResponse }) {
  if (stats.rows.length === 0) {
    return <div style={{ color: colors.textMuted, fontSize: 13 }}>Nothing counted yet.</div>;
  }
  return (
    <div style={{ overflow: "auto", maxHeight: 420 }}>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13, minWidth: 680 }}>
        <thead>
          <tr>
            {["Day", "Link tags", "Language", ...STEPS.map(([, label]) => label)].map((h, i) => (
              <th
                key={h}
                style={{
                  textAlign: i < 3 ? "left" : "right",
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
          <tr>
            <td style={{ ...textCell, fontWeight: 600 }} colSpan={3}>
              Total
            </td>
            {STEPS.map(([step]) => (
              <td key={step} style={{ ...numberCell, fontWeight: 600 }}>
                {stats.rows.reduce((sum, r) => sum + r[step], 0)}
              </td>
            ))}
          </tr>
          {stats.rows.map((r) => (
            <tr key={[r.day, r.locale, r.utm_source, r.utm_campaign, r.utm_content].join("|")}>
              <td style={textCell}>{r.day}</td>
              <td style={textCell}>{linkTags(r)}</td>
              <td style={textCell}>{r.locale}</td>
              {STEPS.map(([step]) => (
                <td key={step} style={numberCell}>
                  {r[step]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const textCell: React.CSSProperties = {
  textAlign: "left",
  padding: "0.4rem 0.6rem",
  borderBottom: `1px solid ${colors.borderSubtle}`,
  color: colors.text,
  whiteSpace: "nowrap",
};

const numberCell: React.CSSProperties = { ...textCell, textAlign: "right" };
