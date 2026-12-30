// Numbers as the Usage and Costs tabs write them: the Czech way throughout, so that
// "175 569" tokens and "5,30 Kč" on one screen cannot be read by two rules.

const whole = new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 0 });
const upToOne = new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 1 });
const crowns = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "CZK" });
const wholeCrowns = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "CZK", maximumFractionDigits: 0 });

export const count = (n: number) => whole.format(n);

/** Hellers only where they say something. */
export const czk = (n: number) => (Math.abs(n) >= 100 ? wholeCrowns : crowns).format(n);

/** For a chart's axis and the tops of its bars. */
export function short(n: number): string {
  const size = Math.abs(n);
  if (size >= 1e6) return `${upToOne.format(n / 1e6)}M`;
  if (size >= 1e3) return `${upToOne.format(n / 1e3)}k`;
  if (size >= 10 || Number.isInteger(n)) return whole.format(n);
  return size >= 0.1 ? upToOne.format(n) : n.toLocaleString("cs-CZ", { maximumSignificantDigits: 1 });
}

/** A cell of the income statement: whole crowns, a zero as a zero. */
export function statement(n: number): string {
  if (n !== 0 && Math.abs(n) < 0.5) return n > 0 ? "< 1" : "> −1";
  return whole.format(n).replace("-", "−");
}

export function percent(part: number, of: number): string {
  if (of === 0) return "0 %";
  const share = (part / of) * 100;
  return `${share > 0 && share < 1 ? "< 1" : whole.format(share)} %`;
}

const at = (day: string) => new Date(`${day}T00:00:00Z`);
export const day = (iso: string) =>
  at(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const fullDay = (iso: string) =>
  at(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const month = (iso: string) =>
  at(iso).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** The first days of the months from `iso`'s on. */
export function monthsFrom(iso: string, howMany: number): string[] {
  const [y, m] = iso.split("-").map(Number);
  return Array.from({ length: howMany }, (_, i) =>
    new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 10));
}

/** How many months lie between two, the later one counted. */
export function monthsBetween(from: string, to: string): number {
  const index = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
  return index(to) - index(from);
}

/** The top of an axis: the next round number, with a round half too. */
export function niceTop(max: number): number {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((k) => k * step).find((top) => top >= max * 0.999) ?? max;
}
