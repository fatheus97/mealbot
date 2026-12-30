import { count, percent } from "./numbers";
import { colors } from "./theme";

export interface Share {
  label: string;
  value: number;
  note?: string;
}

/** Parts of one whole, the biggest first: a name, a bar, the number and its share. */
export function ShareBars({ rows, formatValue = count }: { rows: Share[]; formatValue?: (v: number) => string }) {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const all = sorted.reduce((sum, r) => sum + r.value, 0);
  const biggest = Math.max(...sorted.map((r) => r.value), 0);
  if (sorted.length === 0) return <div style={{ color: colors.textMuted, fontSize: 13 }}>Nothing in this period</div>;
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
      {sorted.map((r) => (
        <li key={r.label} style={{ fontSize: 13, color: colors.textBody }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <span>{r.label}</span>
            <span>
              <strong style={{ color: colors.text }}>{formatValue(r.value)}</strong> · {percent(r.value, all)}
              {r.note && <span style={{ color: colors.textMuted }}> · {r.note}</span>}
            </span>
          </div>
          <div aria-hidden style={{ height: 8, marginTop: 4, background: colors.border, borderRadius: 4 }}>
            <div style={{ height: "100%", width: biggest ? `${(r.value / biggest) * 100}%` : 0, background: colors.accent, borderRadius: 4 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
