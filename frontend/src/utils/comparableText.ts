/**
 * An object as text, its keys in one order, so two copies compare as strings.
 *
 * Sorted entries, not `JSON.stringify(value, keys)`: a key list there filters
 * keys at EVERY depth, so a field holding objects would lose their contents and
 * an edit inside one would compare equal.
 */
export const comparableText = (value: object): string =>
  JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
