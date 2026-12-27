import { describe, it, expect } from 'vitest';
import { makeI18n } from '../i18n';
import { PIECE_WEIGHTS_G, pieceCount, formatAmount, tinCount } from './pieces';

const en = makeI18n('en');

describe('pieceCount', () => {
  it('converts a clean multiple into whole items', () => {
    expect(pieceCount('egg', 100)).toBe(2); // 50g each
    expect(pieceCount('egg', 50)).toBe(1);
    expect(pieceCount('onion', 220)).toBe(2); // 110g each
  });

  it('tolerates real-produce variation around the typical weight', () => {
    // A "medium onion" is a range, not a constant, so ±20% still reads as one.
    expect(pieceCount('onion', 95)).toBe(1);
    expect(pieceCount('onion', 130)).toBe(1);
  });

  it('falls back to grams when the amount is not a whole number of items', () => {
    // Half an onion is exactly the case where grams are the honest answer.
    expect(pieceCount('onion', 55)).toBeNull();
    expect(pieceCount('egg', 75)).toBeNull(); // 1.5 eggs
  });

  // The trust boundary: canonical_name reaches this from client-submitted
  // PlannedMeals (Cook Now / edit / favorite), not only from the LLM. Every
  // unrecognised value takes the same path and renders grams — there is no
  // branch where an unknown key produces a number.
  it('returns null for anything not in the table', () => {
    expect(pieceCount('flour', 500)).toBeNull();
    expect(pieceCount('definitely not a food', 100)).toBeNull();
    expect(pieceCount('', 100)).toBeNull();
    expect(pieceCount(null, 100)).toBeNull();
    expect(pieceCount(undefined, 100)).toBeNull();
    expect(pieceCount('__proto__', 100)).toBeNull();
    expect(pieceCount('constructor', 100)).toBeNull();
  });

  it('rejects non-finite and non-positive amounts', () => {
    expect(pieceCount('egg', 0)).toBeNull();
    expect(pieceCount('egg', -50)).toBeNull();
    expect(pieceCount('egg', NaN)).toBeNull();
    expect(pieceCount('egg', Infinity)).toBeNull();
  });

  it('gives up rather than showing an implausible pile of items', () => {
    // "47 eggs" reads like a misparse; grams are clearer at that scale.
    expect(pieceCount('egg', 50 * 24)).toBe(24);
    expect(pieceCount('egg', 50 * 25)).toBeNull();
    // Below one whole item is a fraction, not a count.
    expect(pieceCount('onion', 20)).toBeNull();
  });
});

describe('formatAmount', () => {
  it('shows grams when the preference is off, even for a countable', () => {
    const a = formatAmount(100, { canonical_name: 'egg' }, false, en);
    expect(a.text).toBe('100 g');
    expect(a.isPieces).toBe(false);
  });

  it('shows pieces when the preference is on and the amount maps cleanly', () => {
    const a = formatAmount(100, { canonical_name: 'egg' }, true, en);
    expect(a.text).toBe('2 pcs');
    expect(a.isPieces).toBe(true);
    // The exact grams stay available — the count is an approximation, the
    // grams are the real stored quantity.
    expect(a.exactGrams).toBe('100 g');
  });

  it('falls back to grams with the preference on but no clean mapping', () => {
    expect(formatAmount(500, { canonical_name: 'flour' }, true, en).text).toBe('500 g');
    expect(formatAmount(75, { canonical_name: 'egg' }, true, en).text).toBe('75 g');
    expect(formatAmount(240, { canonical_name: null }, true, en).text).toBe('240 g');
  });

  it('names the units in the language of the app, as the fridge does', () => {
    const cs = makeI18n('cs');
    expect(formatAmount(100, { canonical_name: 'egg' }, true, cs).text).toBe('2 ks');
    expect(formatAmount(500, { canonical_name: 'flour' }, true, cs).text).toBe('500 g');
  });

  it('rounds grams for display', () => {
    expect(formatAmount(123.4, { canonical_name: null }, true, en).text).toBe('123 g');
  });
});

describe('tinned food', () => {
  const beans = { grams: 240, total_grams: 400 };
  const tomatoes = { grams: 400, total_grams: 400 };
  const cs = makeI18n('cs');

  it('reads in tins and says that the weight is drained, whatever the setting', () => {
    expect(formatAmount(480, { tin: beans }, false, cs).text).toBe('2 plechovky (480 g po slití)');
    expect(formatAmount(1200, { tin: beans }, false, cs).text).toBe('5 plechovek (1200 g po slití)');
    expect(formatAmount(240, { tin: beans }, true, en).text).toBe('1 can (240 g drained)');
    // Used with its juice: nothing is drained.
    expect(formatAmount(800, { tin: tomatoes }, false, en).text).toBe('2 cans (800 g)');
  });

  it('gives the weight alone when it is not whole tins', () => {
    expect(formatAmount(360, { tin: beans }, false, cs).text).toBe('360 g po slití');
    expect(formatAmount(200, { tin: tomatoes }, false, cs).text).toBe('200 g');
  });

  it('counts a tin of nearly that size as one, and never 400 g of beans as two', () => {
    expect(tinCount(265, beans)).toBe(1);
    expect(tinCount(400, beans)).toBeNull();
    expect(tinCount(20, beans)).toBeNull();
  });
});

describe('the weight table', () => {
  it('is keyed the same way canonical_name is normalized', () => {
    // The backend lowercases and trims canonical_name, so a key that isn't
    // already in that form could never be matched.
    for (const key of Object.keys(PIECE_WEIGHTS_G)) {
      expect(key, `"${key}" must be lowercase and trimmed`).toBe(key.trim().toLowerCase());
    }
  });

  it('holds only plausible single-item weights', () => {
    for (const [key, grams] of Object.entries(PIECE_WEIGHTS_G)) {
      expect(Number.isFinite(grams), `${key} must be finite`).toBe(true);
      // A whole item people count out weighs more than a pinch and less than a
      // kilo; anything outside that is a typo, and a typo here silently
      // mis-counts someone's shopping list.
      expect(grams, `${key} = ${grams}g looks wrong`).toBeGreaterThanOrEqual(3);
      expect(grams, `${key} = ${grams}g looks wrong`).toBeLessThanOrEqual(500);
    }
  });
});
