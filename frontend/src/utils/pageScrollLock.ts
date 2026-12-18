// One count for every dialog that stills the page behind it. Each used to save
// and restore body.style.overflow on its own, so two whose lifetimes overlap
// restored each other's "hidden": the invite dialog closing in the commit the
// old first-run dialog opened left the page unscrollable until a reload. Counting
// makes the order they open and close in irrelevant.
let holders = 0;
let before = "";

/** Stops the page scrolling until every returned release has run (once each). */
export function lockPageScroll(): () => void {
  if (holders++ === 0) {
    before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  return () => {
    if (--holders === 0) document.body.style.overflow = before;
  };
}
