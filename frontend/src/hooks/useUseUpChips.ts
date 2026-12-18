import { useCallback, useEffect, useMemo } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useUseUpStore } from "../store/useUseUpStore";
import type { PlannerMode } from "../store/usePreferencesStore";
import { namesToUseSoon } from "../utils/expiry";
import { useFridge } from "./useServerState";

/**
 * One New form's "use up" chips (B6): prefilled from the fridge's use-soon
 * food, kept as the user leaves them (useUseUpStore), and, while `shown`,
 * the list the right panel's "+" adds to.
 */
export function useUseUpChips(mode: PlannerMode, shown: boolean) {
  const { userId } = useAuth();
  const { data: fridgeItems } = useFridge(userId);
  const soon = useMemo(() => namesToUseSoon(fridgeItems), [fridgeItems]);
  const loaded = Array.isArray(fridgeItems);
  const chips = useUseUpStore((s) => s.lists[mode].chips);

  // Only on a loaded list: an unloaded one would read as "nothing is use
  // soon" and take every prefilled chip away.
  useEffect(() => {
    if (loaded) useUseUpStore.getState().sync(mode, soon);
  }, [mode, soon, loaded]);

  useEffect(() => {
    if (!shown) return;
    const { claim, release } = useUseUpStore.getState();
    claim(mode);
    return () => release(mode);
  }, [mode, shown]);

  const setChips = useCallback((next: string[]) => useUseUpStore.getState().edit(mode, next), [mode]);
  return { chips, setChips, soon };
}
