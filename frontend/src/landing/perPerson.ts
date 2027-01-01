// The sum for a family on /cs/kolik-ryze-testovin-a-masa-na-osobu. The grams stand only in the
// page's table (one row per food, one cell per age, the youngest first), so the two cannot differ.

/** What somebody typed as a number of people: nothing and nonsense are nobody. */
export function people(typed: string): number {
  const n = Math.trunc(Number(typed));
  return Number.isFinite(n) ? Math.min(50, Math.max(0, n)) : 0;
}

export function sumForTheFamily(doc: Document): void {
  const section = doc.getElementById("vypocet");
  const list = doc.getElementById("together");
  const inputs = [0, 1, 2, 3].map((i) => doc.getElementById(`eaters-${i}`) as HTMLInputElement | null);
  if (!section || !list || inputs.includes(null)) return;
  const show = () => {
    const eaters = inputs.map((input) => people(input?.value ?? ""));
    list.replaceChildren(
      ...[...doc.querySelectorAll("tr[data-per-person]")].map((row) => {
        const item = doc.createElement("li");
        const food = doc.createElement("span");
        const grams = doc.createElement("strong");
        food.textContent = row.querySelector("th")?.textContent ?? "";
        grams.textContent = `${[...row.querySelectorAll("td")].reduce((sum, cell, i) => sum + Number(cell.textContent) * (eaters[i] ?? 0), 0)} g`;
        item.append(food, grams);
        return item;
      }),
    );
  };
  for (const input of inputs) input?.addEventListener("input", show);
  show();
  section.hidden = false;
}

sumForTheFamily(document);
