/** LlmUsage.surface and MachineGeneration.surface (backend token_usage.USAGE_SURFACES). */
export const FEATURES: Record<string, string> = {
  meal_plan: "Plans",
  single_recipe: "Single recipes",
  receipt_scan: "Scans of receipts and food",
  regenerate: "Days made again",
  add_meal: "Meals added or swapped",
  missing_ingredient: "Something is missing",
  food_lookup: "Nightly food lookup",
};

/** Who stands behind a call (backend usage_stats._payer). */
export const PAYERS: Record<string, string> = {
  paying: "Paying customers",
  trial: "Trials",
  ours: "Us and guests",
  free: "Not paying now",
  job: "Nightly jobs",
  gone: "Deleted accounts",
};
