import { useState } from "react";
import type { MealType } from "../types";

/**
 * "Cook only from what you have" for some meals of the plan: today's breakfast
 * and lunch, say, before the shopping comes. Off, it is about all of them.
 * `days` are the meals the form asks for, null where the plan picks the type.
 */
export function useHomeMeals(days: (MealType | null)[][], stockOnly: boolean) {
  const [some, setSome] = useState(false);
  // "day:meal", both from 0. A meal the plan no longer has waits here unused.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const meals = days.map((day, d) => day.flatMap((_, i) => (picked.has(`${d}:${i}`) ? [i] : [])));
  const all = days.reduce((sum, day) => sum + day.length, 0);
  const asked = some ? meals.reduce((sum, day) => sum + day.length, 0) : all;

  return {
    some,
    setSome,
    picked,
    toggle: (cell: string) =>
      setPicked((now) => {
        const next = new Set(now);
        if (!next.delete(cell)) next.add(cell);
        return next;
      }),
    days,
    /** How many meals are to be cooked only from what is at home. */
    asked: stockOnly ? asked : 0,
    /** For the request: nothing picked is a plan with shopping. */
    request: stockOnly && asked > 0
      ? { stock_only: true, home_meals: some ? meals : null }
      : { stock_only: false },
  };
}
