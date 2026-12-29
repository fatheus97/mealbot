import type { Tastes } from "../types";

export const TASTE_FIELDS = ["breakfasts", "lunches", "dinners", "likes"] as const;
export type TasteField = (typeof TASTE_FIELDS)[number];

/** The server keeps this many of a list and this much of an entry
 *  (plan_models.Tastes, _sanitized_strings), and drops the rest silently. */
export const MAX_TASTES = 10;
const MAX_LENGTH = 50;

export const NO_TASTES: Tastes = { breakfasts: [], lunches: [], dinners: [], likes: [] };

/** ``list`` with what was typed: commas separate, repeats and characters the
 *  server would strip are left out, so the form shows what is stored. */
export function addTastes(list: string[], typed: string): string[] {
  const next = [...list];
  for (const part of typed.split(",")) {
    const food = part.replace(/[^\p{L}\p{N}_\s\-.]/gu, "").trim().slice(0, MAX_LENGTH).trim();
    if (food && !next.some((v) => v.toLowerCase() === food.toLowerCase())) next.push(food);
  }
  return next.slice(0, MAX_TASTES);
}
