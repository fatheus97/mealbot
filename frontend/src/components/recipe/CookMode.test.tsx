import { StrictMode, type ReactNode, type ReactElement } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CookMode } from './CookMode';
import { useLocaleStore, DEFAULT_LOCALE } from '../../store/useLocaleStore';
import { untranslatedEnglishIn } from '../../test/i18nAssertions';
import { CookTimerProvider } from '../../contexts/CookTimerContext';
import { parseDurationSeconds, tokenizeStepTimers, TIME_WORD_TABLES } from './cookMode.utils';
import { createTestQueryClient, setMobileViewport } from '../../test/test-utils';
import { fetchCookTemperatures } from '../../api';
import type { PlannedMeal } from '../../types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import styles from './CookMode.module.css';
import ui from '../../theme/ui.module.css';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  fetchCookTemperatures: vi.fn(),
}));

const KEY = 'cookmode:test:0:0';

// jsdom applies no module CSS, so a rule is read from the sheet itself.
const sheet = readFileSync(resolve(process.cwd(), 'src/components/recipe/CookMode.module.css'), 'utf8');
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
};

// CookMode asks the server for its temperature lines, so every render needs
// a QueryClient; a fresh one per render keeps answers from leaking.
function Queries({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>;
}
const renderQ = (ui: ReactElement) => render(ui, { wrapper: Queries });

function sampleMeal(): PlannedMeal {
  return {
    name: 'Tomato Soup',
    meal_type: 'soup',
    meal_type_label: 'Soup',
    ingredients: [
      { name: 'tomato', quantity_grams: 300, is_spice: false },
      { name: 'salt', quantity_grams: 5, is_spice: true },
    ],
    steps: ['Chop the onion', 'Simmer for 10 minutes', 'Serve hot'],
    total_time_minutes: 20,
  };
}

function renderCookMode(overrides: Record<string, unknown> = {}) {
  const onDone = vi.fn();
  const onClose = vi.fn();
  renderQ(
    <CookTimerProvider>
      <CookMode meal={sampleMeal()} storageKey={KEY} onDone={onDone} onClose={onClose} {...overrides} />
    </CookTimerProvider>,
  );
  return { onDone, onClose };
}

beforeEach(() => {
  localStorage.clear();
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  vi.mocked(fetchCookTemperatures).mockReset().mockResolvedValue({ lines: [] });
});

// Numbers no source prints, so a line can only show them if it renders the
// server's figures rather than its own (design check 7).
const ODD = {
  lines: [
    { category: 'poultry' as const, core_c: 81, hold_c: 77, hold_min: 3, us_only: false, sources: ['szu' as const, 'fsa' as const, 'efsa' as const] },
    { category: 'fish' as const, core_c: 59, hold_c: null, hold_min: null, us_only: true, sources: ['usda' as const] },
  ],
};

describe('CookMode cooking temperatures', () => {
  it('shows one line per category with the server\'s numbers and sources, on every step', async () => {
    vi.mocked(fetchCookTemperatures).mockResolvedValue(ODD);
    const user = userEvent.setup();
    renderCookMode();
    expect(
      await screen.findByText(
        'Poultry: cook until the middle reaches at least 81 °C, or 77 °C for 3 minutes. '
          + 'Sources: Czech National Institute of Public Health (SZÚ), UK FSA, EFSA (EU).',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Fish and shellfish: cook until the middle reaches at least 59 °C. '
          + 'US guidance. Source: US Department of Agriculture (USDA).',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByText(/at least 81 °C/)).toBeInTheDocument();
    expect(fetchCookTemperatures).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchCookTemperatures).mock.calls[0]).toEqual([sampleMeal().ingredients, null]);
  });

  it('names the planned meal, so the server matches in its plan\'s language', async () => {
    renderCookMode({ mealEntryId: 42 });
    await waitFor(() => expect(fetchCookTemperatures).toHaveBeenCalledWith(sampleMeal().ingredients, 42));
  });

  it('always shows the line for people at higher risk, with links in a new tab', async () => {
    renderCookMode();
    await waitFor(() => expect(fetchCookTemperatures).toHaveBeenCalled());
    expect(screen.getByText(/Stricter advice applies/)).toBeInTheDocument();
    expect(screen.queryByText(/cook until the middle/)).not.toBeInTheDocument();
    for (const name of ['NHS', 'SZÚ']) {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link.closest('section')).toHaveClass(styles.temps);
    }
    // Not marked by colour alone (WCAG 1.4.1): the global style drops
    // underlines, so the temperature box puts them back.
    expect(moduleRule('.temps a')).toMatch(/text-decoration: underline;/);
  });

  it('heads the temperature lines in a box of their own', async () => {
    vi.mocked(fetchCookTemperatures).mockResolvedValue(ODD);
    renderCookMode();
    const box = screen.getByRole('region', { name: 'Core temperature' });
    expect(await within(box).findByText(/81 °C/)).toBeInTheDocument();
    expect(within(box).getByText(/Stricter advice applies/)).toBeInTheDocument();
  });

  it('says the lookup failed and keeps the higher-risk line', async () => {
    // Silence would read as "nothing here needs cooking through".
    vi.mocked(fetchCookTemperatures).mockRejectedValue(new Error('down'));
    renderCookMode();
    expect(await screen.findByText('Cooking temperatures could not be loaded for this dish.')).toBeInTheDocument();
    expect(screen.getByText(/Stricter advice applies/)).toBeInTheDocument();
    expect(screen.queryByText(/cook until the middle/)).not.toBeInTheDocument();
  });

  it('skips a category or source this build does not know instead of showing a raw key', async () => {
    const unknown = JSON.parse(JSON.stringify(ODD)) as typeof ODD;
    (unknown.lines[0] as { category: string }).category = 'game';
    (unknown.lines[1].sources as string[]).push('who');
    vi.mocked(fetchCookTemperatures).mockResolvedValue(unknown);
    renderCookMode();
    await waitFor(() => expect(fetchCookTemperatures).toHaveBeenCalled());
    await screen.findByText(/Stricter advice applies/);
    expect(screen.queryByText(/storage\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/cook until the middle/)).not.toBeInTheDocument();
  });

  it('asks nothing for a dish with no ingredients', () => {
    renderCookMode({ meal: { ...sampleMeal(), ingredients: [] } });
    expect(fetchCookTemperatures).not.toHaveBeenCalled();
    expect(screen.getByText(/Stricter advice applies/)).toBeInTheDocument();
  });

  it('leaves no untranslated English in the lines when switched to Czech', async () => {
    vi.mocked(fetchCookTemperatures).mockResolvedValue(ODD);
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    renderCookMode({ meal: { ...sampleMeal(), name: 'Rajská polévka', meal_type_label: 'Polévka' } });
    expect(
      await screen.findByText(
        'Drůbež: tepelně upravte tak, aby střed dosáhl aspoň 81 °C, nebo 77 °C po dobu 3 minut. '
          + 'Zdroje: Státní zdravotní ústav (SZÚ), britská agentura FSA, evropský úřad EFSA.',
      ),
    ).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});

describe('CookMode translation', () => {
  it('leaves no untranslated English when switched to Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // Czech server label on purpose — the model writes meal_type_label in the
    // plan's language, and the component prefers it over the
    // dictionary. The shared fixture's English "Soup" would fail the assertion
    // on test data rather than on a missing translation.
    renderCookMode({ meal: { ...sampleMeal(), name: 'Rajská polévka', meal_type_label: 'Polévka' } });
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it('stays translated with the ingredients panel open', () => {
    // A conditional branch the default render never shows — the shape that let
    // English ship twice in earlier slices. The panel is the phone's.
    setMobileViewport(true);
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    renderCookMode({ meal: { ...sampleMeal(), name: 'Rajská polévka', meal_type_label: 'Polévka' } });
    fireEvent.click(screen.getByRole('button', { name: 'Suroviny' }));
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it('names the step buttons and the progress in Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    renderCookMode({ meal: { ...sampleMeal(), name: 'Rajská polévka', meal_type_label: 'Polévka' } });
    expect(screen.getByRole('button', { name: 'Zpět' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Další' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Postup vaření' })).toHaveAttribute('aria-valuetext', 'Krok 1 z 3');
    expect(screen.getByRole('region', { name: 'Teplota uvnitř jídla' })).toBeInTheDocument();
  });
});

describe('CookMode note', () => {
  it('puts the note before the cooking lines on the last step', async () => {
    const user = userEvent.setup();
    renderCookMode({ note: 'Some of this dish is planned as leftovers.' });
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.click(screen.getByRole('button', { name: /Next/ }));
    const note = screen.getByText(/planned as leftovers/);
    const risk = screen.getByText(/Stricter advice applies/);
    expect(note.compareDocumentPosition(risk) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the note on the last step only', async () => {
    const user = userEvent.setup();
    renderCookMode({ note: 'Some of this dish is planned as leftovers.' });
    expect(screen.queryByText(/planned as leftovers/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByText(/planned as leftovers/)).toBeInTheDocument();
  });

  it('shows nothing without a note', async () => {
    const user = userEvent.setup();
    renderCookMode();
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.queryByText(/planned as leftovers/)).not.toBeInTheDocument();
  });
});

describe('parseDurationSeconds', () => {
  it('parses minutes and hours; rejects bare numbers', () => {
    expect(parseDurationSeconds('Simmer for 10 minutes')).toBe(600);
    expect(parseDurationSeconds('bake 25 min')).toBe(1500);
    expect(parseDurationSeconds('rest 1 hour')).toBe(3600);
    expect(parseDurationSeconds('chill 90 mins')).toBe(5400);
    // Compound durations sum hours + minutes (not truncated to the first token).
    expect(parseDurationSeconds('Simmer for 1 hour 30 minutes')).toBe(5400);
    expect(parseDurationSeconds('2 hrs 15 min')).toBe(8100);
    expect(parseDurationSeconds('bake at 200 degrees')).toBeNull();
    expect(parseDurationSeconds('Serve hot')).toBeNull();
  });

  // The bug this module was rewritten for: steps are written in the user's
  // `language` preference, so an English-only matcher left the timer feature
  // dead for every non-English user. `\b` cannot sit between "min" and "ut",
  // so Czech "5 minut" never matched at all.
  it.each([
    ['Czech', 'Vařte 5 minut, dokud se nezatáhnou', 300],
    ['Slovak', 'Varte 25 minút', 1500],
    ['Slovak, one', 'Opekajte 1 minútu', 60],
    ['Polish', 'Gotuj przez 15 minut', 900],
    ['German', '20 Minuten backen', 1200],
    ['Spanish', 'Cocinar durante 20 minutos', 1200],
    ['French', 'Cuire 45 minutes', 2700],
    ['Italian', 'Cuocere per 2 ore', 7200],
    ['Dutch', 'Bak 30 minuten', 1800],
    ['Swedish', 'Varken i 10 minuter', 600],
    ['Hungarian', 'Főzzük 10 percig', 600],
    ['Turkish', 'Pişirin 25 dakika', 1500],
    ['Russian', 'Готовьте 20 минут', 1200],
    ['Chinese', '加热5分钟', 300],
    ['Japanese', '5分間煮る', 300],
    ['Korean', '5분 동안 끓이세요', 300],
  ])('parses a duration written in %s', (_lang, step, expected) => {
    expect(parseDurationSeconds(step)).toBe(expected);
  });

  it('sums compound durations across scripts', () => {
    expect(parseDurationSeconds('Pečte 1 hodinu 30 minut')).toBe(5400);
    expect(parseDurationSeconds('1時間30分煮込む')).toBe(5400);
    expect(parseDurationSeconds('2 minuty 30 sekund')).toBe(150);
  });

  it('reads over the one word between the number and its unit', () => {
    expect(parseDurationSeconds('Add the garlic and cook for 2 more minutes.')).toBe(120);
    expect(parseDurationSeconds('Roast for 1 additional hour')).toBe(3600);
    expect(parseDurationSeconds('Vařte 5 dalších minut')).toBe(300);
    expect(parseDurationSeconds('Add 2 more eggs and stir for a minute')).toBeNull();
  });

  it('accepts seconds and the European decimal comma', () => {
    expect(parseDurationSeconds('Rest for 30 seconds')).toBe(30);
    expect(parseDurationSeconds('Odpočívat 45 sekund')).toBe(45);
    // "1,5 hodiny" is 90 minutes — a comma is a decimal point across most of
    // the EU, and the LLM writes in the user's locale.
    expect(parseDurationSeconds('Vařte 1,5 hodiny')).toBe(5400);
    expect(parseDurationSeconds('bake 1.5 hours')).toBe(5400);
  });

  it('does not arm a timer on quantities, temperatures or adjectives', () => {
    expect(parseDurationSeconds('Bake at 200 C until golden')).toBeNull();
    expect(parseDurationSeconds('Add 200 g flour and 2 eggs')).toBeNull();
    expect(parseDurationSeconds('Přidejte 2 lžíce oleje')).toBeNull();
    expect(parseDurationSeconds('Nakrájejte na 3 díly')).toBeNull();
    // The trailing-boundary guard: an adjective built on the unit stem is not a
    // duration mention. This is what the CJK branch must NOT regress.
    expect(parseDurationSeconds('A 5 minutová pauza')).toBeNull();
    // Over the 6h cap — a marinade, not a hands-on timer.
    expect(parseDurationSeconds('Marinate for 24 hours')).toBeNull();
    expect(parseDurationSeconds('Marinujte 24 hodin')).toBeNull();
  });

  // "time"/"timer" are Norwegian/Danish for "hour" but also ordinary English
  // nouns that follow a digit in normal recipe prose. Including them armed a
  // bogus 1-hour countdown for English users, so they are deliberately absent.
  it('does not treat the English nouns "time"/"timer" as an hour', () => {
    expect(parseDurationSeconds('Turn the steak 1 time during cooking')).toBeNull();
    expect(parseDurationSeconds('Flip it 1 time')).toBeNull();
    expect(parseDurationSeconds('Set 1 timer for the pasta')).toBeNull();
    // The unambiguous hour spellings still work.
    expect(parseDurationSeconds('rest 1 hour')).toBe(3600);
    expect(parseDurationSeconds('Bake 2 h at 180')).toBe(7200);
  });

  // Rounding happens BEFORE the zero-check: a sub-second total clears `> 0`
  // but rounds to 0, and tokenizeStepTimers only null-checks — so a 0 would
  // render a tappable button that silently does nothing.
  it('rejects a sub-second duration instead of emitting a dead 0', () => {
    expect(parseDurationSeconds('Blend 0,4 sekundy')).toBeNull();
    expect(parseDurationSeconds('Blend 0.4 seconds')).toBeNull();
    expect(tokenizeStepTimers('Blend 0,4 sekundy').every((s) => s.seconds === null)).toBe(true);
    // Just above the rounding threshold still arms.
    expect(parseDurationSeconds('Blend 0,6 sekundy')).toBe(1);
  });

  it('keeps the word tables well-formed', () => {
    const { hour, minute, second } = TIME_WORD_TABLES;
    const all = [...hour, ...minute, ...second];
    // The alternation is interpolated into a RegExp unescaped, so a word
    // carrying a metacharacter would silently corrupt the whole pattern.
    // Combining marks count: Devanagari "घंटा" and Thai "ชั่วโมง" are \p{M}
    // sequences over their base letters, not bare \p{L}.
    for (const word of all) {
      expect(word, `"${word}" must be letters/marks only`).toMatch(/^[\p{L}\p{M}]+$/u);
    }
    // A word listed under two units would be counted twice by the summing
    // parser ("5 x" = 5h AND 5min), so the tables must stay disjoint.
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('CookMode', () => {
  it('shows the first step and step progress', () => {
    renderCookMode();
    expect(screen.getByText('Chop the onion')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Cooking progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(bar).toHaveAttribute('aria-valuemax', '3');
    expect(bar).toHaveAttribute('aria-valuetext', 'Step 1 of 3');
  });

  it('heads a desktop with the meal type and the dish, which names the dialog', () => {
    setMobileViewport(false);
    renderCookMode();
    const dialog = screen.getByRole('dialog', { name: 'Tomato Soup' });
    expect(dialog).not.toHaveClass(styles.phone);
    expect(within(dialog).getByText('Soup')).toHaveClass(ui.eyebrow);
    expect(screen.getByRole('heading', { name: 'Tomato Soup' })).toHaveClass(styles.title);
  });

  it('speaks of a time to tap only in a step that has one', () => {
    renderCookMode();
    expect(screen.getByText('Set a timer:')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByText('Tap a time in the step, or set one:')).toBeInTheDocument();
  });

  it('puts the step count in the top bar on a phone, the dish under it', () => {
    setMobileViewport(true);
    renderCookMode();
    const dialog = screen.getByRole('dialog', { name: 'Tomato Soup' });
    expect(dialog).toHaveClass(styles.overlay, styles.phone);
    const stepOf = screen.getByText('Step 1 of 3');
    expect(stepOf.closest('header')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Tomato Soup' })).toHaveClass(styles.mealName);
    // A phone's Back and Next are the big targets at the bottom.
    expect(moduleRule('.phone .nav > button')).toMatch(/min-height: 60px;/);
    // The timer hint takes its own line there, so the minutes field never
    // wraps away from its Set timer button.
    expect(screen.getByText('Set a timer:')).toHaveClass(styles.customHint);
    expect(moduleRule('.phone .customHint')).toMatch(/flex-basis: 100%;/);
    // index.css floors phone fields at min-height 40px !important; a height wins.
    expect(moduleRule('.customInput')).toMatch(/^\s+height: 44px;/m);
  });

  it('opens the ingredients over the whole screen on a phone', async () => {
    setMobileViewport(true);
    const user = userEvent.setup();
    renderCookMode();
    // No list until asked for: the step needs the room.
    expect(document.querySelector('aside')).toBeNull();
    expect(screen.queryByText('tomato')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /^ingredients$/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);

    const aside = document.querySelector('aside');
    expect(aside).toHaveClass(styles.sheet);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(aside!.textContent).toMatch(/tomato/i);
    expect(moduleRule('.sheet')).toMatch(/position: fixed;\s+inset: 0;/);
    // The button comes first under the step: the temperatures, the awake line
    // and the timers all arrive after it, so none of them can move it.
    const side = toggle.parentElement!;
    expect(side).toHaveClass(styles.side);
    expect(side.firstElementChild).toBe(toggle);
    // No rule may push it to the foot again, phone-scoped or not.
    expect(sheet).not.toMatch(/ingredientsToggle \{[^}]*margin-top: auto/);
    await user.click(screen.getByRole('button', { name: /hide ingredients/i }));
    expect(document.querySelector('aside')).toBeNull();
  });

  it('shows the ingredients beside the step on a desktop, with no toggle', () => {
    setMobileViewport(false);
    renderCookMode();
    const box = screen.getByRole('region', { name: 'Ingredients' });
    expect(box).toHaveClass(styles.box);
    expect(box.parentElement).toHaveClass(styles.side);
    expect(within(box).getByText('tomato')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^ingredients$/i })).not.toBeInTheDocument();
    expect(document.querySelector('aside')).toBeNull();
  });

  it('says the screen stays on only while the wake lock is held', async () => {
    let release: () => void = () => {};
    const sentinel = {
      release: vi.fn(() => Promise.resolve()),
      addEventListener: (_: 'release', fn: () => void) => {
        release = fn;
      },
    };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: vi.fn(() => Promise.resolve(sentinel)) },
    });
    try {
      renderCookMode();
      // Its room is kept from the start, so turning on moves nothing; until
      // the lock is held it is hidden from sight and from screen readers.
      const line = screen.getByText('The screen stays on while you cook.');
      expect(line).toHaveClass(styles.awake);
      expect(line).toHaveAttribute('aria-hidden', 'true');
      expect(moduleRule('.awake[aria-hidden="true"]')).toMatch(/visibility: hidden;/);
      await waitFor(() => expect(line).toHaveAttribute('aria-hidden', 'false'));
      // The browser let go (the tab hid): the claim goes, its room stays.
      act(() => release());
      expect(line).toHaveAttribute('aria-hidden', 'true');
      expect(line).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'wakeLock');
    }
  });

  it('pages on a swipe anywhere in the step area, not only on the text', () => {
    // A short step is one line: the old full-height target must not shrink to it.
    renderCookMode();
    const temps = screen.getByRole('region', { name: 'Core temperature' });
    fireEvent.touchStart(temps, { changedTouches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchEnd(temps, { changedTouches: [{ clientX: 200, clientY: 208 }] });
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();
  });

  it('scrolls the whole screen when it is too short, so Next stays reachable', () => {
    // jsdom has no layout; the rules are what keeps a phone on its side usable.
    expect(moduleRule('.overlay')).toMatch(/overflow-y: auto;/);
    // A fixed floor on the whole box: 40vh on the content box pushed Next off
    // a 360x640 phone once two timers ran.
    expect(moduleRule('.body')).toMatch(/box-sizing: border-box;\s+min-height: 180px;/);
    // The sheet is pinned to the screen, not to the scrolled overlay.
    expect(moduleRule('.sheet')).toMatch(/position: fixed;/);
  });

  it('drops the line, room and all, when the browser refuses the lock', async () => {
    const request = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    try {
      renderCookMode();
      await waitFor(() => expect(request).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.queryByText('The screen stays on while you cook.')).not.toBeInTheDocument(),
      );
    } finally {
      Reflect.deleteProperty(navigator, 'wakeLock');
    }
  });

  it('claims nothing about the screen where the browser cannot keep it on', () => {
    renderCookMode();
    expect(screen.queryByText('The screen stays on while you cook.')).not.toBeInTheDocument();
  });

  it('advances with Next and persists the step to localStorage', async () => {
    const user = userEvent.setup();
    renderCookMode();
    await user.click(screen.getByRole('button', { name: /next/i }));
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();
    // Step 2's "10 minutes" renders as an inline tappable timer button.
    expect(screen.getByRole('button', { name: /^10 minutes$/i })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(KEY) as string).step).toBe(1);
  });

  it('goes back with Back', async () => {
    const user = userEvent.setup();
    renderCookMode();
    await user.click(screen.getByRole('button', { name: /next/i }));
    await user.click(screen.getByRole('button', { name: /back/i }));
    expect(screen.getByText('Chop the onion')).toBeInTheDocument();
  });

  it('swipes left for next step and right for previous', () => {
    renderCookMode();
    // The step area carries the touch handlers; a touch on the step's text
    // reaches it, and the paragraph persists across step changes.
    const stepArea = screen.getByText('Chop the onion').parentElement!;

    // Swipe left (finger moves right → left) → next step.
    fireEvent.touchStart(stepArea, { changedTouches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchEnd(stepArea, { changedTouches: [{ clientX: 200, clientY: 208 }] });
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();

    // Swipe right → previous step.
    fireEvent.touchStart(stepArea, { changedTouches: [{ clientX: 200, clientY: 200 }] });
    fireEvent.touchEnd(stepArea, { changedTouches: [{ clientX: 320, clientY: 196 }] });
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('ignores taps and vertical scrolls (only decisive horizontal swipes page)', () => {
    renderCookMode();
    const stepArea = screen.getByText('Chop the onion').parentElement!;

    // Tap (no movement) — must not navigate.
    fireEvent.touchStart(stepArea, { changedTouches: [{ clientX: 200, clientY: 200 }] });
    fireEvent.touchEnd(stepArea, { changedTouches: [{ clientX: 205, clientY: 202 }] });
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();

    // Vertical-dominant drag (scrolling a long step) — must not navigate.
    fireEvent.touchStart(stepArea, { changedTouches: [{ clientX: 200, clientY: 100 }] });
    fireEvent.touchEnd(stepArea, { changedTouches: [{ clientX: 230, clientY: 300 }] });
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('resumes from the saved step on mount', () => {
    localStorage.setItem(KEY, JSON.stringify({ step: 2 }));
    renderCookMode();
    expect(screen.getByText('Serve hot')).toBeInTheDocument();
    expect(screen.getByText('Step 3 of 3')).toBeInTheDocument();
  });

  it('Done on the last step calls onDone and leaves storage for the parent', async () => {
    const user = userEvent.setup();
    localStorage.setItem(KEY, JSON.stringify({ step: 2 }));
    const { onDone } = renderCookMode({ doneLabel: 'Mark as cooked' });
    await user.click(screen.getByRole('button', { name: /mark as cooked/i }));
    expect(onDone).toHaveBeenCalledTimes(1);
    // CookMode does NOT clear storage itself — the parent clears it only after
    // the cook mutation succeeds, so a failed cook can resume from the same step.
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it('disables the manual timer for an over-cap (>6h) value', async () => {
    const user = userEvent.setup();
    renderCookMode();
    await user.type(screen.getByLabelText(/custom timer minutes/i), '999999');
    expect(screen.getByRole('button', { name: /set timer/i })).toBeDisabled();
  });

  it('Close calls onClose and keeps the saved step', async () => {
    const user = userEvent.setup();
    const { onClose } = renderCookMode();
    await user.click(screen.getByRole('button', { name: /next/i })); // writes step 1
    await user.click(screen.getByRole('button', { name: /close cooking mode/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  // #5: pressing the browser/hardware Back button used to navigate the whole
  // app away instead of closing the overlay — nothing listened for it — which
  // unmounted everything and lost the in-memory generated recipe with it.
  describe('hardware/browser Back button (#5)', () => {
    it('pushes a history entry on mount, so Back has something of ours to consume first', () => {
      renderCookMode();
      expect(history.state).toMatchObject({ cookMode: true });
    });

    it('treats Back (popstate) as a close request instead of letting the app navigate away', () => {
      const { onClose } = renderCookMode();
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('pops its history entry when closed via the UI (not Back), so a later Back only takes one press to leave', () => {
      // Mocked rather than let the real navigation run: jsdom queues
      // history.back()'s traversal asynchronously, and this file renders (and
      // auto-cleanup-unmounts) CookMode dozens of times, so real navigations
      // pile up unpredictably across tests. Asserting the call happened is the
      // deterministic version of the same behavioural claim.
      const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const { unmount } = renderQ(
        <CookTimerProvider>
          <CookMode meal={sampleMeal()} storageKey={KEY} onDone={vi.fn()} onClose={vi.fn()} />
        </CookTimerProvider>,
      );
      unmount();
      expect(backSpy).toHaveBeenCalledTimes(1);
    });

    // Review finding on PR #397: history.back() pops whatever is on top of
    // the GLOBAL stack, not necessarily the entry this instance pushed. If a
    // future call site ever swaps CookMode instances within the same commit,
    // an old instance's queued back() could otherwise pop a NEW instance's
    // entry instead of its own. The per-mount id in the pushed state guards
    // against that — simulate the race by tampering with the top-of-stack
    // entry between mount and unmount, as a swapped-in instance would.
    it("never pops an entry it didn't push (the top-of-stack entry belongs to a different mount)", () => {
      const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const { unmount } = renderQ(
        <CookTimerProvider>
          <CookMode meal={sampleMeal()} storageKey={KEY} onDone={vi.fn()} onClose={vi.fn()} />
        </CookTimerProvider>,
      );
      expect(history.state).toMatchObject({ cookMode: true });
      // Simulate a different instance's entry now sitting on top — same
      // shape, different mountId.
      history.replaceState({ cookMode: true, mountId: -1 }, '');
      unmount();
      expect(backSpy).not.toHaveBeenCalled();
    });

    // Review finding on PR #397: main.tsx renders the real app under
    // <StrictMode>, which double-invokes mount effects in dev (setup→cleanup→
    // setup, synchronously). The cleanup's history.back() call is asynchronous
    // (spec-deferred) and can resolve AFTER the phantom re-setup has already
    // attached a new listener — so without absorbing that stray popstate, the
    // overlay that just (re-)opened would immediately self-close. history.back
    // is mocked so its real (spec-deferred) traversal never actually fires;
    // the delayed self-triggered popstate is simulated directly, exactly as it
    // would arrive once that queued call eventually resolved.
    it('under StrictMode, ignores its own delayed popstate instead of self-closing on open', () => {
      vi.spyOn(window.history, 'back').mockImplementation(() => {});
      const onClose = vi.fn();
      // The tree in main.tsx's order, StrictMode outermost. With StrictMode
      // inside the renderQ wrapper this test failed (2026-11-22).
      render(
        <StrictMode>
          <Queries>
            <CookTimerProvider>
              <CookMode meal={sampleMeal()} storageKey={KEY} onDone={vi.fn()} onClose={onClose} />
            </CookTimerProvider>
          </Queries>
        </StrictMode>,
      );
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  it('lists each ingredient with its amount, a spice without one', () => {
    renderCookMode();
    const box = screen.getByRole('region', { name: 'Ingredients' });
    const [tomato, salt] = within(box).getAllByRole('listitem');
    expect(within(tomato).getByText('tomato')).toHaveClass(styles.ingredientName);
    expect(within(tomato).getByText('300 g')).toHaveClass(styles.amount);
    // A spice is to taste: in italics, with no amount.
    expect(salt.textContent).toBe('salt');
    expect(within(salt).getByText('salt').tagName).toBe('EM');
  });

  it('makes a duration in the step a tappable timer and counts it down', () => {
    vi.useFakeTimers();
    try {
      renderCookMode();
      // Step 2 is "Simmer for 10 minutes" — the "10 minutes" itself is tappable.
      fireEvent.click(screen.getByRole('button', { name: /next/i }));
      fireEvent.click(screen.getByRole('button', { name: /^10 minutes$/i }));
      expect(screen.getByLabelText(/Timer 10:00 remaining/i)).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByLabelText(/Timer 9:57 remaining/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // Semantics deliberately changed: tapping a duration used to REPLACE the
  // running timer, which made "pasta on, now start the sauce" impossible. It
  // now adds one, and a finished timer keeps announcing itself until dismissed
  // rather than being silently discarded by the next tap.
  it('adds a second timer instead of replacing a finished one', () => {
    vi.useFakeTimers();
    try {
      renderCookMode();
      fireEvent.click(screen.getByRole('button', { name: /next/i }));
      fireEvent.click(screen.getByRole('button', { name: /^10 minutes$/i }));
      act(() => {
        vi.advanceTimersByTime(600 * 1000); // run it to completion
      });
      expect(screen.getByText(/time's up/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^10 minutes$/i }));
      // The finished one is still there awaiting acknowledgement...
      expect(screen.getByText(/time's up/i)).toBeInTheDocument();
      // ...alongside a freshly armed one.
      expect(screen.getByLabelText(/Timer 10:00 remaining/i)).toBeInTheDocument();
      expect(screen.getAllByLabelText(/Timer .* remaining/i)).toHaveLength(2);

      // Dismissing the finished one leaves the running one untouched.
      fireEvent.click(screen.getByRole('button', { name: /^dismiss$/i }));
      expect(screen.queryByText(/time's up/i)).toBeNull();
      expect(screen.getAllByLabelText(/Timer .* remaining/i)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs several timers at once, each with its own controls', () => {
    vi.useFakeTimers();
    try {
      renderCookMode({
        meal: { ...sampleMeal(), steps: ['Boil 10 minutes then simmer 3 minutes'] },
      });
      fireEvent.click(screen.getByRole('button', { name: /^10 minutes$/i }));
      fireEvent.click(screen.getByRole('button', { name: /^3 minutes$/i }));
      expect(screen.getAllByLabelText(/Timer .* remaining/i)).toHaveLength(2);

      act(() => {
        vi.advanceTimersByTime(60 * 1000);
      });
      // Both counted down independently off the same shared interval.
      expect(screen.getByLabelText(/Timer 9:00 remaining/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Timer 2:00 remaining/i)).toBeInTheDocument();

      // The shorter one finishing does not disturb the longer one.
      act(() => {
        vi.advanceTimersByTime(120 * 1000);
      });
      expect(screen.getByText(/time's up/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Timer 7:00 remaining/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // End-to-end regression for the reported bug: a plan generated with
  // `language = "Czech"` rendered its durations as inert text, so the feature
  // was invisible to any non-English user.
  it('arms a timer from a duration written in the user\'s language', () => {
    vi.useFakeTimers();
    try {
      renderCookMode({
        meal: {
          ...sampleMeal(),
          steps: ['Opékejte kuřecí nudličky 5 minut, dokud se nezatáhnou.'],
        },
      });
      fireEvent.click(screen.getByRole('button', { name: /^5 minut$/i }));
      expect(screen.getByLabelText(/Timer 5:00 remaining/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // The lock-screen stall: a decrementing counter measures ticks, not elapsed
  // time. Background tabs are throttled to ~1 tick/minute and a locked phone
  // suspends them outright, so the old implementation silently stalled. These
  // simulate that by advancing the CLOCK without letting the interval fire.
  describe('wall-clock accuracy', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    function armTenMinuteTimer() {
      renderCookMode();
      fireEvent.click(screen.getByRole('button', { name: /next/i }));
      fireEvent.click(screen.getByRole('button', { name: /^10 minutes$/i }));
    }

    it('reports true elapsed time when the interval is suspended', () => {
      armTenMinuteTimer();
      expect(screen.getByLabelText(/Timer 10:00 remaining/i)).toBeInTheDocument();

      // Phone locks: the clock keeps moving, the interval does not fire.
      act(() => {
        vi.setSystemTime(Date.now() + 4 * 60 * 1000);
      });
      // Returning to the foreground re-syncs immediately, without waiting a tick.
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      // A tick-counting countdown would still read 10:00 here.
      expect(screen.getByLabelText(/Timer 6:00 remaining/i)).toBeInTheDocument();
    });

    it('fires the alarm for a timer that expired while the screen was off', () => {
      armTenMinuteTimer();
      act(() => {
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(screen.getByText(/time's up/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Timer 0:00 remaining/i)).toBeInTheDocument();
    });

    it('does not count paused time against the timer', () => {
      armTenMinuteTimer();
      act(() => {
        vi.advanceTimersByTime(60 * 1000); // 9:00 left
      });
      fireEvent.click(screen.getByRole('button', { name: /^pause$/i }));
      expect(screen.getByLabelText(/Timer 9:00 remaining/i)).toBeInTheDocument();

      // Five minutes pass while paused — the deadline must be re-projected on
      // resume, not carried over from before the pause.
      act(() => {
        vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      });
      expect(screen.getByLabelText(/Timer 9:00 remaining/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^resume$/i }));
      act(() => {
        vi.advanceTimersByTime(30 * 1000);
      });
      expect(screen.getByLabelText(/Timer 8:30 remaining/i)).toBeInTheDocument();
    });

    it('never shows a negative remaining time', () => {
      armTenMinuteTimer();
      act(() => {
        vi.setSystemTime(Date.now() + 60 * 60 * 1000); // an hour past the deadline
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(screen.getByLabelText(/Timer 0:00 remaining/i)).toBeInTheDocument();
    });
  });

  it('navigates steps with the arrow keys', () => {
    renderCookMode();
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('surfaces a cook-failure error inside the overlay', () => {
    renderCookMode({ doneError: 'Something went wrong' });
    expect(screen.getByRole('alert')).toHaveTextContent(/something went wrong/i);
  });
});

describe('tokenizeStepTimers', () => {
  it('splits a duration mention into a tappable segment and preserves text', () => {
    const segs = tokenizeStepTimers('Simmer for 10 minutes until reduced');
    const timed = segs.filter((s) => s.seconds != null);
    expect(timed).toHaveLength(1);
    expect(timed[0].text).toBe('10 minutes');
    expect(timed[0].seconds).toBe(600);
    expect(segs.map((s) => s.text).join('')).toBe('Simmer for 10 minutes until reduced');
  });

  it('returns a single plain segment when there is no duration', () => {
    expect(tokenizeStepTimers('Serve hot')).toEqual([{ text: 'Serve hot', seconds: null }]);
  });

  // Verbatim from a real generated plan — the step in the owner's bug report.
  it('tokenizes the reported Czech step without losing a character', () => {
    const step =
      'V hluboké pánvi rozehřejte 2 lžíce olivového oleje a opékejte na něm kuřecí nudličky 5 minut, dokud se nezatáhnou.';
    const segs = tokenizeStepTimers(step);
    const timed = segs.filter((s) => s.seconds != null);
    expect(timed).toHaveLength(1);
    expect(timed[0].text).toBe('5 minut');
    expect(timed[0].seconds).toBe(300);
    // "2 lžíce" (2 tablespoons) must stay inert text — only the duration is tappable.
    expect(segs.map((s) => s.text).join('')).toBe(step);
  });

  it('emits one token per duration when a step has several', () => {
    const segs = tokenizeStepTimers('Opékejte 5 minut, poté duste 20 minut');
    expect(segs.filter((s) => s.seconds != null).map((s) => s.seconds)).toEqual([300, 1200]);
  });

  it('binds a compound duration into a single token, not two competing ones', () => {
    const segs = tokenizeStepTimers('Pečte 1 hodinu 30 minut a vyndejte');
    const timed = segs.filter((s) => s.seconds != null);
    expect(timed).toHaveLength(1);
    expect(timed[0].text).toBe('1 hodinu 30 minut');
    expect(timed[0].seconds).toBe(5400);
  });
});
