# Building the new look ("Klidný trh")

Status: approved direction (Q56), approved UX (Q57), build order approved (Q58):
the look first with today's behaviour, then the ten new behaviours one PR each.
Source of truth for the look: the UX canvas
(https://claude.ai/artifact/FNaLgmcjChEx24mKzwBnzC, boards `Ux-Map`, `Ux-P-*`,
`Ux-D-*`) and `frontend/public/brand/tokens.json` (values, live at /brand).
Every board and the reusable component specs: `docs/visual-remake-inventory.md`.

## What "the look" includes

Not only colours. The drawings turn today's single long page into screens:

| | Phone | Desktop |
|---|---|---|
| Frame | Top bar (wordmark, account) and a 5-tab bottom bar: Dnes, Plány, + Nové, Lednice, Nákup | Three panels: left (Nové jídlo, Dnes / Kalendář / Kuchařka, plan list, settings), main, right (Lednice and Nákup tabs) |
| Plans, calendar, cookbook | One Plány tab with a section switch; the two FABs go | Left panel links; the FABs go |
| Fridge | Its own tab | Always visible in the right panel |
| Shopping list | Its own tab | Right panel tab |
| Generating | Its own waiting screen, then the result or the draft | Same, in the main panel |
| Settings | A section index, then sub-screens | Sections in the main panel |
| Cook mode, Scan | Full screen | Full screen |

So the look is built as: invisible groundwork, then the frame (navigation) with
today's components placed in it, then each screen restyled to the drawings.

## Technical choices

**Colours are CSS variables, set from tokens.json.** `src/theme/tokens.ts` (shared
with the brand page) gives a typed map `T`: `color: T.fgMuted` is
`"var(--fg-muted)"`, which works in an inline `style={{ … }}` where a media query
cannot. `installTheme()` sets the variables on `<html>` for the OS scheme and
follows changes. Light and dark therefore come from the same token pairs that
`src/brand/render.test.ts` checks for AA, which retires the app's recurring
dark-mode bug class by construction. `PAGE_TEXT`, `MUTED_PAGE_TEXT` and
`usePrefersDark` (`constants/theme.ts`) went away once every screen had
migrated (step 12c).

**The contrast guard reads tokens.** `findInlineColorPairs` resolves `T.key` and
`"var(--key)"` and checks such a pair in both schemes (done in the groundwork
PR, with a negative control). A ratchet test counts hex literals per component
file: the count may only fall, a migrated file must hold none, and the last PR
sets the total to zero. The admin dashboard keeps its own light palette
(`components/admin/theme.ts`, English, pinned surface); it is not part of the
remake.

**Restyled screens use CSS Modules (Q65, 2026-12-07).** From step 4 on, a screen's
look lives in its own `*.module.css` next to the component (Vite builds them in,
no library), with the shared pieces in `src/theme/ui.module.css`. Inline styles
cannot express hover, pressed or disabled states or width rules, and a custom
inline border silently cancelled the base hover style. A module colours only
through the token variables: `src/test/cssModules.test.ts` fails a literal
colour, an unknown variable, a background without a text colour, any pair under
AA in either scheme, a class a component reads that the module lacks, and a class
nobody reads. Per-device layout stays in `useIsMobile()`, because phone and
desktop boards differ in structure, not only in sizes. The frameworks stay:
React with Vite, and FastAPI, whose Python carries the AI core (model SDKs,
Pydantic structured output, the local embedding model, the evals).

**Screens are URLs, no router library.** nginx already serves `app.html` for every
`/app/*` path (`location /app/`). A small view store reads `location.pathname`,
writes it with `history.pushState`, and listens to `popstate`, so the phone's
back button goes back a screen instead of leaving the app. Paths: `/app` (Dnes),
`/app/plans`, `/app/plans/calendar`, `/app/plans/cookbook`, `/app/new`,
`/app/fridge`, `/app/shopping`, `/app/settings[/<section>]`. The existing query
links (`?verify_token=`, `?reset_token=`, `?invite=`, `?billing=`) keep working on
`/app`. Phone or desktop frame is chosen by `useIsMobile()`, as today.

**Type and shape.** Archivo (already self-hosted via
`@fontsource-variable/archivo`), the six type styles of tokens.json, radius 4,
targets of at least 44 px, the 16 px field floor on phones (`index.css`,
`.claude/rules/frontend.md`).

## PR sequence

Each PR keeps every behaviour as it is today and ends green with the contrast
suite, the ratchet, the full Vitest run and a dark and light browser pass.

1. **Groundwork** (no visible change): `theme/tokens.ts`, the guard reading
   tokens, the ratchet test, this document.
2. **Ground and base styles**: `index.css` on the variables (ground, ink,
   Archivo, base button, input, link and focus styles), `installTheme()` in
   `main.tsx`, the manifest's `theme_color`. Includes a sweep of every foreground
   colour declared without a background (the guard cannot see what it lands on;
   on the warm grey ground a grey like `#6b7280` drops under 4.5:1).
3. **Frame**: the view store, phone top bar and tab bar, desktop three panels,
   today's components placed into the screens unchanged, the FABs removed, the
   feedback bubble moved above the tab bar.
4. **Dnes and the recipe**, including the plan list and draft review.
5. **Nové**: the Cook now and Plan forms, the waiting screen, the results.
   The forms keep today's fields: the board's four meal types are today's
   eleven in a select, and the meals-per-day count stays a count.
6. **Lednice**: fridge list, item editor, scan.
7. **Nákup**.
8. **Cook mode** and its timers.
9. **Kalendář and Kuchařka**.
10. **Settings**: section index or panes, household, paywall, account dialogs,
    and the form pieces Settings shares with the Nové forms: the diet chips,
    the ingredient chip field, the consent box and the per-day editor. They
    keep the old look until then, because Settings (and the first-run dialog,
    step 11) still pin a white card around them, and token colours would go
    light on it in dark mode.
11. **Login and first run**.
12. **Clean-up**: remove `PAGE_TEXT` and `usePrefersDark`, the ratchet at zero,
    and a token focus ring again (two layers, e.g. `outline` in `--fg` over a
    `box-shadow` in `--bg`), which only works once no surface pins white. Until
    then focus was the browser's ring (#679); step 12d drew the token ring.
    Skip links to the screen and to the right panel too: on a wide computer
    the panel follows `<main>` in the tab order, 10 to 30 stops in, and the
    sidebar has no Fridge link there.

Then the ten new behaviours, one PR each, in the Q58 order: drafts in the plans
list and calendar, fridge units, saved shopping ticks, optional onboarding
preferences, cook from the cookbook, "+" use-soon items, one finish screen,
language in Settings, draft shopping list, per-meal calendar chips.

## What the drawings show that is NOT built in the look PRs

The look PRs build today's behaviour. These appear on boards but are neither
today's behaviour nor among the ten, so they wait for their own decision (Q64):

- "Jiný recept" (regenerate a Cook now result).
- Meal type preselected by the time of day.
- "Jídla každý den" as meal-type toggles instead of a meals-per-day count.
- Forms that remember the last choice.
- The "Zítra: ..." summary line and the "Na řadě" next-meal status on Dnes.
- Summary banners for food past its date (today: a badge per row).
- Drag and drop on the desktop scan.
- A "Požádat o přístup" button on the login screen.
- The phone "Upravit" next to the diet line editing the saved household profile
  (today the forms choose diets per run).

Where boards disagree or miss a screen, the look PRs use (Q64 defaults):

- Lock: the ink fill of every other toggle, on both devices.
- Household invite: today's one-time token, on both devices.
- "Kdo jí": today's checkbox per person, on both devices.
- Fridge sort: today's three options (date, name, quantity).
- Member avatar: square with radius 4, as every other corner.
- Feedback: the bug bubble (#676) plus the Settings entry opening the same form.
- Running cook timers: where they are today until a board draws them.
- Desktop screens not drawn (finish, fridge item, first run, plan menus): the
  phone layout, in the main panel.
- Phone scan: keeps today's per-scan groups, duplicate warning and the
  "V lednici bude ..." preview, which the phone board leaves out.
- Shopping ticks: saved since B3, on the household's one list since Q86 (#782), and a
  draft's own list has none (B9), so its "Odškrtnutí se neukládá" line is gone.

## Risks

- **Prod sees the migration.** Merging is the deploy. Between the frame PR and
  the last screen PR, restyled and old screens sit side by side. Registration is
  closed, so only the owner's household and invited testers see it.
- **The ground change (PR 2) can push old greys under AA.** Its sweep is the
  answer; the frame PR must not start before it is green in both schemes.
- **Tests that find elements by layout** (the FAB tests, the single-page App
  tests) move with the frame PR rather than being deleted.
