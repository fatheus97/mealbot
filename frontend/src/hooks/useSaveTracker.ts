import { useRef, useState } from "react";

/** What went wrong in a run of saves; null when every one of them landed. */
export type SaveFailure = { error: unknown } | null;

/**
 * Counts the saves a Settings section has sent and not yet heard back from,
 * for sections that save on every change. Ordering is not its job: each
 * section's mutation has a TanStack `scope`, so its saves reach the server one
 * after another, in the order they were made.
 *
 * `idle` runs once, when the last open save is answered, with the last
 * failure of the run. A section reverts to the server's copy then: a change
 * whose save failed is not stored, so the control must stop showing it. Until
 * then the controls keep the user's own values, which a refetch between two
 * saves must not replace.
 */
export function useSaveTracker() {
  const open = useRef(0);
  const failure = useRef<SaveFailure>(null);
  const [saving, setSaving] = useState(false);

  const track = (save: Promise<unknown>, idle: (failure: SaveFailure) => void) => {
    open.current += 1;
    setSaving(true);
    void save
      .catch((error: unknown) => {
        failure.current = { error };
      })
      .finally(() => {
        open.current -= 1;
        if (open.current > 0) return;
        const last = failure.current;
        failure.current = null;
        setSaving(false);
        idle(last);
      });
  };

  return { saving, track };
}
