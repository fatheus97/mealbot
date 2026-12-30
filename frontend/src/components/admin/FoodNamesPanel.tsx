import { type CSSProperties, type FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { decideFoodName, fetchFoodNames } from "../../api";
import type { FoodNameRow, FoodNamesResponse } from "../../types";
import { colors } from "./theme";

const KEY = ["admin", "food-names"];

/**
 * The Food names admin tab: what scans read and our table lacks, and names
 * somebody said we got wrong (backend services/food_names). One decision works in
 * every kitchen from the next scan on.
 */
export function FoodNamesPanel() {
  const query = useQuery({ queryKey: KEY, queryFn: fetchFoodNames });
  if (query.isLoading) return <div style={muted}>Loading…</div>;
  if (query.error || !query.data) {
    return <div role="alert" style={{ ...muted, color: colors.danger }}>Failed to load the food names.</div>;
  }
  const { rows, total } = query.data;
  return (
    <div>
      <p style={{ ...muted, margin: "0 0 1rem", maxWidth: 640 }}>
        Write what the fridge should call each food: general enough that a recipe can ask for it, exact where
        it cooks differently. Save it unchanged when the name is right. It works from the next scan on, for
        everybody; food already in a fridge keeps its name. A name marked as not food stays in a scan as it was
        read, and nobody is asked about it again.
      </p>
      {rows.length === 0 ? (
        <div style={muted}>Nothing waits for you.</div>
      ) : (
        <>
          <div style={{ ...muted, marginBottom: "0.5rem" }}>
            {total > rows.length ? `${rows.length} of ${total} waiting` : `${total} waiting`}
          </div>
          <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {rows.map((row) => <NameRow key={`${row.lang} ${row.name}`} row={row} />)}
          </ul>
        </>
      )}
    </div>
  );
}

function NameRow({ row }: { row: FoodNameRow }) {
  const queryClient = useQueryClient();
  const [shelf, setShelf] = useState(row.shelf);
  const save = useMutation({
    mutationFn: (name: string | null) => decideFoodName(row.lang, row.name, name),
    // Off the list at once: a long queue is one tap after another.
    onSuccess: () => {
      const left = queryClient.setQueryData<FoodNamesResponse>(KEY, (old) =>
        old && { rows: old.rows.filter((r) => r.lang !== row.lang || r.name !== row.name), total: old.total - 1 });
      if (left?.rows.length === 0 && left.total > 0) void queryClient.invalidateQueries({ queryKey: KEY });
    },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Enter goes on to the next name; this row is about to go.
    e.currentTarget.closest("li")?.nextElementSibling?.querySelector("input")?.focus();
    save.mutate(shelf);
  };
  const facts = [
    row.lang === "cs" ? "Czech" : "English",
    row.seen > 0 && `scanned ${row.seen}×`,
    row.bad > 0 && `${row.bad} said wrong`,
    row.good > 0 && `${row.good} said right`,
  ].filter(Boolean);
  return (
    <li style={{ padding: "0.6rem 0", borderBottom: `1px solid ${colors.border}` }}>
      <div style={{ color: colors.text, fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{row.name}</div>
      <div style={{ ...muted, fontSize: 12 }}>{facts.join(" · ")}</div>
      <form onSubmit={submit} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
        <input
          type="text"
          value={shelf}
          maxLength={100}
          onChange={(e) => setShelf(e.target.value)}
          aria-label={`In the fridge: ${row.name}`}
          style={input}
        />
        <button type="submit" disabled={save.isPending || !shelf.trim()} style={primary}>Save</button>
        <button type="button" disabled={save.isPending} onClick={() => save.mutate(null)} style={plain}>
          Not food
        </button>
      </form>
      {save.error && <div role="alert" style={{ color: colors.danger, fontSize: 13, marginTop: 4 }}>{save.error.message}</div>}
    </li>
  );
}

const muted: CSSProperties = { color: colors.textMuted, fontSize: 13 };
const input: CSSProperties = {
  flex: "1 1 200px",
  minWidth: 0,
  minHeight: 44,
  padding: "0 0.6rem",
  border: `1px solid ${colors.borderStrong}`,
  borderRadius: 6,
  fontSize: 16, // below 16 an iPhone zooms in
  background: colors.card,
  color: colors.text,
  boxSizing: "border-box",
};
const plain: CSSProperties = {
  minHeight: 44,
  padding: "0 0.9rem",
  border: `1px solid ${colors.borderStrong}`,
  borderRadius: 6,
  background: colors.card,
  color: colors.textBody,
  fontSize: 14,
  cursor: "pointer",
};
const primary: CSSProperties = { ...plain, background: colors.accent, borderColor: colors.accent, color: colors.card };
