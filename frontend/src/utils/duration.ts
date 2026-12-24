/**
 * A minute count as a short duration string: `"45 min"` below an hour,
 * `"8 h"` or `"8 h 30 min"` at or above one. A raw minute count stops
 * reading naturally once it crosses 60 (a 480-minute recipe as "480 min"),
 * so anything at or past an hour is shown as hours, with a non-zero
 * remainder still in minutes.
 */
export function formatDuration(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}
