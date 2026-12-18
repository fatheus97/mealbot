import { DEFAULT_LOCALE, type Locale } from "../store/useLocaleStore";

/**
 * Output that depends on the chosen UI locale but is NOT a dictionary string:
 * a formatted date, and the path of a translated static page.
 *
 * Both were getting derived from something other than the app locale, which is
 * invisible while the two agree and wrong the moment they don't — the exact
 * shape of bug the dictionary's compiler-enforced completeness cannot catch,
 * because there is no key to be missing.
 */

/**
 * Locale tags to hand to `Intl`, most preferred first.
 *
 * `toLocaleDateString(undefined, …)` resolves to the BROWSER locale, so a
 * Czech UI on an English browser rendered "Aug 7, 2026" next to Czech copy.
 * Passing the bare app locale fixes the language but throws away the user's
 * regional conventions, and en-GB reading "Aug 7" instead of "7 Aug" is a
 * second, quieter regression.
 *
 * So: keep every browser tag whose PRIMARY SUBTAG matches the app locale
 * (en-GB survives under `en`, cs-CZ under `cs`), then fall back to the bare
 * locale. The app decides the language; the browser still decides the region.
 */
export function localeTags(
  locale: Locale,
  languages: readonly string[] = typeof navigator === "undefined"
    ? []
    : (navigator.languages ?? []),
): string[] {
  const regional = languages.filter(
    (tag) => tag.toLowerCase().split("-")[0] === locale,
  );
  return [...regional, locale];
}

/**
 * A number in the user's language: a decimal comma and a no-break space between
 * thousands in Czech ("1 850,5"), "1,850.5" in English. Rounds to
 * `maximumFractionDigits`; a caller that wants a coarser step (the nutrition
 * figures' nearest 10 kcal) rounds before calling.
 */
export function formatNumber(value: number, locale: Locale, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat(localeTags(locale), { maximumFractionDigits }).format(value);
}

/** A medium-length date in the user's language, or "" for a null/invalid input. */
export function formatDate(iso: string | null, locale: Locale): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(localeTags(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export type NameType = "region" | "language";

/** A country or recipe language as the whitelists give it (useWhitelist). */
interface Named {
  code: string;
  name: string;
}

/**
 * Names whitelist entries in the UI language ("Česko", "čeština"); `name` is
 * the stored English one. Intl names nothing it has no data for, and throws on
 * a malformed code: both fall back to the English name rather than an empty one.
 */
export function namer(type: NameType, locale: Locale): (entry: Named) => string {
  const names = new Intl.DisplayNames([locale], { type, fallback: "none" });
  return ({ code, name }) => {
    try {
      return names.of(code) ?? name;
    } catch {
      return name;
    }
  };
}

/** A stored value (the English name) as the UI language names it; the value
 *  itself when the list lacks it or has not loaded. */
export function localizedName(
  entries: readonly Named[] | undefined,
  value: string,
  type: NameType,
  locale: Locale,
): string {
  const entry = entries?.find((e) => e.name === value);
  return entry ? namer(type, locale)(entry) : value;
}

/**
 * A language's name as it follows "in" ("recepty v češtině", "recipes in
 * Czech"). Czech wants the locative there, and names its languages with -ina
 * nouns (Intl's name for every recipe language is one: čeština, angličtina,
 * řečtina), whose locative ends in -ině. Any other name is left as it is.
 */
export function languageAfterIn(name: string, locale: Locale): string {
  // ponytail: the -ina rule only; a table if a recipe language's Czech name is ever not an -ina noun.
  return locale === "cs" && name.endsWith("ina") ? `${name.slice(0, -1)}ě` : name;
}

/**
 * Locales that actually HAVE translated legal pages built and served.
 *
 * An allowlist rather than `locale !== DEFAULT_LOCALE`, so adding a UI locale
 * cannot silently start linking to a 404. `vite.config.ts` decides what exists
 * (`cs/privacy.html`, `cs/terms.html` today); this list has to be extended by
 * hand alongside it, and `localeFormat.test.ts` reads that config and fails if
 * the two disagree in EITHER direction.
 */
const LOCALES_WITH_LEGAL_PAGES: readonly Locale[] = ["cs"];

/**
 * Path of a legal document in the user's language.
 *
 * The paywall linked at `/terms` and `/privacy` unconditionally, so a Czech
 * user one click from paying was sent to the English contract — the two
 * documents that #396 made equally authoritative, with the Czech one the
 * version that actually binds a Czech consumer.
 */
export function legalHref(locale: Locale, doc: "terms" | "privacy"): string {
  return LOCALES_WITH_LEGAL_PAGES.includes(locale) && locale !== DEFAULT_LOCALE
    ? `/${locale}/${doc}`
    : `/${doc}`;
}
