import { mealOfDay } from "../constants/mealTypes";
import type { QuickMeals, Tastes, UserProfile } from "../types";

/** The lists of food, in this order in the questions of the first run and in Settings. */
export const TASTE_FIELDS = ["likes", "breakfasts", "lunches", "dinners"] as const;
export type TasteField = (typeof TASTE_FIELDS)[number];
export type DishField = Exclude<TasteField, "likes">;

/** The questions: the lists, then the days for quick meals. */
const QUESTIONS = [...TASTE_FIELDS, "quick"] as const;
export type Question = (typeof QUESTIONS)[number];

/** Give a new question the next number: then those who signed up before it are
 *  asked too, once (NewQuestions). */
const ADDED_IN: Record<Question, number> = { likes: 1, breakfasts: 1, lunches: 1, dinners: 1, quick: 2 };
export const QUESTIONS_VERSION = Math.max(...Object.values(ADDED_IN));

/** What this person has neither been asked nor answered. A server that does not
 *  say what they have seen (the old one, during a deploy) means nothing. */
export function questionsFor({ questions_seen, tastes }: Pick<UserProfile, "questions_seen" | "tastes">): Question[] {
  if (questions_seen === undefined) return [];
  return QUESTIONS.filter((question) => ADDED_IN[question] > questions_seen && !(tastes && answered(tastes, question)));
}

export function answered(tastes: Tastes, question: Question): boolean {
  return question === "quick" ? !!tastes.quick : tastes[question].length > 0;
}

export const QUICK_MEALS = ["breakfasts", "lunches", "dinners"] as const;
export const NO_QUICK: QuickMeals = { breakfasts: [], lunches: [], dinners: [] };
/** As the server keeps it: no day at all is nothing said. */
export const quickOrNull = (quick: QuickMeals) => (QUICK_MEALS.some((meal) => quick[meal].length) ? quick : null);
/** What the question starts with: people hurry in the morning of a working day. */
export const USUAL_QUICK: QuickMeals = { ...NO_QUICK, breakfasts: [1, 2, 3, 4, 5] };

/** The server keeps this many of a list and this much of an entry
 *  (plan_models.Tastes, _sanitized_strings), and drops the rest silently. */
export const MAX_TASTES = 10;
const MAX_LENGTH = 50;

/** A dish as an entry of a list: up to the first comma, which would split it,
 *  and no longer than an entry, cut between words. */
export function asTaste(dish: string): string {
  const short = dish.split(",")[0].trim();
  return short.length <= MAX_LENGTH ? short : short.slice(0, MAX_LENGTH + 1).replace(/\s+\S*$/, "");
}

export const NO_TASTES: Tastes = { breakfasts: [], lunches: [], dinners: [], likes: [], quick: null };

const LIST_OF: Partial<Record<string, DishField>> = { breakfast: "breakfasts", lunch: "lunches", dinner: "dinners" };

/** The list a dish could join, or null: a snack has none, the list is full or
 *  has the dish. */
export function listFor(dish: { name: string; meal_type: string }, tastes: Tastes): DishField | null {
  const field = LIST_OF[mealOfDay(dish.meal_type)];
  return field && addTastes(tastes[field], asTaste(dish.name)).length > tastes[field].length ? field : null;
}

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
