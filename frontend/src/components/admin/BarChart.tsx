import { useCallback, useState } from "react";
import { count, niceTop, short } from "./numbers";
import { colors } from "./theme";

export interface BarPart {
  name: string;
  value: number;
  color: string;
}

export interface Bar {
  label: string;
  /** A shorter name for under the bar. */
  tick?: string;
  value: number;
  /** The bar split into parts that add up to `value`, the same ones in every bar. */
  parts?: BarPart[];
  /** More to say about it when it is pointed at. */
  note?: string;
}

interface BarChartProps {
  data: Bar[];
  /** What the bars measure: names the chart and stands over its axis. */
  title: string;
  color?: string;
  height?: number;
  formatValue?: (v: number) => string;
}

const AXIS = 44;
/** The pixels the longest of the texts takes at 11 px. */
const widthOf = (texts: string[]) => Math.max(...texts.map((t) => t.length * 6.2 - (t.match(/[\s,]/g)?.length ?? 0) * 3.2));
/** Before the first measurement, and in tests: a chart across a computer's screen. */
const UNMEASURED = 1000;

function useWidth() {
  const [width, setWidth] = useState(UNMEASURED);
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Columns with their numbers written down: an axis, the value on top of each bar
 * (where bars are too thin for that, on the highest one), and the exact figures in a
 * table under the chart. Pointing at or tapping a bar only repeats them.
 */
export function BarChart({ data, title, color = colors.accent, height = 160, formatValue = count }: BarChartProps) {
  const [plot, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  if (data.every((d) => d.value === 0)) {
    return (
      <div
        style={{
          height: height / 2, display: "flex", alignItems: "center", justifyContent: "center",
          color: colors.textMuted, fontSize: 13, border: `1px dashed ${colors.border}`, borderRadius: 6,
        }}
      >
        Nothing in this period
      </div>
    );
  }
  const top = niceTop(Math.max(...data.map((d) => d.value)));
  const room = width / data.length;
  const numbered = room >= widthOf(data.map((d) => short(d.value))) + 3;
  const highest = data.reduce((best, d, i) => (d.value > data[best].value ? i : best), 0);
  const labelEvery = Math.ceil((widthOf(data.map((d) => d.tick ?? d.label)) + 8) / room);
  const parts = data[0].parts;
  const shown = at === null ? undefined : data[at];

  return (
    <figure style={{ margin: 0 }} aria-label={title}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem 1rem", fontSize: 12, color: colors.textBody }}>
        <span>{title}</span>
        {parts?.map((p) => (
          <span key={p.name} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: p.color }} />
            {p.name}
          </span>
        ))}
      </div>

      <div ref={plot} aria-hidden style={{ position: "relative", height, margin: `22px 8px 0 ${AXIS}px` }}>
        {[1, 0.5, 0].map((share) => (
          <div
            key={share}
            style={{
              position: "absolute", left: 0, right: 0, bottom: `${share * 100}%`,
              borderBottom: `1px solid ${share === 0 ? colors.borderStrong : colors.border}`,
            }}
          >
            <span
              style={{
                position: "absolute", right: "100%", bottom: -7, width: AXIS - 6, marginRight: 6, textAlign: "right",
                fontSize: 11, lineHeight: "14px", color: colors.textMuted, fontVariantNumeric: "tabular-nums",
              }}
            >
              {short(top * share)}
            </span>
          </div>
        ))}

        <div style={{ position: "absolute", inset: 0, display: "flex" }} onPointerLeave={() => setAt(null)}>
          {data.map((d, i) => (
            <div
              key={`${d.label} ${i}`}
              data-bar={d.label}
              onPointerEnter={() => setAt(i)}
              onClick={() => setAt(i)}
              style={{ flex: 1, minWidth: 0, position: "relative", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end" }}
            >
              {d.value > 0 && (numbered || i === highest) && (
                <span style={{ fontSize: 11, lineHeight: "14px", color: colors.text, whiteSpace: "nowrap" }}>{short(d.value)}</span>
              )}
              <div
                style={{
                  width: "70%", maxWidth: 28, height: `${(d.value / top) * 100}%`, minHeight: d.value > 0 ? 2 : 0, flexShrink: 0,
                  borderRadius: "4px 4px 0 0", overflow: "hidden", display: "flex", flexDirection: "column-reverse", gap: d.parts && 2,
                  background: d.parts ? undefined : color, opacity: at === null || at === i ? 1 : 0.55,
                }}
              >
                {d.parts?.filter((p) => p.value > 0).map((p) => (
                  <div key={p.name} style={{ flex: `${p.value} 1 0`, background: p.color }} />
                ))}
              </div>
              {i % labelEvery === 0 && (
                <span style={{ position: "absolute", top: "100%", marginTop: 6, fontSize: 11, lineHeight: "14px", color: colors.textMuted, whiteSpace: "nowrap" }}>
                  {d.tick ?? d.label}
                </span>
              )}
            </div>
          ))}
        </div>

        {shown && at !== null && (
          // What is left of the width stands before and after it in the bar's proportion,
          // so it goes along with the bars and never leaves the chart.
          <div style={{ position: "absolute", left: 0, right: 0, bottom: "100%", marginBottom: -8, zIndex: 1, pointerEvents: "none", display: "flex" }}>
            <div style={{ flex: `${at} 1 0` }} />
            <div
              data-testid="bar-tip"
              style={{ background: colors.text, color: colors.card, borderRadius: 6, padding: "6px 10px", fontSize: 12, lineHeight: 1.5 }}
            >
              <strong style={{ fontSize: 14 }}>{formatValue(shown.value)}</strong> {shown.label}
              {shown.parts?.map((p) => <div key={p.name}>{formatValue(p.value)} {p.name}</div>)}
              {shown.note && <div>{shown.note}</div>}
            </div>
            <div style={{ flex: `${data.length - 1 - at} 1 0` }} />
          </div>
        )}
      </div>

      <details style={{ marginTop: 30, fontSize: 13, color: colors.textBody }}>
        <summary style={{ cursor: "pointer", width: "fit-content" }}>All numbers</summary>
        <div style={{ overflowX: "auto", maxHeight: 260, marginTop: 6 }}>
          <table style={{ borderCollapse: "collapse", fontVariantNumeric: "tabular-nums" }}>
            <thead>
              <tr>
                <th style={{ ...cell, textAlign: "left" }}>When</th>
                {parts?.map((p) => <th key={p.name} style={cell}>{p.name}</th>)}
                <th style={cell}>{parts ? "Together" : title}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((d, i) => (
                <tr key={`${d.label} ${i}`}>
                  <td style={{ ...cell, textAlign: "left" }}>{d.label}</td>
                  {d.parts?.map((p) => <td key={p.name} style={cell}>{formatValue(p.value)}</td>)}
                  <td style={cell}>{formatValue(d.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

const cell: React.CSSProperties = {
  padding: "3px 12px 3px 0", textAlign: "right", whiteSpace: "nowrap", fontWeight: 400,
  borderBottom: `1px solid ${colors.border}`,
};
