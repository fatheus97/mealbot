import { reportFeatures } from "../api";

// Which buttons people use (backend app/services/feature_use.py): a button with
// `data-used="swap"` in its markup is counted under that name. The server keeps
// daily totals only, so nothing here says who tapped, and the names wait in
// memory: nothing is stored on the device.

/** Taps close together go in one request. Short, because Chrome drops what is sent while the page gives way
 *  to another one; closing the app or switching to another sends them (measured in a real Chrome). */
const WAIT_MS = 5_000;
/** The server takes no more at once. Who taps more often in five seconds is counted as fifty. */
const AT_ONCE = 50;

/** Start listening. Returns how to stop, for the tests. */
export function countTaps(): () => void {
  let names: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = () => {
    clearTimeout(timer);
    timer = undefined;
    if (names.length === 0) return;
    const now = names;
    names = [];
    // A lost count is only a lost count: no signal, a session that ended.
    void reportFeatures(now.slice(0, AT_ONCE)).catch(() => undefined);
  };
  const onClick = (event: MouseEvent) => {
    const name = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-used]")?.dataset.used : undefined;
    if (!name) return;
    names.push(name);
    timer ??= setTimeout(send, WAIT_MS);
  };
  const onHide = () => {
    if (document.visibilityState === "hidden") send();
  };

  // While it goes down, so a button that stops the event or is gone after it counts too.
  document.addEventListener("click", onClick, true);
  document.addEventListener("visibilitychange", onHide);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("visibilitychange", onHide);
  };
}
