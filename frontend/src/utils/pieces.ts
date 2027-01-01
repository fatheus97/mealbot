import type { I18n } from "../i18n";
import type { IngredientAmount, Tin } from "../types";

// Typical weight of ONE whole item, for showing "2 eggs" instead of "120 g".
//
// Display only. Grams remain the single stored quantity and the only thing any
// arithmetic touches — the FIFO fridge debit, cross-meal shopping aggregation
// and leftover portion scaling all read `quantity_grams` and are untouched by
// anything here. Nothing in this file can change what a plan buys or debits.
//
// Keyed on `canonical_name`, a lowercase-singular ENGLISH key. For the foods it
// knows the server sets it from its own table (app/core/piece_key.py, whose keys
// CI compares with this table), for the others the model supplies it. It has to be a separate key
// because `name` is written in the user's language, so a table keyed on names
// would only ever work in English — the same trap that left cook-mode timers
// dead in Czech (#318).
//
// TRUST BOUNDARY: `canonical_name` arrives from the client on the Cook Now,
// edit and favorite paths, not only from the LLM. So this is an exact lookup
// against the table below and nothing else: an unknown, absent or adversarial
// key takes the identical path and renders grams. There is no branch where an
// unrecognised value produces a number.
//
// The model proposes the NAME; the COUNT is derived here. That split is the
// point — a hallucinated count would be an unverifiable number the user reads,
// whereas a hallucinated name simply fails to match and falls back to grams.
//
// Weights are typical edible-portion weights for a medium item, of the kind
// USDA FoodData Central publishes as standard portions, rounded to 5 g. They
// are approximations by nature: a "medium onion" is a range, not a constant.
// PLAUSIBILITY_TOLERANCE below is what absorbs that — the table only has to be
// close enough to identify a whole-unit multiple, never to be exact.
export const PIECE_WEIGHTS_G: Readonly<Record<string, number>> = {
  // Eggs & dairy
  // The server rewrites a generated recipe to whole eggs of this weight
  // (backend/app/services/recipe_wording.py): change both together.
  egg: 55,
  // Alliums
  onion: 110,
  "red onion": 110,
  shallot: 40,
  "spring onion": 15,
  leek: 90,
  // Citrus
  lemon: 100,
  lime: 65,
  orange: 130,
  // Fruit
  apple: 180,
  banana: 120,
  pear: 180,
  avocado: 150,
  kiwi: 75,
  peach: 150,
  // Vegetables
  potato: 175,
  "sweet potato": 130,
  carrot: 60,
  tomato: 120,
  "cherry tomato": 17,
  "bell pepper": 120,
  chilli: 15,
  cucumber: 200,
  courgette: 195,
  zucchini: 195,
  aubergine: 230,
  eggplant: 230,
  mushroom: 20,
  "corn cob": 90,
  // Protein
  "chicken breast": 175,
  "chicken thigh": 115,
  sausage: 75,
  "bacon rasher": 25,
  // Bakery & staples
  "bread slice": 30,
  tortilla: 45,
  "burger bun": 60,
  bagel: 100,
};

// How far a computed count may sit from a whole number and still be shown as
// one. Deliberately generous: real produce varies by variety and size, so the
// table's job is only to identify the multiple. 20% of one item means a 110 g
// onion entry still reads "1 onion" anywhere from 88 g to 132 g, and falls back
// to grams outside that — which is the honest answer for "half an onion".
const PLAUSIBILITY_TOLERANCE = 0.2;

// Above this, a piece count stops being useful ("47 eggs") and starts looking
// like a misparse. Grams read better at that scale anyway.
const MAX_PLAUSIBLE_PIECES = 24;

/**
 * Whole-item count for `grams` of `canonicalName`, or null when pieces do not
 * apply — unknown key, non-finite or non-positive grams, or an amount that is
 * not close enough to a whole number of items.
 *
 * Null is the safe answer and every uncertain case returns it: the caller shows
 * grams, which is always correct.
 */
export function pieceCount(
  canonicalName: string | null | undefined,
  grams: number,
): number | null {
  if (!canonicalName) return null;
  if (!Number.isFinite(grams) || grams <= 0) return null;

  // Object.hasOwn, not a bare index: the key is attacker-influenced, and
  // `PIECE_WEIGHTS_G["__proto__"]` or `["constructor"]` would otherwise return
  // an inherited object. The numeric guard below happens to reject those too,
  // but relying on that is a subtlety one refactor away from being a hole.
  if (!Object.hasOwn(PIECE_WEIGHTS_G, canonicalName)) return null;
  const perPiece = PIECE_WEIGHTS_G[canonicalName];
  if (!Number.isFinite(perPiece) || perPiece <= 0) return null;

  const exact = grams / perPiece;
  const nearest = Math.round(exact);
  if (nearest < 1 || nearest > MAX_PLAUSIBLE_PIECES) return null;
  // Relative to the count, so the allowance scales with how many items there
  // are rather than letting a 6-item error hide inside a large absolute slack.
  if (Math.abs(exact - nearest) > PLAUSIBILITY_TOLERANCE * nearest) return null;
  return nearest;
}

/** Whether an amount of this food is shown by the piece: when the setting says
 *  so, and eggs always, because nobody weighs an egg. */
export function countsPieces(canonicalName: string | null | undefined, showPieces: boolean): boolean {
  return showPieces || canonicalName === "egg";
}

/** `grams` in whole tins, or null when they are not near a whole number of them.
 *  A fifth of ONE tin, however many there are: 400 g of beans is not two tins. */
export function tinCount(grams: number, tin: Tin): number | null {
  const nearest = Math.round(grams / tin.grams);
  return nearest >= 1 && Math.abs(grams / tin.grams - nearest) <= PLAUSIBILITY_TOLERANCE ? nearest : null;
}

/** "2 cans (480 g drained)", "1 can (400 g)". */
export function tinText(count: number, grams: number, tin: Tin, { tn }: Pick<I18n, "tn">): string {
  const key = tin.grams < tin.total_grams ? "tin.drained" : "tin.whole";
  return tn(key, count, { grams: Math.round(grams) });
}

// Fresh herbs. Basil, coriander and dill are dried or ground ones where the name does not say fresh.
const HERB = /^(?!.*dried)(?:(?:.* )?(?:parsley|cilantro|chives?|mint)|(?=.*(?:fresh|chopped|torn)).* (?:basil|coriander|dill))(?: lea(?:f|ves))?$/;
// What a cook takes by the spoon, by the last word of the English name, and the
// grams one tablespoon holds. The steps of a recipe say spoons for the same
// foods with the same weights (backend/prompts/_steps.jinja), so the list never
// disagrees with the step. Flour, starch and powders are left out: a level
// spoon holds 8 g and a heaped one twice that.
const TABLESPOON_G: readonly (readonly [RegExp, number])[] = [
  [/(?:^| )(?:oil|butter|lard|ghee|margarine|juice|vinegar|sauce|paste|mustard|mayonnaise|ketchup|extract)$/, 15],
  [/(?:^| )(?:honey|syrup|molasses|treacle)$/, 21],
  [/(?:^| )sugar$/, 12.6],
  [HERB, 4.7],
  [/^(?!.*dried)(?=.*fresh).* (?:thyme|rosemary)(?: lea(?:f|ves))?$/, 6.3],
];
// The same sizes, and the same way to the nearest, as app/services/spoons.py.
const SPOONS = [["tea", 0.5], ["tea", 1], ["tea", 1.5], ["tea", 2], ["tea", 2.5], ["table", 1], ["table", 1.5], ["table", 2], ["table", 2.5], ["table", 3]] as const;
const CLOVE_G = 5;
const GINGER_CM_G = 5;
const HANDFUL_G = { from: 8, to: 20 };

/** Garlic by the clove. Never "4 pcs", on a shopping list or in the fridge: that is four heads. */
function cloveText(grams: number, name: string | null | undefined, { tn }: Pick<I18n, "tn">, most: number): string | null {
  if (name !== "garlic" && name !== "garlic clove") return null;
  const cloves = Math.round(grams / CLOVE_G);
  return cloves >= 1 && cloves <= most ? tn("spoon.cloves", cloves, { grams: Math.round(grams) }) : null;
}

/** "2 tbsp (30 g)" for a small amount of oil, "2 cloves (10 g)" for garlic,
 *  "2 cm (10 g)" for ginger, "a handful (15 g)" for fresh herbs, or null when no spoon comes near it. Grams stay beside it: they are what the
 *  fridge and the shopping list count with. */
function spoonText(grams: number, name: string, { t, tn }: Pick<I18n, "t" | "tn">): string | null {
  const vars = { grams: Math.round(grams) };
  const cloves = cloveText(grams, name, { tn }, 6);
  if (cloves) return cloves;
  if (/^(?:fresh )?ginger(?: root)?$/.test(name)) {
    const length = Math.round(grams / GINGER_CM_G);
    return length >= 1 && length <= 6 ? `${length} cm (${vars.grams} ${t("unit.g")})` : null;
  }
  if (HERB.test(name) && grams >= HANDFUL_G.from) return grams <= HANDFUL_G.to ? t("spoon.handful", vars) : null;
  const tablespoon = TABLESPOON_G.find(([foods]) => foods.test(name))?.[1];
  if (!tablespoon) return null;
  const weight = ([spoon, n]: (typeof SPOONS)[number]) => n * (spoon === "tea" ? tablespoon / 3 : tablespoon);
  const miss = (spoon: (typeof SPOONS)[number]) => Math.abs(weight(spoon) - grams) / weight(spoon);
  const best = SPOONS.reduce((a, b) => (miss(b) < miss(a) ? b : a));
  if (!(miss(best) <= PLAUSIBILITY_TOLERANCE + 0.001)) return null; // NaN too
  if (best[1] === 0.5) return t("spoon.halfTea", vars);
  return tn(best[0] === "tea" ? "spoon.tea" : "spoon.table", best[1], vars);
}

/** An amount in a recipe somebody cooks from: by the spoon where one would be
 *  used, otherwise as everywhere else. A shopping list keeps formatAmount.
 *  Oil and butter are not counted, so they carry no `canonical_name`: their
 *  English name is `name_en`, or `name` itself in an English recipe. */
export function formatRecipeAmount(
  grams: number,
  food: Parameters<typeof formatAmount>[1] & Partial<Pick<IngredientAmount, "name" | "name_en">>,
  showPieces: boolean,
  i18n: Pick<I18n, "t" | "tn">,
): ReturnType<typeof formatAmount> {
  const amount = formatAmount(grams, food, showPieces, i18n);
  const spoons = food.tin ? null : spoonText(grams, (food.name_en ?? food.name ?? food.canonical_name ?? "").trim().toLowerCase(), i18n);
  return spoons ? { ...amount, text: spoons, isPieces: false } : amount;
}

/**
 * How to render an amount: tins for a tinned food, whatever the setting says,
 * because a label gives two weights and the grams alone do not say which; a
 * piece count when one applies and countsPieces says so; otherwise
 * rounded grams. Returns both so callers can keep the
 * exact grams visible somewhere (a title attribute), since the count is an
 * approximation and the grams are the real stored value. The units read as the
 * fridge writes them (formatStockAmount), in the user's language.
 */
export function formatAmount(
  grams: number,
  { canonical_name: canonicalName, tin }: Pick<IngredientAmount, "canonical_name" | "tin">,
  showPieces: boolean,
  { t, tn }: Pick<I18n, "t" | "tn">,
): { text: string; exactGrams: string; isPieces: boolean } {
  const exactGrams = `${Math.round(grams)} ${t("unit.g")}`;
  if (tin) {
    const tins = tinCount(grams, tin);
    const part = tin.grams < tin.total_grams ? t("tin.part", { grams: Math.round(grams) }) : exactGrams;
    return { text: tins ? tinText(tins, grams, tin, { tn }) : part, exactGrams, isPieces: false };
  }
  const cloves = showPieces ? cloveText(grams, canonicalName, { tn }, MAX_PLAUSIBLE_PIECES) : null;
  if (cloves) return { text: cloves, exactGrams, isPieces: false };
  if (!countsPieces(canonicalName, showPieces)) return { text: exactGrams, exactGrams, isPieces: false };

  const count = pieceCount(canonicalName, grams);
  if (count === null) return { text: exactGrams, exactGrams, isPieces: false };

  return { text: tn("unit.pieces", count), exactGrams, isPieces: true };
}
