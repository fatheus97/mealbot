import type { PreferencesFormValues } from "../components/PreferencesForm";
import type { UserProfile } from "../types";
import { NO_TASTES } from "./tastes";

/**
 * The preferences form's starting values: the user's SAVED profile.
 *
 * Seeding the form from hard-coded defaults once saved the defaults over every
 * stored preference: the old first-run form opened for a returning user too,
 * after an admin "Reset onboarding", and saved on "Get Started".
 *
 * Each fallback is the column default in db_models.User, so a brand-new
 * account (whose profile holds exactly those defaults) sees the defaults the
 * server generates with.
 */
export function preferencesFromProfile(profile: UserProfile): PreferencesFormValues {
  return {
    country: profile.country ?? "",
    variability: profile.variability,
    measurement_system: profile.measurement_system ?? "metric",
    include_spices: profile.include_spices,
    // ?? false like the billing fields: a payload cached before this field
    // existed would otherwise send undefined and look like a no-op save.
    show_pieces: profile.show_pieces ?? false,
    // Opt-in, like waste tracking: never show calorie figures nobody chose.
    show_nutrition: profile.show_nutrition ?? false,
    track_snacks: profile.track_snacks,
    // ?? true (not false): the feature already exists and defaults on, so a
    // payload cached before this field existed should read as "still
    // enabled", not silently opt the user out.
    need_to_use_enabled: profile.need_to_use_enabled ?? true,
    // Opt-in: false is the column default, never an enrolment the user did
    // not choose.
    waste_tracking_enabled: profile.waste_tracking_enabled ?? false,
    default_day_layout: profile.default_day_layout ?? [],
    tastes: profile.tastes ?? NO_TASTES,
  };
}
