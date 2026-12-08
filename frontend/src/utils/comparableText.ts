/**
 * A value as text with every object's keys in one order, at every depth, so
 * two copies compare as strings however they were built.
 *
 * Not `JSON.stringify(value, keys)`: a key list there filters keys at EVERY
 * depth, so a field holding objects would lose their contents and an edit
 * inside one would compare equal.
 */
export const comparableText = (value: object): string => JSON.stringify(sortKeys(value));

const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(byKey).map(([k, v]) => [k, sortKeys(v)]));
}
