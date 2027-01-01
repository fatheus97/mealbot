import { describe, it, expect, vi, afterEach, beforeEach, onTestFinished } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DraftShoppingList, SharedShoppingList } from './ShoppingList';
import { authFetch, lookupKeepTime, mergeFridgeItems } from '../api';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { renderWithProviders, setMobileViewport } from '../test/test-utils';
import { TAB_BAR_TOP_EDGE } from './nav/Navigation';
import { KEPT_LIST_KEY, KEPT_TICKS_KEY } from '../utils/keptShopping';
import { addDaysISO, todayISO } from '../utils/planDates';
import styles from './ShoppingList.module.css';
import ui from '../theme/ui.module.css';

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  mergeFridgeItems: vi.fn(),
  lookupKeepTime: vi.fn(),
}));

const sheet = readFileSync(resolve(process.cwd(), 'src/components/ShoppingList.module.css'), 'utf8');
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
};

const PLAN = 7;
const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response;

let staples: unknown[] = [];
beforeEach(() => {
  staples = [{ name: 'Flour' }];
});

/** GET /plan/{id}/shopping as the server answers it: what confirming the
 *  draft would add. `fail` answers 500 until cleared; `asked` records each
 *  request's path and its `today`. */
function draftServer(list: { name: string; quantity_grams: number; canonical_name?: string }[] = [
  { name: 'Eggs', quantity_grams: 200 },
  { name: 'Milk', quantity_grams: 500 },
  { name: 'Leeks', quantity_grams: 300 },
]) {
  const net = { fail: false };
  const asked: { path: string; today: string | null }[] = [];
  vi.mocked(authFetch).mockImplementation(async (full: string) => {
    const [path, query = ''] = full.split('?');
    asked.push({ path, today: new URLSearchParams(query).get('today') });
    if (path === '/staples') return reply(200, staples);
    if (path !== `/plan/${PLAN}/shopping`) return reply(404, null);
    return net.fail ? reply(500, { detail: 'down' }) : reply(200, list);
  });
  return { net, asked };
}

function show(props: Partial<Parameters<typeof DraftShoppingList>[0]> = {}) {
  const user = userEvent.setup();
  const view = renderWithProviders(<DraftShoppingList planId={PLAN} startDate="2026-12-03" traces={[]} {...props} />);
  return { ...view, user };
}

// No fridge time known unless a test says so.
beforeEach(() => {
  vi.mocked(lookupKeepTime).mockReset().mockResolvedValue({ keeps: null });
});

afterEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  setMobileViewport(false);
  localStorage.clear();
  vi.mocked(mergeFridgeItems).mockReset();
});

describe('DraftShoppingList', () => {
  it("asks the draft's own list for the user's own day", async () => {
    const { asked } = draftServer();
    show();
    expect(await screen.findByText('Leeks')).toBeInTheDocument();
    // Never the household's list, never the list stored at generation.
    expect(asked.filter((a) => a.path !== '/config')).toEqual([{ path: `/plan/${PLAN}/shopping`, today: todayISO() }]);
  });

  it('heads the list with the draft it is for, in the green of a draft', async () => {
    draftServer();
    show();
    const eyebrow = screen.getByText('For the draft from Dec 3, 2026');
    expect(eyebrow.closest('p')).toHaveClass(ui.eyebrow);
    expect(eyebrow).toHaveClass(styles.draft);
    expect(moduleRule('.draft')).toMatch(/color: var\(--primary-text\);/);
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeInTheDocument();
    await screen.findByText('Leeks');
  });

  it('says to read the labels where even traces must be avoided', async () => {
    draftServer();
    show({ traces: ['peanuts', 'something_dropped_later'] });
    expect(await screen.findByText('Even traces must be avoided: Peanuts. Check the label of everything packaged.')).toBeInTheDocument();
  });

  it('names an undated draft without a date', async () => {
    draftServer();
    show({ startDate: null });
    expect(screen.getByText('For this draft')).toBeInTheDocument();
    expect(screen.queryByText(/from/)).not.toBeInTheDocument();
    await screen.findByText('Leeks');
  });

  it('lists the lines with nothing to tick, and no basket count', async () => {
    draftServer();
    show();
    expect(await screen.findByText('Milk')).toBeInTheDocument();
    expect(screen.getByText('500 g')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/in the basket/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bought everything' })).not.toBeInTheDocument();
    // Only a row with a box reads as clickable.
    expect(moduleRule('.row')).not.toMatch(/cursor/);
    expect(moduleRule('label.row')).toMatch(/cursor: pointer;/);
  });

  it('explains what the list is and why nothing ticks, in its hint', async () => {
    window.localStorage.setItem('mealbot_user_id', '1');
    draftServer();
    const { user } = show();
    expect(await screen.findByRole('note')).toHaveTextContent('Your pantry staples are left off.');
    await user.click(screen.getByRole('button', { name: 'About the shopping list' }));
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent(/What confirming this draft would add to the shared shopping list/);
    expect(tip).toHaveTextContent(/Fridge food your confirmed plans count on stays theirs/);
    expect(tip).toHaveTextContent(/Nothing can be ticked here, since nothing is bought yet/);
  });

  it('copies the list it shows', async () => {
    draftServer();
    const { user } = show();
    await user.click(await screen.findByRole('button', { name: 'Copy shopping list' }));
    expect(await navigator.clipboard.readText()).toBe('Eggs: 200 g\nMilk: 500 g\nLeeks: 300 g');
  });

  // An app's built-in browser (a tapped ad opens in one) may refuse the
  // Clipboard API. Copy did nothing there, without a word.
  it.each([
    ['the older way works', true, 'Copied ✓'],
    ['the older way fails too', false, 'Could not copy'],
  ])('when the clipboard is refused and %s, the button says how it went', async (_, works, label) => {
    draftServer();
    const { user } = show();
    const button = await screen.findByRole('button', { name: 'Copy shopping list' });
    const refused = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new DOMException('', 'NotAllowedError'));
    let text = '';
    document.execCommand = vi.fn(() => {
      text = document.querySelector('textarea')!.value;
      return works;
    });
    try {
      await user.click(button);
      await waitFor(() => expect(button).toHaveTextContent(label));
      expect(text).toBe('Eggs: 200 g\nMilk: 500 g\nLeeks: 300 g');
      expect(document.querySelector('textarea')).toBeNull();
    } finally {
      refused.mockRestore();
      Reflect.deleteProperty(document, 'execCommand');
    }
  });

  it('counts a piece line in pieces when the user asked for pieces', async () => {
    localStorage.setItem('mealbot_show_pieces', 'true');
    draftServer([{ name: 'eggs', quantity_grams: 450, canonical_name: 'egg' }]);
    const { user } = show();
    expect(await screen.findByText('8 pcs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy shopping list' }));
    expect(await navigator.clipboard.readText()).toBe('eggs: 8 pcs');
  });

  it('ends with Copy, and Share only where the browser can share', async () => {
    draftServer();
    Reflect.deleteProperty(navigator, 'share');
    const { unmount } = show();
    expect(await screen.findByRole('button', { name: 'Copy shopping list' })).toHaveClass(ui.secondary);
    expect(screen.queryByRole('button', { name: 'Share shopping list' })).not.toBeInTheDocument();
    unmount();

    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn().mockResolvedValue(undefined) });
    try {
      show();
      expect(await screen.findByRole('button', { name: 'Share shopping list' })).toHaveClass(ui.primary);
    } finally {
      Reflect.deleteProperty(navigator, 'share');
    }
    // Side by side, each taking half.
    expect(moduleRule('.footer > button')).toMatch(/flex: 1 1 0;/);
  });

  it('says so when the draft needs nothing, with nothing to copy', async () => {
    draftServer([]);
    show();
    expect(await screen.findByText('This draft needs nothing from the shop.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy shopping list' })).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('says when the list fails to load and loads it again on request', async () => {
    const { net } = draftServer();
    net.fail = true;
    const { user } = show();
    expect(screen.getByRole('status')).toHaveTextContent('Loading the shopping list...');
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent("Couldn't load the shopping list.");
    net.fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Leeks')).toBeInTheDocument();
  });

  it('wraps its head on large text and sizes rows up on a phone', async () => {
    draftServer();
    setMobileViewport(true);
    const { container } = show();
    await screen.findByText('Leeks');
    expect(container.querySelector('section')).toHaveClass(styles.phone);
    expect(moduleRule('.phone .row')).toMatch(/min-height: 50px;/);
    expect(moduleRule('.row')).toMatch(/min-height: 44px;/);
    expect(moduleRule('.head')).toMatch(/flex-wrap: wrap;/);
    // It starts its screen now: nothing sits above it to keep clear of.
    expect(sheet).not.toMatch(/\+ \.screen/);
  });

  it('speaks Czech, its hint and its empty line too', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // The rows are the plan's own words, Czech in a Czech plan. Testing
    // Library reads a no-break space as a plain one.
    draftServer([{ name: 'Vejce', quantity_grams: 200 }, { name: 'Pórek', quantity_grams: 300 }]);
    const { container, user } = show();
    expect(screen.getByRole('heading', { name: 'Nákup' })).toBeInTheDocument();
    expect(screen.getByText(/^K návrhu od 3\. ?12\. ?2026$/)).toBeInTheDocument();
    expect(await screen.findByText('Pórek')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'O nákupním seznamu' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/Co by potvrzení tohoto návrhu přidalo/);
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('speaks Czech when the draft needs nothing', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    draftServer([]);
    const { container } = show({ startDate: null });
    expect(screen.getByText('K tomuto návrhu')).toBeInTheDocument();
    expect(await screen.findByText('K tomuto návrhu není potřeba nic nakupovat.')).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

it('strikes a ticked row of the household list through and fills its box in ink', () => {
  expect(moduleRule('.row:has(:checked) .name')).toMatch(/color: var\(--fg-muted\);\s*text-decoration-line: line-through;/);
  expect(moduleRule('.box:checked')).toMatch(/background: var\(--fg\);\s*color: var\(--bg\);/);
  expect(moduleRule('.box:checked::after')).toMatch(/border: solid var\(--bg\);/);
  expect(moduleRule('.box')).toMatch(/appearance: none;/);
  expect(moduleRule('.phone .box')).toMatch(/width: 22px;\s*height: 22px;/);
  expect(moduleRule('.box')).toMatch(/width: 20px;\s*height: 20px;/);
});

type Line = { name: string; quantity_grams: number; ticked: boolean };

/** GET /shopping and PUT /shopping/ticks as the server answers them: a PUT
 *  ticks the lines it names that are on the list, a GET reads it back.
 *  `failPuts` makes the server refuse every save, `noSignal` lets nothing
 *  through; `drop` is a tick the server no longer keeps (a new plan needs more), from the next read on. */
function sharedServer(
  list = [{ name: 'chicken', quantity_grams: 350 }, { name: 'rice', quantity_grams: 100 }, { name: 'leek', quantity_grams: 50 }],
  ticked: string[] = [],
) {
  const saved = { items: list, ticked: [...ticked], traces: [] as string[] };
  const puts: Line[][] = [];
  // `gate`: PUTs answer only once it resolves (the save is "in flight").
  // `getGate`: the same for the list's reads.
  const net = {
    failPuts: false, failGets: false, noSignal: false, drop: null as string | null,
    gate: null as Promise<void> | null, getGate: null as Promise<void> | null,
  };
  const days: (string | null)[] = [];
  vi.mocked(authFetch).mockImplementation(async (full: string, init?: RequestInit) => {
    const [url, query = ''] = full.split('?');
    if (url.startsWith('/shopping')) days.push(new URLSearchParams(query).get('today'));
    if (url === '/staples') return reply(200, staples);
    if (url === '/shopping' && init?.method !== 'PUT') {
      if (net.noSignal) throw new TypeError('Failed to fetch');
      if (net.failGets) return reply(500, { detail: 'down' });
      if (net.getGate) await net.getGate;
      saved.ticked = saved.ticked.filter((n) => n !== net.drop);
      return reply(200, { ...saved, ticked: [...saved.ticked] });
    }
    if (url !== '/shopping/ticks' || init?.method !== 'PUT') return reply(404, null);
    const { lines } = JSON.parse(String(init.body)) as { lines: Line[] };
    puts.push(lines);
    if (net.gate) await net.gate;
    if (net.noSignal) throw new TypeError('Failed to fetch');
    if (net.failPuts) return reply(500, null);
    const before = new Set(saved.ticked);
    for (const l of lines) {
      const rest = saved.ticked.filter((n) => n !== l.name);
      saved.ticked = l.ticked ? [...rest, l.name] : rest;
    }
    // As the server: the lines this save ticked or unticked, in list order.
    const changed = saved.items.map((i) => i.name).filter((n) => before.has(n) !== saved.ticked.includes(n));
    return reply(200, { ...saved, ticked: [...saved.ticked], changed });
  });
  return { saved, puts, net, days };
}

function showShared(advanceTimers?: (ms: number) => void) {
  const user = userEvent.setup(advanceTimers && { advanceTimers });
  return { ...renderWithProviders(<SharedShoppingList />), user };
}

describe('SharedShoppingList', () => {
  it('says nothing of staples to those who have none', async () => {
    window.localStorage.setItem('mealbot_user_id', '1');
    staples = [];
    sharedServer(undefined, ['rice']);
    showShared();
    expect(await screen.findByText('1 of 3 in the basket')).toBeInTheDocument();
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('/staples'));
    expect(screen.queryByText(/pantry staples/)).not.toBeInTheDocument();
  });

  it('heads the list as the one for all planned meals, with what the hint says it holds', async () => {
    window.localStorage.setItem('mealbot_user_id', '1');
    sharedServer(undefined, ['rice']);
    const { user } = showShared();
    expect(screen.getByText('For all planned meals')).toHaveClass(ui.eyebrow);
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeInTheDocument();
    expect(await screen.findByText('1 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'rice 100 g' })).toBeChecked();
    expect(await screen.findByText('Your pantry staples are left off.')).toHaveAttribute('role', 'note');
    await user.click(screen.getByRole('button', { name: 'About the shopping list' }));
    expect(await screen.findByText(/uncooked meals of all your confirmed plans/)).toBeInTheDocument();
  });

  it("asks for the list, and saves ticks, on the user's own day", async () => {
    // The server's clock is UTC: just after midnight in Prague it still says
    // yesterday, so the day comes from the browser.
    const { days } = sharedServer();
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350 g' }));
    await waitFor(() => expect(days.length).toBeGreaterThanOrEqual(3));
    expect(new Set(days)).toEqual(new Set([todayISO()]));
  });

  it('saves a tick with the amount it was shown for', async () => {
    const { puts } = sharedServer();
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350 g' }));
    expect(screen.getByRole('checkbox', { name: 'chicken 350 g' })).toBeChecked();
    await waitFor(() => expect(puts).toEqual([[{ name: 'chicken', quantity_grams: 350, ticked: true }]]));
  });

  it('shows the tick the server kept, not the one it was sent', async () => {
    // Between the tick and the read-back a partner's new plan raised the line.
    const { net } = sharedServer();
    const { user } = showShared();
    const chicken = await screen.findByRole('checkbox', { name: 'chicken 350 g' });
    net.drop = 'chicken';
    await user.click(chicken);
    await waitFor(() => expect(chicken).not.toBeChecked());
    expect(screen.getByText('0 of 3 in the basket')).toBeInTheDocument();
  });

  it('ticks every line still open in one save, and Undo unticks just those', async () => {
    const { puts, saved } = sharedServer(undefined, ['leek']);
    const { user } = showShared();
    await screen.findByText('1 of 3 in the basket');
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    expect(screen.getByText('3 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Everything is ticked off.');
    await waitFor(() => expect(saved.ticked.sort()).toEqual(['chicken', 'leek', 'rice']));
    expect(puts).toEqual([[
      { name: 'chicken', quantity_grams: 350, ticked: true },
      { name: 'rice', quantity_grams: 100, ticked: true },
    ]]);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(saved.ticked).toEqual(['leek']));
    expect(puts[1]).toEqual([
      { name: 'chicken', quantity_grams: 350, ticked: false },
      { name: 'rice', quantity_grams: 100, ticked: false },
    ]);
    expect(screen.getByText('1 of 3 in the basket')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bought everything' })).toBeInTheDocument();
  });

  it("undoes only the lines its own save ticked, never a partner's from meanwhile", async () => {
    const { puts, saved } = sharedServer();
    const { user } = showShared();
    await screen.findByText('0 of 3 in the basket');
    // The partner ticks leek after this phone read the list.
    saved.ticked = ['leek'];
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual([
      { name: 'chicken', quantity_grams: 350, ticked: false },
      { name: 'rice', quantity_grams: 100, ticked: false },
    ]);
    await waitFor(() => expect(saved.ticked).toEqual(['leek']));
  });

  it('saves one tick at a time, so two quick ones reach the server in order', async () => {
    const { puts, net } = sharedServer();
    const { user } = showShared();
    let open = () => {};
    net.gate = new Promise((resolve) => { open = resolve; });
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350 g' }));
    await user.click(screen.getByRole('checkbox', { name: 'rice 100 g' }));
    expect(screen.getByText('2 of 3 in the basket')).toBeInTheDocument();
    // The second waits for the first to return.
    await waitFor(() => expect(puts).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(puts).toHaveLength(1);
    net.gate = null;
    open();
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts.map((p) => p[0].name)).toEqual(['chicken', 'rice']);
  });

  describe('without a signal', () => {
    beforeEach(() => {
      window.localStorage.setItem('mealbot_user_id', '1');
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
      onlineManager.setOnline(true);
    });
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    // Weak: the phone thinks it is online and requests fail. None: it knows.
    it.each(['weak', 'none'])('keeps the ticks (%s), says they wait, and saves them in order once it is back', async (signal) => {
      const { puts, net, saved } = sharedServer();
      const { user } = showShared((ms) => vi.advanceTimersByTime(ms));
      const chicken = await screen.findByRole('checkbox', { name: 'chicken 350 g' });
      const rice = screen.getByRole('checkbox', { name: 'rice 100 g' });
      net.noSignal = true;
      if (signal === 'none') act(() => onlineManager.setOnline(false));
      await user.click(chicken);
      await user.click(rice);
      await user.click(chicken); // put back on the shelf
      await wait(120_000);
      expect(chicken).not.toBeChecked();
      expect(rice).toBeChecked();
      expect(screen.getByText(/You're without a signal/)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(saved.ticked).toEqual([]);

      const tried = puts.length;
      net.noSignal = false;
      act(() => onlineManager.setOnline(true));
      await wait(20_000);
      expect(puts.slice(tried).map((p) => [p[0].name, p[0].ticked])).toEqual([['chicken', true], ['rice', true], ['chicken', false]]);
      expect(saved.ticked).toEqual(['rice']);
      expect(screen.queryByText(/without a signal/)).not.toBeInTheDocument();
      expect(rice).toBeChecked();
    });

    it('keeps a waiting tick when coming back to the page reads the list', async () => {
      const { net, days } = sharedServer();
      const { user } = showShared((ms) => vi.advanceTimersByTime(ms));
      const rice = await screen.findByRole('checkbox', { name: 'rice 100 g' });
      net.noSignal = true;
      await user.click(rice);
      await wait(40_000); // past the list's fresh time
      const asked = days.length;
      act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
      await wait(100);
      expect(days.length).toBeGreaterThan(asked);
      expect(rice).toBeChecked();
      focusManager.setFocused(undefined);
    });

    /** Ticks rice, then chicken twice, without a signal, and closes the page. */
    async function closedInTheShop() {
      const server = sharedServer();
      const { user, unmount } = showShared((ms) => vi.advanceTimersByTime(ms));
      const chicken = await screen.findByRole('checkbox', { name: 'chicken 350 g' });
      act(() => onlineManager.setOnline(false));
      await user.click(screen.getByRole('checkbox', { name: 'rice 100 g' }));
      await user.click(chicken);
      await user.click(chicken);
      unmount();
      onlineManager.setOnline(true);
      expect(server.puts).toEqual([]);
      return server;
    }

    it('sends what a closed page had waiting, from the next one', async () => {
      const { puts, saved } = await closedInTheShop();
      showShared((ms) => vi.advanceTimersByTime(ms));
      await waitFor(() => expect(screen.getByRole('checkbox', { name: 'rice 100 g' })).toBeChecked());
      await wait(1000);
      expect(puts).toEqual([[
        { name: 'rice', quantity_grams: 100, ticked: true },
        { name: 'chicken', quantity_grams: 350, ticked: false },
      ]]);
      expect(saved.ticked).toEqual(['rice']);
      expect(window.localStorage.getItem(KEPT_TICKS_KEY)).toBeNull();
    });

    it('says so when the server refuses what a closed page had waiting', async () => {
      const { net } = await closedInTheShop();
      net.failPuts = true;
      showShared((ms) => vi.advanceTimersByTime(ms));
      await wait(1000);
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save those ticks. Please try again.");
      expect(screen.getByRole('checkbox', { name: 'rice 100 g' })).not.toBeChecked();
    });

    it('opens with the list as last read, ticks it, and says why nothing is saved yet', async () => {
      const { net, saved } = await closedInTheShop();
      net.noSignal = true;
      const { user, unmount } = showShared((ms) => vi.advanceTimersByTime(ms));
      // At once, with the ticks the last page made on it.
      expect(await screen.findByRole('checkbox', { name: 'rice 100 g' })).toBeChecked();
      await user.click(screen.getByRole('checkbox', { name: 'leek 50 g' }));
      await wait(5000);
      expect(screen.getByText(/You're without a signal/)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      unmount();
      net.noSignal = false;
      showShared((ms) => vi.advanceTimersByTime(ms));
      await wait(20_000);
      expect([...saved.ticked].sort()).toEqual(['leek', 'rice']);
      expect(screen.queryByText(/without a signal/)).not.toBeInTheDocument();
    });

    it('keeps a saved tick on the list it keeps, though no read came after it', async () => {
      const { net, saved } = sharedServer();
      saved.traces = ['peanuts'];
      const { user, unmount } = showShared((ms) => vi.advanceTimersByTime(ms));
      const chicken = await screen.findByRole('checkbox', { name: 'chicken 350 g' });
      net.failGets = true;
      await user.click(chicken);
      await wait(100);
      unmount();
      net.noSignal = true;
      showShared((ms) => vi.advanceTimersByTime(ms));
      expect(await screen.findByRole('checkbox', { name: 'chicken 350 g' })).toBeChecked();
      expect(screen.getByText(/^Even traces must be avoided: Peanuts\./)).toBeInTheDocument();
    });

    it('shows a waiting tick when the list comes back after its copy in memory is gone', async () => {
      const { net } = sharedServer();
      const { user, rerender, queryClient } = showShared((ms) => vi.advanceTimersByTime(ms));
      const rice = await screen.findByRole('checkbox', { name: 'rice 100 g' });
      net.noSignal = true;
      await user.click(rice);
      rerender(<p>another tab</p>);
      queryClient.removeQueries({ queryKey: ['sharedShopping'] });
      rerender(<SharedShoppingList />);
      expect(await screen.findByRole('checkbox', { name: 'rice 100 g' })).toBeChecked();
    });

    it('does not pass the kept list off as today\'s: an error says so, a slow answer too', async () => {
      const { net } = await closedInTheShop();
      net.failGets = true;
      const first = showShared((ms) => vi.advanceTimersByTime(ms));
      await wait(5000);
      expect(screen.getByRole('alert')).toHaveTextContent(/Couldn't load the shopping list/);
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      first.unmount();

      net.failGets = false;
      let open = () => {};
      net.getGate = new Promise((resolve) => { open = resolve; });
      showShared((ms) => vi.advanceTimersByTime(ms));
      expect(await screen.findByRole('checkbox', { name: 'leek 50 g' })).toBeInTheDocument();
      expect(screen.getByText('Loading the shopping list...')).toBeInTheDocument();
      net.getGate = null;
      open();
      await wait(1000);
      expect(screen.queryByText('Loading the shopping list...')).not.toBeInTheDocument();
    });

    // The label is read in the shop, so the line has to survive there as the list does.
    it.each(['read', 'ticked'])('still says which traces to avoid on a list last %s before', async (how) => {
      const { net, saved } = sharedServer();
      saved.traces = ['peanuts'];
      const { user, unmount } = showShared((ms) => vi.advanceTimersByTime(ms));
      const rice = await screen.findByRole('checkbox', { name: 'rice 100 g' });
      if (how === 'ticked') await user.click(rice);
      await wait(1000);
      unmount();
      net.noSignal = true;
      showShared((ms) => vi.advanceTimersByTime(ms));
      await wait(5000);
      expect(screen.getByRole('checkbox', { name: 'rice 100 g' })).toBeInTheDocument();
      expect(screen.getByText(/Even traces must be avoided: Peanuts/)).toBeInTheDocument();
    });

    it('writes nothing back when the answer comes after the sign-out', async () => {
      const { net } = sharedServer();
      let open = () => {};
      net.getGate = new Promise((resolve) => { open = resolve; });
      showShared((ms) => vi.advanceTimersByTime(ms));
      await wait(100);
      window.localStorage.clear();
      open();
      await wait(100);
      expect(window.localStorage.getItem(KEPT_LIST_KEY)).toBeNull();
    });

    it('says there is no signal before anything is ticked', async () => {
      const { net } = sharedServer();
      showShared((ms) => vi.advanceTimersByTime(ms));
      await screen.findByRole('checkbox', { name: 'rice 100 g' });
      net.noSignal = true;
      await wait(20_000);
      expect(screen.getByText(/You're without a signal/)).toBeInTheDocument();
    });

    it.each([
      ['a day later', () => vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000)],
      ['to another account', () => window.localStorage.setItem('mealbot_user_id', '99')],
      ['when it is damaged', () => window.localStorage.setItem(KEPT_LIST_KEY, '{"user":"1","at":1e15,"value":{"items":7}}')],
    ])('does not show the kept list %s', async (_when, change) => {
      const { net } = await closedInTheShop();
      net.noSignal = true;
      change();
      showShared((ms) => vi.advanceTimersByTime(ms));
      await wait(5000);
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(/Couldn't load the shopping list/);
    });

    it('does not send them again when the list comes back on the same page', async () => {
      const { puts, net } = sharedServer();
      const { user, rerender } = showShared((ms) => vi.advanceTimersByTime(ms));
      const rice = await screen.findByRole('checkbox', { name: 'rice 100 g' });
      net.noSignal = true;
      await user.click(rice);
      rerender(<p>a draft's own list</p>);
      rerender(<SharedShoppingList />);
      expect(await screen.findByRole('checkbox', { name: 'rice 100 g' })).toBeChecked();
      net.noSignal = false;
      puts.length = 0;
      await wait(20_000);
      expect(puts).toHaveLength(1);
    });

    it.each([
      ['a day later', () => vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000)],
      ['for another account', () => window.localStorage.setItem('mealbot_user_id', '99')],
      ['when what is kept is damaged', () => window.localStorage.setItem(KEPT_TICKS_KEY, '{"user":')],
    ])('does not send it %s', async (_when, change) => {
      const { puts } = await closedInTheShop();
      expect(window.localStorage.getItem(KEPT_TICKS_KEY)).not.toBeNull();
      change();
      showShared((ms) => vi.advanceTimersByTime(ms));
      await screen.findByRole('checkbox', { name: 'rice 100 g' });
      await wait(1000);
      expect(puts).toEqual([]);
    });
  });

  describe('in a partner\'s hand too, with this one left open', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    it("shows the partner's tick and a new line by itself", async () => {
      const { saved } = sharedServer();
      showShared();
      const rice = await screen.findByRole('checkbox', { name: 'rice 100 g' });
      saved.ticked = ['rice'];
      saved.items = [...saved.items, { name: 'oats', quantity_grams: 80 }];
      await wait(20_000);
      expect(rice).toBeChecked();
      expect(screen.getByText('1 of 4 in the basket')).toBeInTheDocument();
    });

    it('never reads the list between a tick and its save, which would clear the box', async () => {
      const { net, days } = sharedServer();
      const { user } = showShared((ms) => vi.advanceTimersByTime(ms));
      const rice = await screen.findByRole('checkbox', { name: 'rice 100 g' });
      let land = () => {};
      net.gate = new Promise((resolve) => { land = resolve; });
      await user.click(rice);
      const asked = days.length;
      await wait(40_000);
      expect(days).toHaveLength(asked);
      expect(rice).toBeChecked();
      land();
      await wait(40_000);
      expect(days.length).toBeGreaterThan(asked + 1);
      expect(rice).toBeChecked();
    });
  });

  it('offers Bought everything only while a line is open', async () => {
    sharedServer(undefined, ['chicken', 'rice', 'leek']);
    showShared();
    await screen.findByText('3 of 3 in the basket');
    expect(screen.queryByRole('button', { name: 'Bought everything' })).not.toBeInTheDocument();
  });

  it('puts every box back and says so when Bought everything fails to save', async () => {
    const { net } = sharedServer(undefined, ['leek']);
    const { user } = showShared();
    await screen.findByText('1 of 3 in the basket');
    net.failPuts = true;
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save those ticks. Please try again.");
    expect(screen.getByText('1 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'leek 50 g' })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bought everything' })).toBeInTheDocument();
  });

  it('copies the list it shows', async () => {
    sharedServer();
    const { user } = showShared();
    await user.click(await screen.findByRole('button', { name: 'Copy shopping list' }));
    expect(await navigator.clipboard.readText()).toBe('chicken: 350 g\nrice: 100 g\nleek: 50 g');
  });

  it('says so when the planned meals need nothing, with nothing to tick or copy', async () => {
    sharedServer([]);
    showShared();
    expect(await screen.findByText('Nothing to buy for your planned meals.')).toBeInTheDocument();
    expect(screen.queryByText(/in the basket/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy shopping list' })).not.toBeInTheDocument();
  });

  it.each([
    ['no plan at all', []],
    ['only a draft and a finished plan', [{ status: 'draft' }, { status: 'finished' }]],
  ])('says what the list waits for with %s', async (_name, plans) => {
    localStorage.setItem('mealbot_user_id', '1');
    sharedServer([]);
    const server = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) =>
      url.startsWith('/plan') ? reply(200, plans) : server(url, init));
    showShared();
    expect(await screen.findByText('Your shopping list will show here once you confirm a meal plan.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing to buy for your planned meals.')).not.toBeInTheDocument();
  });

  it('says when the list fails to load and loads it again on request', async () => {
    const { net } = sharedServer();
    net.failGets = true;
    const { user } = showShared();
    expect(screen.getByRole('status')).toHaveTextContent('Loading the shopping list...');
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent("Couldn't load the shopping list.");
    net.failGets = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('0 of 3 in the basket')).toBeInTheDocument();
  });

  it('speaks Czech, its undo too', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    sharedServer([{ name: 'cizrna', quantity_grams: 100 }]);
    const { container, user } = showShared();
    expect(screen.getByText('Ke všem naplánovaným jídlům')).toBeInTheDocument();
    expect(await screen.findByText('V košíku 0 z 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nakoupeno vše' }));
    expect(screen.getByRole('status')).toHaveTextContent('Vše je odškrtnuté.');
    expect(screen.getByRole('button', { name: 'Vrátit zpět' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

/** The scan merge as the server does it, for the list: food that reaches the
 *  fridge takes its line off the next read, and its tick with it. */
function fridgeMerge(saved: ReturnType<typeof sharedServer>['saved']) {
  vi.mocked(mergeFridgeItems).mockImplementation(async (rows) => {
    const stocked = new Set(rows.map((r) => r.name));
    saved.items = saved.items.filter((i) => !stocked.has(i.name));
    saved.ticked = saved.ticked.filter((n) => !stocked.has(n));
    return [];
  });
}

const reviewNames = () =>
  screen.getAllByRole('textbox', { name: /^Item \d+ name$/ }).map((el) => (el as HTMLInputElement).value);

describe('SharedShoppingList, bought food to the fridge', () => {
  it('asks after Bought everything whether to add it to the fridge too, and No only closes the question', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn() });
    onTestFinished(() => void Reflect.deleteProperty(navigator, 'share'));
    sharedServer();
    const { user } = showShared();
    await screen.findByText('0 of 3 in the basket');
    expect(screen.queryByRole('group', { name: 'Add them to the fridge too?' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    const ask = await screen.findByRole('group', { name: 'Add them to the fridge too?' });
    // One green button at a time: Share steps back while the fridge is the next step.
    expect(screen.getByRole('button', { name: 'Share shopping list' })).toHaveClass(ui.secondary);
    await user.click(within(ask).getByRole('button', { name: 'No' }));
    expect(screen.queryByRole('group', { name: 'Add them to the fridge too?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share shopping list' })).toHaveClass(ui.primary);
    expect(mergeFridgeItems).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    // The ticked lines can still go in later.
    expect(screen.getByRole('button', { name: 'Add ticked to the fridge' })).toBeInTheDocument();
  });

  it('opens the scan review on Yes, every ticked line in it at the amount the list asked for', async () => {
    // leek was ticked by hand before; it was bought too.
    sharedServer(undefined, ['leek']);
    const { user } = showShared();
    await screen.findByText('1 of 3 in the basket');
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    await user.click(within(await screen.findByRole('group', { name: 'Add them to the fridge too?' })).getByRole('button', { name: 'Yes' }));

    expect(reviewNames()).toEqual(['chicken', 'rice', 'leek']);
    expect(screen.getByRole('textbox', { name: 'Item 1 quantity' })).toHaveValue('350');
    expect(screen.getByRole('textbox', { name: 'Item 2 quantity' })).toHaveValue('100');
    expect(screen.getByRole('textbox', { name: 'Item 3 quantity' })).toHaveValue('50');
    // The list makes way for the review: no boxes, no Undo behind it.
    expect(screen.queryByRole('checkbox', { name: 'chicken 350 g' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    // No scan here: no pickers, and the intro speaks of the list, not a receipt.
    expect(screen.queryByText('What are you scanning?')).not.toBeInTheDocument();
    expect(screen.queryByText('Select receipt image or PDF')).not.toBeInTheDocument();
    expect(screen.queryByText('Review the extracted items before adding to your fridge.')).not.toBeInTheDocument();
    expect(screen.getByText('The dates are our estimate of how long things keep. Correct what the pack says otherwise, then add it all to the fridge.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'About these amounts' }));
    expect(await screen.findByText(/start as the shopping list has them/)).toBeInTheDocument();
  });

  it.each([[true, TAB_BAR_TOP_EDGE], [false, '']])(
    'phone %s: the review opens at its first line, its buttons over the tab bar',
    async (phone, below) => {
      setMobileViewport(phone);
      sharedServer(undefined, ['leek']);
      const { user } = showShared();
      await screen.findByText('1 of 3 in the basket');
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
      await user.click(screen.getByRole('button', { name: 'Add ticked to the fridge' }));
      const intro = await screen.findByText('The dates are our estimate of how long things keep. Correct what the pack says otherwise, then add it all to the fridge.');
      expect(intro).toHaveFocus();
      expect(scrollTo.mock.calls).toEqual(phone ? [[0, 0]] : []);
      expect(screen.getByRole('button', { name: 'Add to Fridge' }).parentElement?.style.bottom).toBe(below);
    },
  );

  it('saves the edited amounts through the scan merge, then reloads the list, with no Undo left', async () => {
    const { saved } = sharedServer([
      { name: 'chicken', quantity_grams: 350 },
      { name: 'rice', quantity_grams: 100 },
      { name: 'leek', quantity_grams: 50 },
      { name: 'oats', quantity_grams: 80 },
    ]);
    fridgeMerge(saved);
    const { user } = showShared();
    await screen.findByText('0 of 4 in the basket');
    // oats is not bought: the review must leave it out.
    await user.click(screen.getByRole('checkbox', { name: 'chicken 350 g' }));
    await user.click(screen.getByRole('checkbox', { name: 'rice 100 g' }));
    await user.click(screen.getByRole('checkbox', { name: 'leek 50 g' }));
    await waitFor(() => expect(saved.ticked).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Add ticked to the fridge' }));
    expect(reviewNames()).toEqual(['chicken', 'rice', 'leek']);

    // The list said 100 g of rice; the pack was 500 g. Leek went back to the shelf.
    const rice = screen.getByRole('textbox', { name: 'Item 2 quantity' });
    await user.clear(rice);
    await user.type(rice, '500');
    await user.click(screen.getByRole('button', { name: 'Remove item 3' }));
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));

    await waitFor(() => expect(mergeFridgeItems).toHaveBeenCalledTimes(1));
    const [rows, ids] = vi.mocked(mergeFridgeItems).mock.calls[0];
    expect(rows).toEqual([
      { name: 'chicken', quantity_grams: 350, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      { name: 'rice', quantity_grams: 500, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
    ]);
    expect(ids).toEqual([]);
    // The list reads again: what reached the fridge is off it.
    expect(await screen.findByText('1 of 2 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'leek 50 g' })).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('Added to the fridge.');
  });

  it('unticks a line bought short, whose rest is still to buy, and no other', async () => {
    const { saved, puts, net } = sharedServer([
      { name: 'chicken', quantity_grams: 350 },
      { name: 'rice', quantity_grams: 100 },
      { name: 'leek', quantity_grams: 50 },
    ]);
    // As the server: 200 g of the 350 g came, so 150 g stay, under the tick;
    // the rice is off the list; the leek was never added.
    vi.mocked(mergeFridgeItems).mockImplementation(async () => {
      saved.items = [{ name: 'chicken', quantity_grams: 150 }, { name: 'leek', quantity_grams: 50 }];
      net.getGate = new Promise((resolve) => { land = resolve; });
      return [];
    });
    let land: () => void = () => {};
    const { user } = showShared();
    await screen.findByText('0 of 3 in the basket');
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    await user.click(within(await screen.findByRole('group', { name: 'Add them to the fridge too?' })).getByRole('button', { name: 'Yes' }));
    const chicken = screen.getByRole('textbox', { name: 'Item 1 quantity' });
    await user.clear(chicken);
    await user.type(chicken, '200');
    await user.click(screen.getByRole('button', { name: 'Remove item 3' }));
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));

    // Nothing of the old list comes back while the new one is on its way: its
    // amounts are the ones just put in the fridge.
    await waitFor(() => expect(net.getGate).not.toBeNull());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('checkbox', { name: 'chicken 350g' })).not.toBeInTheDocument();
    expect(puts).toHaveLength(1);
    land();
    expect(await screen.findByRole('checkbox', { name: 'chicken 150 g' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'leek 50 g' })).toBeChecked();
    expect(puts).toHaveLength(2);
    expect(puts[1].map((l) => [l.name, l.ticked])).toEqual([['chicken', false]]);
  });

  it('drops the Undo of Bought everything once the food is in the fridge, so it cannot untick it later', async () => {
    const { saved, puts } = sharedServer([
      { name: 'chicken', quantity_grams: 350 },
      { name: 'rice', quantity_grams: 100 },
    ]);
    // Only chicken comes off the list: the rice stays, ticked.
    vi.mocked(mergeFridgeItems).mockImplementation(async () => {
      saved.items = saved.items.filter((i) => i.name !== 'chicken');
      saved.ticked = saved.ticked.filter((n) => n !== 'chicken');
      return [];
    });
    const { user } = showShared();
    await screen.findByText('0 of 2 in the basket');
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    await user.click(within(await screen.findByRole('group', { name: 'Add them to the fridge too?' })).getByRole('button', { name: 'Yes' }));
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));

    expect(await screen.findByText('1 of 1 in the basket')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Add them to the fridge too?' })).not.toBeInTheDocument();
    expect(puts).toHaveLength(1);
  });

  it('adds nothing on Cancel and puts the list back as it was, Undo included', async () => {
    const { saved } = sharedServer();
    fridgeMerge(saved);
    const { user } = showShared();
    await screen.findByText('0 of 3 in the basket');
    await user.click(screen.getByRole('button', { name: 'Bought everything' }));
    await user.click(within(await screen.findByRole('group', { name: 'Add them to the fridge too?' })).getByRole('button', { name: 'Yes' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mergeFridgeItems).not.toHaveBeenCalled();
    expect(screen.getByText('3 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'chicken 350 g' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    // Answered: the question does not come back, the quiet action stays.
    expect(screen.queryByRole('group', { name: 'Add them to the fridge too?' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add ticked to the fridge' })).toBeInTheDocument();
  });

  it('keeps the review and its edits when the list reloads empty underneath', async () => {
    const { saved } = sharedServer();
    const { user, queryClient } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'rice 100 g' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    const rice = screen.getByRole('textbox', { name: 'Item 1 quantity' });
    await user.clear(rice);
    await user.type(rice, '500');
    // A partner stocked the fridge: the planned meals need nothing now.
    saved.items = [];
    saved.ticked = [];
    await act(() => queryClient.invalidateQueries());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('textbox', { name: 'Item 1 quantity' })).toHaveValue('500');
    expect(screen.queryByText('Nothing to buy for your planned meals.')).not.toBeInTheDocument();
  });

  // Two people unpack one shopping and both tap "Add ticked to the fridge".
  describe('when a partner put the same food in the fridge while the review was open', () => {
    async function bothUnpack() {
      const { saved } = sharedServer(undefined, ['chicken', 'rice', 'leek']);
      fridgeMerge(saved);
      const { user } = showShared();
      await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
      expect(reviewNames()).toEqual(['chicken', 'rice', 'leek']);
      // The partner's merge takes these two off the list, and their ticks.
      saved.items = saved.items.filter((i) => i.name === 'leek');
      saved.ticked = ['leek'];
      await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('no longer ticked on the list: chicken, rice.');
      expect(mergeFridgeItems).not.toHaveBeenCalled();
      expect(reviewNames()).toEqual(['chicken', 'rice', 'leek']);
      return user;
    }
    const merged = () => vi.mocked(mergeFridgeItems).mock.calls.map(([rows]) => rows.map((r) => r.name));

    it('says so instead of adding it twice, and adds the rest once those are removed', async () => {
      const user = await bothUnpack();
      await user.click(screen.getByRole('button', { name: 'Remove item 1' }));
      await user.click(screen.getByRole('button', { name: 'Remove item 1' }));
      await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
      await waitFor(() => expect(merged()).toEqual([['leek']]));
    });

    it('asks nothing about a row removed before Add', async () => {
      const { saved } = sharedServer(undefined, ['chicken', 'leek']);
      fridgeMerge(saved);
      const { user } = showShared();
      await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
      await user.click(screen.getByRole('button', { name: 'Remove item 1' }));
      saved.ticked = ['leek'];
      await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
      await waitFor(() => expect(merged()).toEqual([['leek']]));
    });

    it('adds nothing while the list cannot be read: the partner may have been here', async () => {
      const { saved, net } = sharedServer(undefined, ['chicken', 'leek']);
      fridgeMerge(saved);
      const { user } = showShared();
      await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
      net.failGets = true;
      await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
      expect(await screen.findByText(/^Couldn't load the shopping list/)).toBeInTheDocument();
      expect(mergeFridgeItems).not.toHaveBeenCalled();
      expect(reviewNames()).toEqual(['chicken', 'leek']);
    });

    it('adds it all the same on a second tap: both may have bought some', async () => {
      const user = await bothUnpack();
      await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
      await waitFor(() => expect(merged()).toEqual([['chicken', 'rice', 'leek']]));
    });
  });

  it('holds Cancel while the save is on its way, since closing could not stop it', async () => {
    sharedServer();
    vi.mocked(mergeFridgeItems).mockImplementation(() => new Promise(() => {}));
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'rice 100 g' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
    expect(await screen.findByRole('button', { name: 'Adding...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('offers the ticked lines to the fridge only while one is ticked', async () => {
    sharedServer();
    const { user } = showShared();
    await screen.findByText('0 of 3 in the basket');
    expect(screen.queryByRole('button', { name: 'Add ticked to the fridge' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'rice 100 g' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    expect(reviewNames()).toEqual(['rice']);
  });

  it('starts a line in pieces when the list counts it in pieces', async () => {
    // Eggs are counted without the setting.
    const { saved } = sharedServer([{ name: 'eggs', quantity_grams: 450, canonical_name: 'egg' } as { name: string; quantity_grams: number }]);
    fridgeMerge(saved);
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'eggs 8 pcs' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    expect(screen.getByRole('textbox', { name: 'Item 1 quantity' })).toHaveValue('8');
    expect(screen.getByText('pcs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
    await waitFor(() => expect(mergeFridgeItems).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mergeFridgeItems).mock.calls[0][0]).toEqual([
      // All 450 g: with 440 g, eight of the table's size, 10 g would stay to buy.
      { name: 'eggs', quantity_grams: 450, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'ks', piece_grams: 56.25 },
    ]);
  });

  it('dates each row as a manual add does: today plus the short end of its fridge time, marked an estimate', async () => {
    const { saved } = sharedServer();
    fridgeMerge(saved);
    vi.mocked(lookupKeepTime).mockImplementation(async (name) =>
      ({ keeps: name === 'chicken' ? { low: 1, high: 2, unit: 'Days', low_days: 1 } : null }),
    );
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350 g' }));
    await user.click(screen.getByRole('checkbox', { name: 'rice 100 g' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));

    const dated = addDaysISO(todayISO(), 1);
    expect(await screen.findByLabelText('Item 1 date')).toHaveValue(dated);
    expect(screen.getByLabelText('Item 2 date')).toHaveValue('');
    expect(vi.mocked(lookupKeepTime).mock.calls.map(([name]) => name)).toEqual(['chicken', 'rice']);
    // The scan's estimate tag and its words, on the dated row only.
    expect(screen.getAllByText('Estimate')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'About this date' }));
    expect(await screen.findByText(/The date on the pack always wins/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
    await waitFor(() => expect(mergeFridgeItems).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mergeFridgeItems).mock.calls[0][0]).toEqual([
      { name: 'chicken', quantity_grams: 350, need_to_use: false, expiration_date: dated, date_kind: 'estimated_table', opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      { name: 'rice', quantity_grams: 100, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
    ]);
  });

  it('lists tinned food in tins and puts it in the fridge as tins', async () => {
    const { saved } = sharedServer([
      { name: 'canned beans', quantity_grams: 480, tin: { grams: 240, total_grams: 400 } } as (typeof saved.items)[number],
    ]);
    fridgeMerge(saved);
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'canned beans 2 cans (480 g drained)' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    expect(await screen.findByLabelText('Item 1 quantity')).toHaveValue('2');
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
    await waitFor(() => expect(mergeFridgeItems).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mergeFridgeItems).mock.calls[0][0]).toEqual([
      { name: 'canned beans', quantity_grams: 480, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'ks', piece_grams: 240 },
    ]);
  });

  it('puts no less in the fridge than the line asked for', async () => {
    // 240 g of the 265 g would leave a line of 25 g for a tin already bought.
    const { saved } = sharedServer([
      { name: 'canned beans', quantity_grams: 265, tin: { grams: 240, total_grams: 400 } } as (typeof saved.items)[number],
    ]);
    fridgeMerge(saved);
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'canned beans 1 can (265 g drained)' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    await user.click(await screen.findByRole('button', { name: 'Add to Fridge' }));
    await waitFor(() => expect(mergeFridgeItems).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mergeFridgeItems).mock.calls[0][0]).toMatchObject([
      { name: 'canned beans', quantity_grams: 265, unit: 'ks', piece_grams: 265 },
    ]);
  });

  it('opens with no date when the fridge-time lookup fails, and still saves', async () => {
    const { saved } = sharedServer();
    fridgeMerge(saved);
    vi.mocked(lookupKeepTime).mockRejectedValue(new Error('Failed to look up the fridge time: 429'));
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'rice 100 g' }));
    await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
    expect(await screen.findByLabelText('Item 1 date')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Add to Fridge' }));
    await waitFor(() => expect(mergeFridgeItems).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mergeFridgeItems).mock.calls[0][0]).toEqual([
      { name: 'rice', quantity_grams: 100, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
    ]);
  });

  it('waits a few seconds at most for the fridge times, then opens without them', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      sharedServer();
      // A lookup that never answers, as a dead connection: only the abort ends it.
      vi.mocked(lookupKeepTime).mockImplementation(
        (_name, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      );
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderWithProviders(<SharedShoppingList />);
      await user.click(await screen.findByRole('checkbox', { name: 'rice 100 g' }));
      await user.click(await screen.findByRole('button', { name: 'Add ticked to the fridge' }));
      expect(screen.getByRole('button', { name: 'Looking up dates...' })).toBeDisabled();
      expect(screen.queryByLabelText('Item 1 date')).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(await screen.findByLabelText('Item 1 date')).toHaveValue('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('speaks Czech, the question, the action and the review', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    sharedServer([{ name: 'cizrna', quantity_grams: 100 }, { name: 'pórek', quantity_grams: 50 }]);
    const { container, user } = showShared();
    await screen.findByText('V košíku 0 z 2');
    await user.click(screen.getByRole('checkbox', { name: 'cizrna 100 g' }));
    expect(await screen.findByRole('button', { name: 'Přidat odškrtnuté do lednice' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nakoupeno vše' }));
    const ask = await screen.findByRole('group', { name: 'Přidat je i do lednice?' });
    expect(within(ask).getByRole('button', { name: 'Ne' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
    await user.click(within(ask).getByRole('button', { name: 'Ano' }));
    expect(screen.getByText('Data jsou náš odhad, do kdy co vydrží. Co nesedí s obalem, opravte, a nákup přidejte do lednice.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Přidat do lednice' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});
