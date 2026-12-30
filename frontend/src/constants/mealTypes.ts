// Mirror of backend/app/core/meal_types.py — keep the two files in sync by hand.
// The backend's MealType enum is the authority; this file exists so the frontend
// can render dropdowns and labels without round-tripping through the API.

export const MEAL_TYPES = [
  "breakfast",
  "sweet_breakfast",
  "savory_breakfast",
  "brunch",
  "snack",
  "soup",
  "lunch",
  "light_lunch",
  "main_course",
  "side_dish",
  "dinner",
  "hot_dinner",
  "cold_dinner",
  "dessert",
] as const;

export type MealType = (typeof MEAL_TYPES)[number];

/** What so many meals a day are for somebody who chose no kinds (backend DAY_OF;
 *  the CI job "locale parity" compares them). */
export const DAY_OF: MealType[][] = [
  ["dinner"],
  ["lunch", "dinner"],
  ["breakfast", "lunch", "dinner"],
  ["breakfast", "lunch", "snack", "dinner"],
  ["breakfast", "snack", "lunch", "snack", "dinner"],
  ["breakfast", "snack", "lunch", "snack", "dinner", "dessert"],
];

/** Which meal of the day a type is: the ones that stand for each other. */
export function mealOfDay(type: string): string {
  if (type.includes("breakfast") || type === "brunch") return "breakfast";
  if (type.includes("dinner")) return "dinner";
  return type.includes("lunch") || type === "main_course" ? "lunch" : type;
}

/** The meal a day most likely misses: one the plan's other days have, a lunch,
 *  a dinner, or else a snack. */
export function lackingMeal(days: readonly { meals: readonly { meal_type: string }[] }[], day: number): MealType {
  const here = days[day]?.meals.map((m) => mealOfDay(m.meal_type)) ?? [];
  const elsewhere = days.flatMap((d) => d.meals.map((m) => m.meal_type));
  const known = MEAL_TYPES.filter((type) => elsewhere.includes(type));
  return [...known, "lunch" as const, "hot_dinner" as const].find((type) => !here.includes(mealOfDay(type))) ?? "snack";
}

export const MEAL_TYPE_LABELS: Record<MealType, string> = {
  breakfast: "Breakfast",
  sweet_breakfast: "Sweet breakfast",
  savory_breakfast: "Savory breakfast",
  brunch: "Brunch",
  snack: "Snack",
  soup: "Soup",
  lunch: "Lunch",
  light_lunch: "Light lunch",
  main_course: "Main course",
  side_dish: "Side dish",
  dinner: "Dinner",
  hot_dinner: "Hot dinner",
  cold_dinner: "Cold dinner",
  dessert: "Dessert",
};

/** A stored meal_type as the enum a request needs; an unknown one is a main
 *  course. */
export function toMealType(mealType: string): MealType {
  return (MEAL_TYPES as readonly string[]).includes(mealType) ? (mealType as MealType) : "main_course";
}

// Resolve a label for any meal_type string. Prefer the server-provided localized
// label when present; fall back to the English enum label; last resort is a
// titlecased version of whatever the string is.
//
// MEAL_TYPE_LABELS survives here — unlike DIET_TYPE_LABELS / ALLERGEN_LABELS,
// which were deleted in #368 — because it is this function's FALLBACK, not a
// display table components read. The localized label comes from the model, so
// it is already in the plan's language; English is what remains when a row
// predates that field.
//
// A caller with NO server label to pass should read the dictionary directly
// (the `mealType.*` keys) rather than call this, or it renders English inside
// a translated UI. That is what the day-layout previews in MealPlanner and
// DayLayoutEditor do — they build from the user's own enum values, where no
// server label exists to prefer.
export function mealTypeLabel(mealType: string, serverLabel?: string | null): string {
  if (serverLabel && serverLabel.trim()) return serverLabel;
  if (mealType in MEAL_TYPE_LABELS) return MEAL_TYPE_LABELS[mealType as MealType];
  return mealType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
