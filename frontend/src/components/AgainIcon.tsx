import ui from "../theme/ui.module.css";

/** An arrow in a circle: made once more. It turns while that is under way. */
export function AgainIcon({ turning = false }: { turning?: boolean }) {
  return (
    <svg
      width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={turning ? ui.turning : undefined}
    >
      <path d="M19.4 15A8 8 0 1 1 18 6.7l2 2.3M20 4.2V9h-4.8" />
    </svg>
  );
}
