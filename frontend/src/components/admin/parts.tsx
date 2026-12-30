// What every tab of the admin is put together from.
import type { CSSProperties, ReactNode } from "react";
import { colors, cardStyle, sectionTitleStyle } from "./theme";

// The hint sits BESIDE the title/label, never inside it: inside the uppercase
// label the bubble would inherit textTransform, and inside the <h3> its button
// label would join the heading's accessible name.
const hintedTitleRow: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };

export function StatCard({ label, value, sub, hint }: { label: string; value: string; sub?: ReactNode; hint?: ReactNode }) {
  return (
    <div style={cardStyle}>
      {/* Height pinned to the label's own line box (12px at line-height 18px) so a
          taller hint icon (24px on touch) overflows into the padding instead of
          growing the row and pushing this card's value below its neighbours'. */}
      <div style={{ ...hintedTitleRow, minHeight: 18, lineHeight: "18px" }}>
        <div style={{ fontSize: 12, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.4 }}>
          {label}
        </div>
        {hint && <div style={{ height: 18, display: "flex", alignItems: "center" }}>{hint}</div>}
      </div>
      <div style={{ fontSize: 26, fontWeight: 700, color: colors.text, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

export function StatRow({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "0.75rem" }}>
      {children}
    </div>
  );
}

export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section style={{ marginTop: "1.75rem" }}>
      <div style={{ ...hintedTitleRow, marginBottom: "0.75rem" }}>
        <h3 style={{ ...sectionTitleStyle, margin: 0 }}>{title}</h3>
        {hint}
      </div>
      {children}
    </section>
  );
}

export function QueryState({ isLoading, error, children }: { isLoading: boolean; error: unknown; children: ReactNode }) {
  if (isLoading) return <div style={{ color: colors.textMuted, fontSize: 13 }}>Loading…</div>;
  if (error)
    return (
      <div style={{ color: colors.danger, fontSize: 13 }}>
        Failed to load. {error instanceof Error ? error.message : ""}
      </div>
    );
  return <>{children}</>;
}

/** One of a few choices, all in sight. */
export function Choice<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} style={{ display: "inline-flex", border: `1px solid ${colors.borderStrong}`, borderRadius: 6, overflow: "hidden" }}>
      {options.map(([id, name]) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === value}
          onClick={() => onChange(id)}
          style={{
            border: "none", padding: "0.45rem 0.9rem", fontSize: 13, cursor: "pointer",
            background: id === value ? colors.accent : colors.card, color: id === value ? colors.card : colors.textBody,
          }}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
