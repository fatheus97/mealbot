import { describe, it, expect, beforeEach } from 'vitest';
import { makeI18n, interpolate, DICTIONARIES, type TranslationKey } from '.';
import { en } from './en';
import { MEAL_TYPES } from '../constants/mealTypes';
import { ALLERGENS, DIET_TYPES } from '../constants/dietary';
import type { FeedbackKind, NotCountedReason, PlanStatus } from '../types';
import { cs } from './cs';
import {
  useLocaleStore,
  detectLocale,
  mergePersistedLocale,
  DEFAULT_LOCALE,
  UI_LOCALES,
} from '../store/useLocaleStore';

describe('interpolate', () => {
  it('substitutes named placeholders', () => {
    expect(interpolate('sent to {email}', { email: 'a@b.c' })).toBe('sent to a@b.c');
  });

  it('substitutes numbers and repeated placeholders', () => {
    expect(interpolate('{n} of {n}', { n: 3 })).toBe('3 of 3');
  });

  it('leaves an unknown placeholder VISIBLE rather than blanking it', () => {
    // A hole in the sentence gets reported; a silent gap ships forever.
    expect(interpolate('hi {missing}', { other: 'x' })).toBe('hi {missing}');
  });

  it('does not resolve placeholders off Object.prototype', () => {
    // `vars` can carry server- or user-supplied values, so a bare index would
    // let `{constructor}` render a function body into the page.
    expect(interpolate('{constructor}', {})).toBe('{constructor}');
    expect(interpolate('{toString}', {})).toBe('{toString}');
  });

  it('returns the template untouched when there are no vars', () => {
    expect(interpolate('plain {x}')).toBe('plain {x}');
  });
});

describe('the texts', () => {
  it.each(['en', 'cs'] as const)('use no long dashes (%s)', (locale) => {
    // The disclaimer stays word for word as the landing page and the terms have it.
    const dashed = Object.entries(DICTIONARIES[locale]).filter(([key, text]) => key !== 'diet.screeningDisclaimer' && text.includes('—'));
    expect(dashed).toEqual([]);
  });
});

describe('t', () => {
  it('returns the English string for the English locale', () => {
    expect(makeI18n('en').t('auth.signIn')).toBe('Sign In');
  });

  it('returns the Czech string for the Czech locale', () => {
    expect(makeI18n('cs').t('auth.signIn')).toBe('Přihlásit se');
  });

  it('interpolates', () => {
    expect(makeI18n('en').t('auth.error.register', { supportEmail: 'x@y.z' })).toContain('x@y.z');
    expect(makeI18n('cs').t('auth.error.register', { supportEmail: 'x@y.z' })).toContain('x@y.z');
  });

  it('falls back to English when a locale is missing the key', () => {
    // Cannot happen through the type system — this guards the runtime path for
    // a stale persisted locale or a partially-deployed bundle.
    const missing = makeI18n('cs').t('does.not.exist' as TranslationKey);
    expect(missing).toBe('does.not.exist');
  });
});

describe('tn — plural selection', () => {
  it('picks English one/other', () => {
    const { tn } = makeI18n('en');
    expect(tn('time.minutes', 1)).toBe('1 minute');
    expect(tn('time.minutes', 2)).toBe('2 minutes');
    expect(tn('time.minutes', 0)).toBe('0 minutes');
  });

  it('picks all four Czech categories', () => {
    // The reason this app cannot get away with an `n === 1 ? a : b` helper.
    const { tn } = makeI18n('cs');
    expect(tn('time.minutes', 1)).toBe('1 minuta');   // one
    expect(tn('time.minutes', 3)).toBe('3 minuty');   // few  (2–4)
    expect(tn('time.minutes', 5)).toBe('5 minut');    // other (5+)
    expect(tn('time.minutes', 0)).toBe('0 minut');    // other
  });

  it('renders the numeral in the locale, not just the noun', () => {
    // Half-localized output is the trap: the right Czech noun beside an
    // English decimal point ("1.5 minuty") reads as translated and is not.
    expect(makeI18n('cs').tn('time.minutes', 1.5)).toBe('1,5 minuty'); // many
    expect(makeI18n('en').tn('time.minutes', 1.5)).toBe('1.5 minutes');
  });

  it('agrees with Intl.PluralRules rather than hardcoding the boundaries', () => {
    // Pins the mechanism, not the numbers: if the CLDR data ever moves, this
    // fails loudly instead of the app quietly using the wrong noun.
    const rules = new Intl.PluralRules('cs');
    expect(rules.select(1)).toBe('one');
    expect(rules.select(4)).toBe('few');
    expect(rules.select(5)).toBe('other');
  });

  it('exposes count as {count} without the caller passing it', () => {
    expect(makeI18n('en').tn('time.minutes', 7)).toBe('7 minutes');
  });

  it('keeps the formatted numeral even if a caller also passes count in vars', () => {
    // `count` is already positional, so passing it again in `vars` is habit
    // carried over from t() — not a request for the raw value. If vars won,
    // the plural CATEGORY would still be Czech while the numeral silently
    // reverted to an English decimal point: the exact half-localized string
    // the formatting above exists to prevent.
    expect(makeI18n('cs').tn('time.minutes', 1.5, { count: 1.5 })).toBe('1,5 minuty');
  });
});

describe('translation parity', () => {
  const enKeys = Object.keys(en) as TranslationKey[];

  it('every English key has a Czech translation', () => {
    // Redundant with the compiler (cs is typed as a complete Dictionary), kept
    // because the failure message here names the missing keys directly.
    const missing = enKeys.filter((k) => !(k in cs));
    expect(missing).toEqual([]);
  });

  it('Czech introduces no key that English does not define', () => {
    // Catches a typo'd Czech key, which would otherwise sit unused and
    // invisible while the English fallback rendered in its place.
    const extra = Object.keys(cs).filter(
      (k) => !(k in en) && !/_(zero|two|few|many)$/.test(k),
    );
    expect(extra).toEqual([]);
  });

  it('every locale uses the same placeholders in a given key', () => {
    // The bug this catches: a translator drops `{supportEmail}` and the
    // sentence ships telling the user to contact nobody.
    const holes = (s: string) => (s.match(/\{(\w+)\}/g) ?? []).sort();
    const mismatched = enKeys
      .filter((k) => holes(en[k]).join() !== holes(cs[k]).join())
      .map((k) => `${k}: en=${holes(en[k])} cs=${holes(cs[k])}`);
    expect(mismatched).toEqual([]);
  });

  it('no translation is left as the untranslated English string', () => {
    // Catches a copy-paste that never got translated. The allowlist is
    // deliberately explicit and deliberately annoying to extend: every entry is
    // a claim that two languages genuinely coincide, which is exactly the claim
    // a rushed translator makes about a word they simply did not translate.
    const SAME_IN_BOTH: TranslationKey[] = [
      'auth.busy', // "..." — punctuation
      'calendar.mealLabel', // "{date}, {type}, {status}: {name}" — placeholders and punctuation only
      'mealType.brunch', // loanword; Czech uses "brunch" too
      'diet.keto', // loanword
      'diet.paleo', // loanword
      'diet.dash', // acronym (Dietary Approaches to Stop Hypertension)
      'diet.halal', // loanword; Czech uses "halal" (cf. diet.kosher → "Košer")
      'cook.minutesAbbrev', // "min" — SI-style unit abbreviation
      'editor.grams', // "g" — SI unit symbol, identical in every language
      'nutrition.chipShort', // "≈ {kcal} kcal" — symbol, placeholder and unit only
      'nutrition.kcalUnit', // "kcal" — unit symbol, identical in every language
      'nutrition.kjUnit', // "kJ" — SI unit symbol
      'phoneHealth.google.title', // "Health Connect", a name Android does not translate
      'unit.g', // "g" — SI unit symbol, a fridge item's unit
      'unit.ml', // "ml" — SI unit symbol, a fridge item's unit
    ];
    const identical = enKeys.filter((k) => en[k] === cs[k]);
    expect(identical.sort()).toEqual([...SAME_IN_BOTH].sort());
  });
});

describe('Czech amounts', () => {
  it('puts the euro sign after the number, with a space', () => {
    // "€1" reads as foreign to a Czech eye; the paywall writes "4,99 €".
    const wrong = Object.entries(cs).filter(([, text]) => /€\s?\d|\d€/.test(text));
    expect(wrong).toEqual([]);
  });
});

describe('Czech date labels', () => {
  it('never use the statutory use-by or best-before words', () => {
    // Regulation 1169/2011 reserves „Spotřebujte do“ (use by) and „Minimální
    // trvanlivost do“ (best before) for the date printed on a pack. The app
    // stores one date, mostly an estimate, and does not know its kind, so its
    // labels stay neutral: „Datum“, „Odhad“, „Datum na obalu“
    // (docs/food-storage-design.md, F3). Where the words name the kind the
    // user picked from the pack, the key is on the list below, and the list
    // must match exactly, so a stale entry cannot hide a new hit.
    // \s also matches a non-breaking space; \p{L}* takes every case of
    // „datum“ (data, datu, datem, datům, datech).
    const statutory = /spotřeb(ujte|ovat)\s+do|dat\p{L}*\s+spotřeby|minimální\s+trvanlivost/iu;
    const NAMES_THE_PACK_KIND = [
      'fridgeItem.dateKindUseBy',
      'fridgeItem.dateKindBestBefore',
      'expired.bestBeforeHint',
      // The finish screen's notes under a use-by row and an estimated one (B7).
      'expired.useByNote',
      'expired.notFromPackNote',
      // A fridge row whose kind the user picked from the pack (slice 6b).
      'storage.rowUseBy',
      'storage.rowBestBefore',
    ];
    const hits = Object.entries(cs)
      .filter(([, text]) => statutory.test(text))
      .map(([key]) => key);
    expect(hits.sort()).toEqual([...NAMES_THE_PACK_KIND].sort());
  });
});

describe('storage advice wording', () => {
  // docs/food-storage-design.md, wording rules: say how long food usually
  // keeps and where that comes from, never that it is safe or fine. The app
  // cannot see the food, its storage or its cold chain.
  const EN = /\bsafe|still good|\bfresh\b|ok to eat/i;
  const CS = /bezpečn|v pořádku|čerstv/i;
  // cook.* too: cook mode shows the cooking temperatures under its own
  // heading, which shipped once as "Safe core temperature" (#700) because
  // its key sat outside these prefixes.
  const inScope = (k: string) =>
    k.startsWith('storage.') ||
    k.startsWith('expired.') ||
    k.startsWith('fridgeItem.dateKind') ||
    k.startsWith('cook.');
  const storageKeys = (Object.keys(en) as TranslationKey[]).filter(inScope);
  // Czech plural forms (_few, _many) are keys English lacks: read Czech by its own.
  const czechKeys = Object.keys(cs).filter(inScope);

  it('covers the keep-and-reheat lines, the past-date dialog and the kind picker', () => {
    // A rename out of these prefixes would silently empty the lint.
    expect(storageKeys).toEqual(
      expect.arrayContaining([
        'storage.leftoversFridge',
        'storage.leftoversFreezer',
        'expired.stillFine',
        'expired.bestBeforeHint',
        'fridgeItem.dateKindBestBefore',
        'storage.cookHold',
        'storage.atRisk',
        'cook.coreTemperature',
      ]),
    );
    expect(czechKeys).toEqual(expect.arrayContaining(['storage.keepsDaysRange_few', 'storage.keepsWeeks_many']));
  });

  it('never claims food is safe, in either language', () => {
    const czech = cs as Record<string, string>;
    const hits = [...storageKeys.filter((k) => EN.test(en[k])), ...czechKeys.filter((k) => CS.test(czech[k]))];
    expect(hits).toEqual([]);
  });

  it('still catches each word it bans (check 8, negative control)', () => {
    // A loosened pattern would pass the test above by matching nothing.
    for (const s of ['Safe to eat', 'still good', 'Fresh', 'ok to eat']) expect(EN.test(s), s).toBe(true);
    for (const s of ['bezpečné', 'je v pořádku', 'čerstvé']) expect(CS.test(s), s).toBe(true);
  });

  it('the cooking-temperature lines write no number or °F of their own (check 7)', () => {
    // Every figure comes from the server's table; a digit here would be a
    // number no source backs. The leftovers lines of slice 3 are not on
    // the list: they predate the table and the Terms quote them.
    const COOK_KEYS: TranslationKey[] = [
      'storage.cookHold', 'storage.cookCore', 'storage.cookSources', 'storage.cookSourceUs',
      'storage.foodPoultry', 'storage.foodMinced', 'storage.foodPork', 'storage.foodEgg', 'storage.foodFish',
      'storage.sourceSzu', 'storage.sourceFsa', 'storage.sourceEfsa', 'storage.sourceUsda',
      'storage.cookLookupFailed',
    ];
    const hits = COOK_KEYS.filter((k) => /\d|°F/.test(en[k]) || /\d|°F/.test(cs[k]));
    expect(hits).toEqual([]);
  });

  it('the fridge-time lines and date labels write no number of their own (slice 6b)', () => {
    // The figures are the server's (KeepTime). Czech plural forms are keys
    // English lacks, so both dictionaries are read by their own keys.
    const ours = (dict: Record<string, string>) =>
      Object.entries(dict).filter(([k]) => /^storage\.(keeps|row|kind)/.test(k));
    const entries = [...ours(en), ...ours(cs)];
    expect(entries.length).toBeGreaterThan(30);
    expect(entries.filter(([, text]) => /\d/.test(text)).map(([k]) => k)).toEqual([]);
  });
});

describe('locale store', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('detects a supported language from the browser preference list', () => {
    expect(detectLocale(['cs-CZ', 'en-US'])).toBe('cs');
  });

  it('matches on the primary subtag only', () => {
    expect(detectLocale(['CS-cz'])).toBe('cs');
    expect(detectLocale(['cs-Latn-CZ'])).toBe('cs');
  });

  it('walks past languages we do not ship', () => {
    expect(detectLocale(['pl-PL', 'de-DE', 'cs'])).toBe('cs');
  });

  it('answers Slovak with Czech, not English', () => {
    expect(detectLocale(['sk-SK', 'en-US'])).toBe('cs');
    expect(detectLocale(['sk'])).toBe('cs');
    // An alias only fills in for its own position in the list.
    expect(detectLocale(['en-GB', 'sk'])).toBe('en');
  });

  it('falls back to the default when nothing matches', () => {
    expect(detectLocale(['ja-JP'])).toBe(DEFAULT_LOCALE);
    expect(detectLocale([])).toBe(DEFAULT_LOCALE);
  });

  it('ignores non-string entries rather than throwing', () => {
    expect(detectLocale([undefined as unknown as string, 'cs'])).toBe('cs');
  });

  it('marks the choice explicit so detection cannot override it later', () => {
    useLocaleStore.getState().setLocale('cs');
    expect(useLocaleStore.getState()).toMatchObject({ locale: 'cs', explicit: true });
  });

  it('ships exactly the locales that have a dictionary', () => {
    expect([...UI_LOCALES].sort()).toEqual(['cs', 'en']);
  });
});

describe('enum-backed label sets', () => {
  // These three lists mirror backend enums and grow THERE first. A new value
  // with no key would render its raw enum name into the UI — "side_dish",
  // "cereals_with_gluten" — which reads as a bug in the data rather than a
  // missing translation, so nobody would think to look in the dictionary.
  // PLAN_STATUSES mirrors the PlanStatus union in types.ts, which mirrors the
  // backend enum. Declared here because a TS union has no runtime value to
  // iterate — the test below pins the two together so this cannot drift into
  // a comfortable lie.
  const PLAN_STATUSES = ['draft', 'planned', 'active', 'cooked', 'finished'] as const;
  const FEEDBACK_KINDS = ['bug', 'feature', 'other'] as const;
  // Mirrors NotCountedReason in types.ts (backend plan_models.py).
  const NOT_COUNTED_REASONS = ['not_recognised', 'not_in_table', 'amount_not_given', 'frying_fat'] as const;

  const SETS: [string, readonly string[]][] = [
    ['mealType', MEAL_TYPES],
    ['diet', DIET_TYPES],
    ['allergen', ALLERGENS],
    ['planStatus', PLAN_STATUSES],
    ['feedbackKind', FEEDBACK_KINDS],
    ['nutritionReason', NOT_COUNTED_REASONS],
  ];

  for (const [prefix, values] of SETS) {
    it(`${prefix}.* covers exactly the ${prefix} values the app knows about`, () => {
      const keyed = Object.keys(en)
        .filter((k) => k.startsWith(`${prefix}.`))
        .map((k) => k.slice(prefix.length + 1))
        // `diet.*` also holds the screening disclaimer and hint copy, which are
        // not enum values; exclude anything not in the enum's shape.
        .filter((k) => (values as readonly string[]).includes(k))
        .sort();
      expect(keyed).toEqual([...values].sort());
    });

    it(`${prefix}.* is translated for every value`, () => {
      for (const v of values) {
        const key = `${prefix}.${v}` as TranslationKey;
        expect(makeI18n('cs').t(key)).not.toBe(key);
      }
    });
  }

  it('FEEDBACK_KINDS matches the FeedbackKind type exactly', () => {
    // Same reasoning as PLAN_STATUSES below: keyUsage treats the template
    // prefix as blanket usage, so only this pins the mirror to the union.
    const kinds: readonly FeedbackKind[] = FEEDBACK_KINDS;
    expect(kinds).toHaveLength(3);
    for (const k of kinds) {
      switch (k) {
        case 'bug':
        case 'feature':
        case 'other':
          break;
        default: {
          const never: never = k;
          throw new Error(`unhandled: ${String(never)}`);
        }
      }
    }
  });

  it('NOT_COUNTED_REASONS matches the NotCountedReason type exactly', () => {
    // Same pinning as FEEDBACK_KINDS: tsc fails if the union loses a member,
    // the exhaustive switch if it gains one.
    const reasons: readonly NotCountedReason[] = NOT_COUNTED_REASONS;
    expect(reasons).toHaveLength(4);
    for (const r of reasons) {
      switch (r) {
        case 'not_recognised':
        case 'not_in_table':
        case 'amount_not_given':
        case 'frying_fat':
          break;
        default: {
          const never: never = r;
          throw new Error(`unhandled: ${String(never)}`);
        }
      }
    }
  });

  it('PLAN_STATUSES matches the PlanStatus type exactly', () => {
    // A hand-written mirror is only as good as this assertion: assigning each
    // literal to the union makes tsc fail if the union loses a member, and the
    // exhaustive switch fails if it GAINS one.
    const statuses: readonly PlanStatus[] = PLAN_STATUSES;
    expect(statuses).toHaveLength(5);
    for (const s of statuses) {
      const covered: boolean = ((): boolean => {
        switch (s) {
          case 'draft':
          case 'planned':
          case 'active':
          case 'cooked':
          case 'finished':
            return true;
          default: {
            const never: never = s;
            return never;
          }
        }
      })();
      expect(covered).toBe(true);
    }
  });

  it('leaves no diet.* or allergen.* key pointing at a value the enum dropped', () => {
    // The other direction: a REMOVED enum value leaves an orphan key, which is
    // dead weight a translator keeps maintaining.
    const orphans = Object.keys(en)
      .filter((k) => k.startsWith('diet.') || k.startsWith('allergen.'))
      .map((k) => [k.split('.')[0], k.split('.').slice(1).join('.')] as const)
      .filter(([prefix, value]) => {
        if (prefix === 'allergen') return !(ALLERGENS as readonly string[]).includes(value);
        // Non-enum diet.* keys are the copy block, listed explicitly.
        const copy = [
          'askDoctor',
          'screeningDisclaimer',
          'sulphiteHintLabel',
          'sulphiteHintText',
          'sectionDiets',
          'sectionAllergies',
          'traces',
          'tracesNote',
          'tracesToo',
          'tracesLine',
        ];
        return !(DIET_TYPES as readonly string[]).includes(value) && !copy.includes(value);
      })
      .map(([p, v]) => `${p}.${v}`);
    expect(orphans).toEqual([]);
  });
});

describe('liability copy', () => {
  // The frontend half of the transparency-not-endorsement rule
  // (docs/dietary-reference.md Part 4). A translation is exactly where a
  // promise of safety sneaks back in, because nobody re-reviews the Czech
  // against a rule written in English.
  const FORBIDDEN = [
    /\bsafe\b/i, /allergen-free/i, /hypoallergenic/i, /guarantee[sd]?\b/i,
    /\bbezpečn/i, /bez alergen/i, /zaručuje/i, /záruk[au]\b/i,
  ];

  for (const locale of UI_LOCALES) {
    it(`${locale} never promises safety in the screening disclaimer`, () => {
      const text = makeI18n(locale).t('diet.screeningDisclaimer');
      // "not a guarantee" / "ne záruka" is the ONE allowed use — it is the
      // disclaimer itself. Strip the negation before scanning.
      const stripped = text
        .replace(/not a guarantee/i, '')
        .replace(/ne záruka/i, '');
      const hits = FORBIDDEN.filter((re) => re.test(stripped));
      expect({ locale, text, hits: hits.map(String) }).toMatchObject({ hits: [] });
    });

    it(`${locale} still says it is not a guarantee`, () => {
      // The complement: stripping the claim must not be achievable by deleting
      // it. Without this the test above passes on an empty disclaimer.
      const text = makeI18n(locale).t('diet.screeningDisclaimer');
      expect(text).toMatch(/not a guarantee|ne záruka/i);
    });
  }
});

describe('nutrition copy', () => {
  // The wording rule from docs/nutrition-design.md ("What the user sees"):
  // figures are approximate calculations, never a verdict on the food or the
  // eater. Scans every nutrition key in both languages, Czech included,
  // because a translation is where "přesné" or "zdravé" would slip back in.
  const FORBIDDEN = [
    /accura/i, /\bexact/i, /health(y|ier)/i, /balanced/i, /good source/i, /recommend/i,
    /meets your/i, /diabet/i, /daily value/i, /\bsafe\b/i,
    // No \b after a Czech letter: without the u flag \b is ASCII-only, so
    // "doporučen[ýáé]\b" never matched real text ("doporučené množství").
    /přesn/i, /\bzdrav[ýáéě]/i, /vyvážen/i, /doporučen(?!í)|doporučuj/iu,
    /diabeti/i, /denní (hodnot|příjem|dávk)/i, /bezpečn/i,
  ];
  const keys = (Object.keys(en) as TranslationKey[]).filter(
    (k) => k.startsWith('nutrition') || k.startsWith('prefs.showNutrition'),
  );

  it('has keys to scan', () => {
    expect(keys.length).toBeGreaterThan(30);
  });

  it('catches the phrasings it exists for, and spares the disclaimer', () => {
    // The control for the scan below: a pattern that never matches real text
    // passes on broken copy, which is how the first Czech one shipped.
    const banned = [
      'doporučené množství', 'Doporučená porce', 'doporučujeme', 'přesnost', 'přesné hodnoty',
      'zdravé jídlo', 'vyvážená strava', 'accurate', 'a healthy dinner', 'recommended intake',
    ];
    for (const text of banned) {
      expect({ text, hit: FORBIDDEN.some((re) => re.test(text)) }).toEqual({ text, hit: true });
    }
    expect(FORBIDDEN.some((re) => re.test('Nejde o výživové ani lékařské doporučení.'))).toBe(false);
  });

  for (const locale of UI_LOCALES) {
    it(`${locale} makes no claim the design bans`, () => {
      const i18n = makeI18n(locale);
      const hits = keys.flatMap((k) =>
        FORBIDDEN.filter((re) => re.test(i18n.t(k))).map((re) => `${k}: ${String(re)}`),
      );
      expect(hits).toEqual([]);
    });

    it(`${locale} still warns against dosing medicine by the figures`, () => {
      // The complement: the scan above passes on a deleted disclaimer too.
      expect(makeI18n(locale).t('nutrition.captionNotAdvice')).toMatch(/insulin|inzulin/i);
    });
  }
});

describe('plural categories', () => {
  // The type annotation on a dictionary can only enforce what its AUTHOR
  // claimed. Declare `DictionaryFor<"one" | "other">` for Slovak and the
  // compiler is satisfied while the language quietly needs four forms. This
  // asks CLDR instead, so it holds for locales nobody has added yet.
  const PROBES = [
    ...Array.from({ length: 25 }, (_, i) => i), // 0–24: one/two/few/other
    100, 101, 102, 111, 1000, // large-number categories (Welsh, Arabic, Russian)
    0.5, 1.5, 2.5, 1.1, // decimals — Czech "many"
  ];

  const pluralBases = [
    ...new Set(
      Object.keys(en)
        .filter((k) => k.endsWith('_other'))
        .map((k) => k.slice(0, -'_other'.length)),
    ),
  ];

  it('has a plural base to check', () => {
    // Guards the guard: if every plural key were deleted, the loop below would
    // pass vacuously and this suite would claim a coverage it never tested.
    expect(pluralBases.length).toBeGreaterThan(0);
  });

  for (const locale of UI_LOCALES) {
    it(`${locale} defines every form Intl.PluralRules can actually select`, () => {
      const rules = new Intl.PluralRules(locale);
      const needed = [...new Set(PROBES.map((n) => rules.select(n)))].sort();
      const dict = DICTIONARIES[locale] as Record<string, string | undefined>;

      const missing = pluralBases.flatMap((base) =>
        needed.filter((cat) => dict[`${base}_${cat}`] === undefined).map((cat) => `${base}_${cat}`),
      );
      expect({ locale, needed, missing }).toMatchObject({ missing: [] });
    });
  }

  it('knows Czech needs four forms and English two', () => {
    // Pins the premise the whole design rests on, so a change in the CLDR data
    // shows up here rather than as a wrong noun in the UI.
    const cats = (loc: string) =>
      [...new Set(PROBES.map((n) => new Intl.PluralRules(loc).select(n)))].sort();
    expect(cats('en')).toEqual(['one', 'other']);
    expect(cats('cs')).toEqual(['few', 'many', 'one', 'other']);
  });
});

describe('rehydration', () => {
  // `current` is what detection produced this visit; `persisted` is last visit.
  const detected = { locale: 'cs', explicit: false } as const;

  it('honours a deliberate choice over what the browser now says', () => {
    expect(
      mergePersistedLocale({ locale: 'en', explicit: true }, { ...detected }),
    ).toMatchObject({ locale: 'en', explicit: true });
  });

  it('re-detects when the saved value was itself only a detection result', () => {
    // The stuck-locale bug: a user whose first visit resolved to English and
    // who later switches their BROWSER to Czech should get Czech, not be
    // pinned forever by a guess nobody made.
    expect(
      mergePersistedLocale({ locale: 'en', explicit: false }, { ...detected }),
    ).toMatchObject({ locale: 'cs', explicit: false });
  });

  it('ignores a locale we do not ship', () => {
    // localStorage is user-writable; an unknown locale renders every key raw.
    expect(
      mergePersistedLocale({ locale: 'xx', explicit: true }, { ...detected }),
    ).toMatchObject({ locale: 'cs' });
  });

  it('survives corrupted or absent persisted state', () => {
    for (const junk of [undefined, null, {}, 'nonsense', 42, { locale: 5, explicit: true }]) {
      expect(mergePersistedLocale(junk, { ...detected })).toMatchObject({ locale: 'cs' });
    }
  });
});
