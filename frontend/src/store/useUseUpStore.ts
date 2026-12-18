import { create } from "zustand";
import { FIELD_LIMITS } from "../constants/fieldLimits";
import type { PlannerMode } from "./usePreferencesStore";

/**
 * The New forms' "use up" chips (B6, boards P-New-*, D-New): what the next
 * plan or recipe should use first, sent as `ingredients_to_use`. Each form
 * keeps its own list, as the board draws them.
 *
 * Here, not in the forms: the Cook now form unmounts on a mode switch and the
 * planner remounts on every plan opened, while the right panel's fridge "+"
 * adds to whichever form is on screen. In memory only, reset when a session
 * ends (AuthContext): the chips are for this run, never saved.
 */
interface UseUpList {
  chips: string[];
  /** Keys of chips prefill put there that the user has not touched since. */
  auto: string[];
  /** Keys of today's use-soon foods prefill has already put forward, added
   *  or not: each is offered once, so a chip the user removed stays out. */
  offered: string[];
}

interface UseUpState {
  lists: Record<PlannerMode, UseUpList>;
  /** The form on screen, whose list the panel's "+" adds to. */
  target: PlannerMode | null;
  /** Match the list to the fridge's use-soon names (earliest first). */
  sync: (mode: PlannerMode, soon: readonly string[]) => void;
  /** The user's own change to the chips. */
  edit: (mode: PlannerMode, chips: string[]) => void;
  /** The panel's "+": add the name, or take it out if it is there. */
  toggle: (mode: PlannerMode, name: string) => void;
  claim: (mode: PlannerMode) => void;
  release: (mode: PlannerMode) => void;
  reset: () => void;
}

/** Chips compare as the chip input does: trimmed, any case. */
export const chipKey = (name: string) => name.trim().toLowerCase();

const EMPTY: UseUpList = { chips: [], auto: [], offered: [] };
/** How long prefill lets a list grow. Cook now makes ONE recipe, which cannot
 *  feature twenty foods; a plan spreads them over days. Only prefill stops
 *  here: the user and the panel's "+" go on to the request limit. */
const PREFILL_LIMIT: Record<PlannerMode, number> = {
  plan_ahead: FIELD_LIMITS.ingredientsToUse,
  cook_now: 5,
};
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Prefill without overwriting: a use-soon food not offered yet joins the end
 * (while the list is under the mode's prefill limit); a prefilled chip whose food is no longer use soon
 * (cooked away, the switch turned off) leaves, as it came; a chip the user
 * added or kept by hand never does. A food that stops being use soon is
 * forgotten, so a new pack of it later is offered afresh.
 */
function synced(list: UseUpList, soon: readonly string[], limit: number): UseUpList {
  const soonKeys = new Set(soon.map(chipKey));
  const chips = list.chips.filter((c) => !list.auto.includes(chipKey(c)) || soonKeys.has(chipKey(c)));
  const auto = list.auto.filter((k) => soonKeys.has(k));
  const offered = list.offered.filter((k) => soonKeys.has(k));
  const present = new Set(chips.map(chipKey));
  for (const name of soon) {
    const key = chipKey(name);
    if (offered.includes(key)) continue;
    // Offered even when it does not fit: a removal later must not let it in.
    offered.push(key);
    if (present.has(key) || chips.length >= limit) continue;
    chips.push(name.trim());
    present.add(key);
    auto.push(key);
  }
  return { chips, auto, offered };
}

/** The user's chips as they are now. A prefilled chip they removed is no
 *  longer prefill's, so one they add back by hand stays theirs. */
function edited(list: UseUpList, chips: string[]): UseUpList {
  const keys = new Set(chips.map(chipKey));
  return { ...list, chips, auto: list.auto.filter((k) => keys.has(k)) };
}

export const useUseUpStore = create<UseUpState>()((set) => {
  const update = (mode: PlannerMode, next: (list: UseUpList) => UseUpList) =>
    set((s) => {
      const list = s.lists[mode];
      const out = next(list);
      // No new state for no change: the forms sync on every fridge refetch.
      if (same(out.chips, list.chips) && same(out.auto, list.auto) && same(out.offered, list.offered)) return s;
      return { lists: { ...s.lists, [mode]: out } };
    });
  return {
    lists: { plan_ahead: EMPTY, cook_now: EMPTY },
    target: null,
    sync: (mode, soon) => update(mode, (list) => synced(list, soon, PREFILL_LIMIT[mode])),
    edit: (mode, chips) => update(mode, (list) => edited(list, chips)),
    toggle: (mode, name) =>
      update(mode, (list) => {
        const key = chipKey(name);
        if (list.chips.some((c) => chipKey(c) === key)) {
          return edited(list, list.chips.filter((c) => chipKey(c) !== key));
        }
        if (list.chips.length >= FIELD_LIMITS.ingredientsToUse) return list;
        return edited(list, [...list.chips, name.trim()]);
      }),
    claim: (mode) => set({ target: mode }),
    // Only its own claim: the form leaving may run after the next one claimed.
    release: (mode) => set((s) => (s.target === mode ? { target: null } : s)),
    reset: () => set({ lists: { plan_ahead: EMPTY, cook_now: EMPTY }, target: null }),
  };
});
