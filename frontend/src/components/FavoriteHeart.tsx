import { useI18n } from "../i18n";
import { T } from "../theme/tokens";

interface FavoriteHeartProps {
  isFavorite: boolean;
  onToggle: (next: boolean) => void;
  disabled?: boolean;
  // Tooltip override — defaults adapt to current state.
  title?: string;
  size?: number;
}

// The heart, drawn rather than typed: "♥" renders as a colour emoji on some
// platforms, which ignores CSS colour and would lose the filled/outline pair
// that carries the state.
export const HEART_PATH =
  "M12 20.5s-7.5-4.6-9.6-9.2C1 8.1 2.9 4.5 6.4 4.5c2.1 0 3.9 1.2 5.6 3.3 1.7-2.1 3.5-3.3 5.6-3.3 3.5 0 5.4 3.6 4 6.8-2.1 4.6-9.6 9.2-9.6 9.2z";

/**
 * Cookbook membership toggle. Replaces the ★ star, which read as a rating (the
 * reason the legacy 1-5 star rating was dropped in favour of this single bit).
 *
 * Ink when saved, muted when not: both hold 3:1 on the token ground and card
 * in both schemes. This is an icon-only control, so its glyph IS the component
 * and WCAG 1.4.11 wants 3:1. The star it replaced first shipped at 1.41:1 and
 * 2.06:1, which is why test/contrast.test.ts grades both tokens, and
 * FavoriteHeart.test.tsx pins which state paints which.
 */
export function FavoriteHeart({
  isFavorite,
  onToggle,
  disabled = false,
  title,
  size = 1.4,
}: FavoriteHeartProps) {
  const { t } = useI18n();
  const label = isFavorite ? t("cookbook.removeLabel") : t("cookbook.addLabel");
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isFavorite}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      data-used="favourite"
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onToggle(!isFavorite);
      }}
      style={{
        background: "none",
        border: "none",
        padding: 0,
        cursor: disabled ? "default" : "pointer",
        color: isFavorite ? T.fg : T.fgMuted,
        lineHeight: 0,
        transition: "color 0.1s",
      }}
    >
      {/*
        FILLED vs OUTLINE, not two colours of the same shape. The two colours
        are close in luminance (about 2:1 against EACH OTHER), so "saved" would
        otherwise be carried by colour alone (WCAG 1.4.1). The fill carries it.
      */}
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox="0 0 24 24"
        width={`${size}rem`}
        height={`${size}rem`}
        fill={isFavorite ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={2}
        strokeLinejoin="round"
      >
        <path d={HEART_PATH} />
      </svg>
    </button>
  );
}
