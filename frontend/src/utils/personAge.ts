/**
 * Whole months since somebody was born, when only the month is known: counted
 * from the LAST day of it (docs/who-we-cook-for.md, "Age"). From the first, a
 * child born on the 31st would lose the honey rule a month early.
 */
export function monthsOld(born: string, today: Date): number {
  const [year, month] = born.split("-").map(Number);
  return Math.max(0, (today.getFullYear() - year) * 12 + today.getMonth() + 1 - month - 1);
}

/** The first day somebody is `months` old by that count. */
export function daySomebodyIs(months: number, born: string): Date {
  const [year, month] = born.split("-").map(Number);
  return new Date(year, month + months, 1);
}
