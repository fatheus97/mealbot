import type { CSSProperties } from "react";
import { colorValue } from "../theme/tokens";

/**
 * Text colours for content that sits on the ADAPTIVE PAGE BACKGROUND.
 *
 * index.css paints the `bg` token, which installTheme() switches between the
 * light and dark ground with the OS scheme. Anything painted straight onto
 * that, as opposed to onto a card/modal that pins its own surface, is on a
 * background that changes with the OS theme, while an inline hex colour does
 * not. That mismatch is the app's most-repeated bug (see
 * .claude/rules/frontend.md); a `T.key` token colour switches with it and
 * replaces these entries as screens move to the new look.
 *
 * Most of the time the fix is to NOT set a colour, or to use
 * {@link MUTED_PAGE_TEXT}. These entries are the residue: colours that carry
 * meaning (an accent, an error) and where no single hex clears WCAG AA on both
 * grounds (the old blue tab was 5.17:1 on white but 3.00:1 on the old dark
 * ground, and the lighter blue that fixed dark failed on white). Pick with
 * `usePrefersDark()`; the ratios are pinned in src/test/contrast.test.ts.
 */
export type ThemeName = "light" | "dark";

export const PAGE_TEXT = {
  /** Selected mode tab (and its underline): the ink, as every chosen state in
   *  the new look. Blue fell to 4.39:1 on the warm grey ground. */
  tabActive: { light: colorValue("light", "fg"), dark: colorValue("dark", "fg") },
  /** Unselected mode tab — deliberately quieter than the body text. */
  tabInactive: { light: colorValue("light", "fgMuted"), dark: colorValue("dark", "fgMuted") },
  /** Inline failure text + its border. */
  error: { light: "#b91c1c", dark: "#f87171" }, // 5.49:1 / 6.65:1 on the grounds
  /**
   * Secondary metadata that still has to read as a distinct tint rather than
   * dimmed body text — Fridge's mobile card meta, for one, where
   * {@link MUTED_PAGE_TEXT} would lose the slate cast the cards are built on.
   */
  muted: { light: "#475569", dark: "#94a3b8" }, // 6.44:1 / 7.18:1
} as const satisfies Record<string, Record<ThemeName, string>>;

/**
 * Muted/secondary text on the adaptive page background.
 *
 * `inherit` + `opacity` instead of a grey, because it dims whatever the adaptive
 * default already is and so cannot invert when the scheme flips — no hook and no
 * per-theme constant needed. (DietarySelector's disclaimer already does this.)
 * The opacity is still a real contrast lever: 0.75 lands at 6.92:1 on the light
 * ground and 9.09:1 on the dark one, both above the 4.5:1 AA floor. Don't lower it without
 * re-running src/test/contrast.test.ts.
 *
 * Only for the page background. Text on an explicit light surface (a modal, a
 * card) should keep using a fixed grey like #666 — that surface doesn't move.
 */
export const MUTED_PAGE_OPACITY = 0.75;

export const MUTED_PAGE_TEXT: CSSProperties = {
  color: "inherit",
  opacity: MUTED_PAGE_OPACITY,
};
