// The unit a fridge item is shown and typed in (StockItem.unit, ledger Q85 A).
//
// Display only, like pieces.ts: quantity_grams stays the stored amount and the
// only thing any arithmetic reads (FIFO, merge, shopping). "ml" is the grams
// number as millilitres (1 ml = 1 g, which the scan already assumes); "ks" is
// quantity_grams / piece_grams pieces.
import type { I18n, TranslationKey } from "../i18n";
import { formatNumber } from "../i18n/localeFormat";
import type { FridgeUnit, StockItem, Tin } from "../types";
import { PIECE_WEIGHTS_G, tinText } from "./pieces";

export const FRIDGE_UNITS: readonly FridgeUnit[] = ["g", "ml", "ks"];

/** The server's bound on one piece (plan_models.MAX_PIECE_GRAMS). */
export const MAX_PIECE_GRAMS = 5000;

export const UNIT_LABEL: Readonly<Record<FridgeUnit, TranslationKey>> = {
  g: "unit.g",
  ml: "unit.ml",
  ks: "unit.ks",
};

/** The unit an amount is shown in: its own, except pieces with no weight,
 *  which have nothing to count by and read as grams. Absent is grams. */
export function shownUnit(unit: FridgeUnit | undefined, pieceGrams: number | null | undefined): FridgeUnit {
  if (unit === "ks") return pieceGrams ? "ks" : "g";
  return unit ?? "g";
}

/** `grams` in `unit`: the same number for g and ml, pieces for ks. */
export function inUnit(grams: number, unit: FridgeUnit, pieceGrams: number | null | undefined): number {
  return unit === "ks" && pieceGrams ? grams / pieceGrams : grams;
}

/** A typed amount as a number, with a dot or the comma a Czech phone's keypad
 *  has. 0 for an empty or unfinished one, null for anything else. */
export function parseAmount(text: string): number | null {
  return /^\d*[.,]?\d*$/.test(text) ? Number(text.replace(",", ".")) || 0 : null;
}

/** An amount typed in `unit`, back in grams: what a save stores. */
export function toGrams(amount: number, unit: FridgeUnit, pieceGrams: number | null | undefined): number {
  return unit === "ks" && pieceGrams ? amount * pieceGrams : amount;
}

/** What a quantity field shows for `grams`: the number as before for g and
 *  ml, pieces to one decimal. A dot and no grouping, so it parses back. */
export function inputValue(grams: number, unit: FridgeUnit, pieceGrams: number | null | undefined): string {
  const n = inUnit(grams, unit, pieceGrams);
  return unit === "ks" && pieceGrams ? String(Math.round(n * 10) / 10) : String(n);
}

/** "250 g", "1000 ml", "6 ks" ("6 pcs"): grams and ml whole, as the fridge
 *  showed grams before; pieces to at most one decimal in the UI's language
 *  ("2,5 ks"). Pieces of a tinned food are its tins: "2 cans (480 g drained)". */
export function formatStockAmount(
  grams: number,
  unit: FridgeUnit | undefined,
  pieceGrams: number | null | undefined,
  { t, tn, locale }: Pick<I18n, "t" | "tn" | "locale">,
  tin?: Tin,
): string {
  const shown = shownUnit(unit, pieceGrams);
  if (tin && shown === "ks") {
    // Tins as heavy as the whole one: somebody typed what the label says, so
    // nothing here may call that weight drained (Tin.says_drained in tins.py).
    const typedWhole = Math.abs((pieceGrams ?? 0) - tin.total_grams) <= 0.1 * tin.total_grams;
    const shownTin = typedWhole ? { ...tin, grams: tin.total_grams } : tin;
    return tinText(Math.round(inUnit(grams, shown, pieceGrams) * 10) / 10, grams, shownTin, { tn });
  }
  const n = shown === "ks" ? formatNumber(inUnit(grams, shown, pieceGrams), locale, 1) : String(Math.round(grams));
  return `${n} ${t(UNIT_LABEL[shown])}`;
}

/** "2 × 100 g" for a row of several whole packs, null for one pack, a part of
 *  one, a size nobody knows, and pieces that are packs themselves ("4 ks"). */
export function packsText(
  item: Pick<StockItem, "quantity_grams" | "unit" | "piece_grams" | "pack_grams">,
  i18n: Pick<I18n, "t" | "tn" | "locale">,
): string | null {
  const pack = item.pack_grams;
  if (!pack || (item.unit === "ks" && pack === item.piece_grams)) return null;
  const n = item.quantity_grams / pack;
  if (!(Math.round(n) >= 2) || Math.abs(n - Math.round(n)) > 0.02) return null;
  return `${Math.round(n)} × ${formatStockAmount(pack, item.unit === "ml" ? "ml" : "g", null, i18n)}`;
}

/** The typical weight of one piece when the name IS a key of PIECE_WEIGHTS_G.
 *  That table is keyed by canonical English names, so a Czech name ("vejce")
 *  never matches; an exact match only, never a guess (null). */
export function knownPieceGrams(name: string): number | null {
  const key = name.trim().toLowerCase();
  return Object.hasOwn(PIECE_WEIGHTS_G, key) ? PIECE_WEIGHTS_G[key] : null;
}
