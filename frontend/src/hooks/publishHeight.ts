/**
 * A ref that keeps an element's height in a CSS variable on <html> for as long
 * as the element is there, so the page can make room for something fixed whose
 * text wraps or whose lines come and go. Call it at module level: a new ref
 * each render would measure again each render.
 */
export function publishHeight(name: `--${string}`) {
  return (el: HTMLElement | null) => {
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty(name, `${el.offsetHeight}px`);
    publish();
    // jsdom has no ResizeObserver; a real browser measures again on every change.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(name);
    };
  };
}
