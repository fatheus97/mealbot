import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SharedShoppingList, ShoppingList } from './ShoppingList';
import { authFetch } from '../api';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { renderWithProviders, setMobileViewport } from '../test/test-utils';
import { todayISO } from '../utils/planDates';
import styles from './ShoppingList.module.css';
import ui from '../theme/ui.module.css';

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
}));

const sheet = readFileSync(resolve(process.cwd(), 'src/components/ShoppingList.module.css'), 'utf8');
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
};

const items = [
  { name: 'Eggs', quantity_grams: 200 },
  { name: 'Milk', quantity_grams: 500 },
  { name: 'Leeks', quantity_grams: 300 },
];

const PLAN = 7;
const TICKS = `/plan/${PLAN}/shopping-ticks`;
const reply = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response;

/** The ticks endpoint as the server keeps them: a PUT sets one line, a GET
 *  reads them all. Once `offline` is set every call fails as a dead network
 *  does, reads too, so nothing but the rollback can untick a box; `hold`
 *  keeps each PUT open until its release is called. */
function server(ticked: string[] = [], opts: { hold?: boolean } = {}) {
  const saved = { ticked: [...ticked] };
  const puts: { name: string; ticked: boolean }[] = [];
  const releases: (() => void)[] = [];
  const net = { offline: false };
  vi.mocked(authFetch).mockImplementation(async (url: string, init?: RequestInit) => {
    if (url !== TICKS) return reply(404, null);
    if (init?.method !== 'PUT') {
      if (net.offline) throw new TypeError('Failed to fetch');
      return reply(200, { ticked: [...saved.ticked] });
    }
    const body = JSON.parse(String(init.body)) as { name: string; ticked: boolean };
    puts.push(body);
    if (opts.hold) await new Promise<void>((r) => releases.push(r));
    if (net.offline) throw new TypeError('Failed to fetch');
    const rest = saved.ticked.filter((n) => n !== body.name);
    saved.ticked = body.ticked ? [...rest, body.name] : rest;
    return reply(200, { ticked: saved.ticked });
  });
  return { saved, puts, releases, net };
}

function show(props: Partial<Parameters<typeof ShoppingList>[0]> = {}) {
  const user = userEvent.setup();
  const view = renderWithProviders(<ShoppingList planId={PLAN} items={items} startDate="2026-12-03" {...props} />);
  return { ...view, user };
}

afterEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  setMobileViewport(false);
});

describe('ShoppingList', () => {
  it('heads the list with its plan, its title and how much is in the basket', async () => {
    server(['Eggs', 'Leeks']);
    show();
    expect(screen.getByText('Plan from Dec 3, 2026')).toHaveClass(ui.eyebrow);
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeInTheDocument();
    expect(await screen.findByText('2 of 3 in the basket')).toBeInTheDocument();
  });

  it('leaves the plan line out for a plan with no date yet', async () => {
    server();
    show({ startDate: null });
    expect(screen.queryByText(/Plan from/)).not.toBeInTheDocument();
    expect(await screen.findByText('0 of 3 in the basket')).toBeInTheDocument();
  });

  it('names each box by its row and ticks it from anywhere on the row', async () => {
    const { puts } = server(['Milk']);
    const { user } = show();
    const milk = screen.getByRole('checkbox', { name: 'Milk 500g' });
    await waitFor(() => expect(milk).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Eggs 200g' })).not.toBeChecked();
    await user.click(screen.getByText('Leeks'));
    expect(screen.getByRole('checkbox', { name: 'Leeks 300g' })).toBeChecked();
    expect(screen.getByText('2 of 3 in the basket')).toBeInTheDocument();
    // The state wanted, never "toggle": a retry cannot flip it back.
    expect(puts).toEqual([{ name: 'Leeks', ticked: true }]);
  });

  it('unticks by saying so, not by toggling', async () => {
    const { puts, saved } = server(['Eggs']);
    const { user } = show();
    const eggs = screen.getByRole('checkbox', { name: 'Eggs 200g' });
    await waitFor(() => expect(eggs).toBeChecked());
    await user.click(eggs);
    expect(eggs).not.toBeChecked();
    await waitFor(() => expect(saved.ticked).toEqual([]));
    expect(puts).toEqual([{ name: 'Eggs', ticked: false }]);
  });

  it('keeps a tick on the server, so it is there after a remount', async () => {
    const { saved } = server();
    const first = show();
    await screen.findByText('0 of 3 in the basket');
    await first.user.click(screen.getByRole('checkbox', { name: 'Eggs 200g' }));
    await waitFor(() => expect(saved.ticked).toEqual(['Eggs']));
    first.unmount();

    // A new query client: nothing cached, so the tick can only come from the
    // server, as after a reload or on another phone.
    show();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Eggs 200g' })).toBeChecked());
    expect(screen.getByText('1 of 3 in the basket')).toBeInTheDocument();
  });

  it('ticks at once, then puts the box back and says so when the save fails', async () => {
    const { releases, net } = server([], { hold: true });
    const { user } = show();
    await screen.findByText('0 of 3 in the basket');
    const eggs = screen.getByRole('checkbox', { name: 'Eggs 200g' });
    // No signal in the aisle: the read-back after the failure fails as well.
    net.offline = true;

    await user.click(eggs);
    // Before the server answers.
    expect(eggs).toBeChecked();
    expect(screen.getByText('1 of 3 in the basket')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    releases.forEach((release) => release());
    await waitFor(() => expect(eggs).not.toBeChecked());
    expect(screen.getByText('0 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save that tick. Check your connection and try again.");
    expect(screen.getByRole('alert')).toHaveClass(ui.alert);
  });

  it('strikes a ticked row through and fills its box in ink', () => {
    expect(moduleRule('.row:has(:checked) .name')).toMatch(/color: var\(--fg-muted\);\s*text-decoration-line: line-through;/);
    expect(moduleRule('.box:checked')).toMatch(/background: var\(--fg\);\s*color: var\(--bg\);/);
    expect(moduleRule('.box:checked::after')).toMatch(/border: solid var\(--bg\);/);
    expect(moduleRule('.box')).toMatch(/appearance: none;/);
  });

  it('says what the list leaves out, and no longer that ticks are lost', () => {
    server();
    show();
    expect(screen.queryByText(/aren't saved/)).not.toBeInTheDocument();
    // Staples are dropped when the list is made (a regenerate remakes it), so
    // one saved later can be on it.
    expect(screen.getByRole('note')).toHaveTextContent('Pantry staples saved when this list was made are left off.');
  });

  it('ends with Copy, and Share only where the browser can share', () => {
    server();
    Reflect.deleteProperty(navigator, 'share');
    const { unmount } = show();
    expect(screen.getByRole('button', { name: 'Copy shopping list' })).toHaveClass(ui.secondary);
    expect(screen.queryByRole('button', { name: 'Share shopping list' })).not.toBeInTheDocument();
    unmount();

    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn().mockResolvedValue(undefined) });
    try {
      show();
      expect(screen.getByRole('button', { name: 'Share shopping list' })).toHaveClass(ui.primary);
    } finally {
      Reflect.deleteProperty(navigator, 'share');
    }
    // Side by side, each taking half.
    expect(moduleRule('.footer > button')).toMatch(/flex: 1 1 0;/);
  });

  it('keeps clear of a draft above it and wraps its head on large text', () => {
    // On New it follows the draft's Confirm row; on Shopping that draft is
    // hidden and the list starts the screen.
    expect(moduleRule(':not([hidden]) + .screen')).toMatch(/margin-top: 24px;/);
    expect(moduleRule('.screen')).not.toMatch(/margin/);
    expect(moduleRule('.head')).toMatch(/flex-wrap: wrap;/);
  });

  it('sizes rows and boxes up on a phone', () => {
    server();
    setMobileViewport(true);
    const { container } = show();
    expect(container.querySelector('section')).toHaveClass(styles.phone);
    expect(moduleRule('.phone .row')).toMatch(/min-height: 50px;/);
    expect(moduleRule('.phone .box')).toMatch(/width: 22px;\s*height: 22px;/);
    expect(moduleRule('.row')).toMatch(/min-height: 44px;/);
    expect(moduleRule('.box')).toMatch(/width: 20px;\s*height: 20px;/);
  });

  it('speaks Czech, its failure too', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // The rows are the plan's own words, Czech in a Czech plan.
    const cz = [{ name: 'Vejce', quantity_grams: 200 }, { name: 'Mléko', quantity_grams: 500 }, { name: 'Pórek', quantity_grams: 300 }];
    const { net } = server(['Vejce']);
    const { container, user } = show({ items: cz });
    expect(screen.getByRole('heading', { name: 'Nákup' })).toBeInTheDocument();
    expect(await screen.findByText('V košíku 1 z 3')).toBeInTheDocument();
    expect(screen.getByText(/^Jídelníček od /)).toBeInTheDocument();
    net.offline = true;

    await user.click(screen.getByRole('checkbox', { name: /^Mléko/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Odškrtnutí se nepodařilo uložit. Zkontrolujte připojení a zkuste to znovu.',
    );
    expect(screen.getByText('V košíku 1 z 3')).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

type Line = { name: string; quantity_grams: number; ticked: boolean };

/** GET /shopping and PUT /shopping/ticks as the server answers them: a PUT
 *  ticks the lines it names that are on the list, a GET reads it back.
 *  `failPuts` makes every save fail; `drop` is a tick the server no longer
 *  keeps (a new plan needs more), from the next read on. */
function sharedServer(
  list = [{ name: 'chicken', quantity_grams: 350 }, { name: 'rice', quantity_grams: 100 }, { name: 'leek', quantity_grams: 50 }],
  ticked: string[] = [],
) {
  const saved = { items: list, ticked: [...ticked] };
  const puts: Line[][] = [];
  // `gate`: PUTs answer only once it resolves (the save is "in flight").
  const net = { failPuts: false, failGets: false, drop: null as string | null, gate: null as Promise<void> | null };
  const days: (string | null)[] = [];
  vi.mocked(authFetch).mockImplementation(async (full: string, init?: RequestInit) => {
    const [url, query = ''] = full.split('?');
    if (url.startsWith('/shopping')) days.push(new URLSearchParams(query).get('today'));
    if (url === '/shopping' && init?.method !== 'PUT') {
      if (net.failGets) return reply(500, { detail: 'down' });
      saved.ticked = saved.ticked.filter((n) => n !== net.drop);
      return reply(200, { items: saved.items, ticked: [...saved.ticked] });
    }
    if (url !== '/shopping/ticks' || init?.method !== 'PUT') return reply(404, null);
    const { lines } = JSON.parse(String(init.body)) as { lines: Line[] };
    puts.push(lines);
    if (net.gate) await net.gate;
    if (net.failPuts) throw new TypeError('Failed to fetch');
    const before = new Set(saved.ticked);
    for (const l of lines) {
      const rest = saved.ticked.filter((n) => n !== l.name);
      saved.ticked = l.ticked ? [...rest, l.name] : rest;
    }
    // As the server: the lines this save ticked or unticked, in list order.
    const changed = saved.items.map((i) => i.name).filter((n) => before.has(n) !== saved.ticked.includes(n));
    return reply(200, { items: saved.items, ticked: [...saved.ticked], changed });
  });
  return { saved, puts, net, days };
}

function showShared() {
  const user = userEvent.setup();
  return { ...renderWithProviders(<SharedShoppingList />), user };
}

describe('SharedShoppingList', () => {
  it('heads the list as the one for all planned meals, with what the hint says it holds', async () => {
    sharedServer(undefined, ['rice']);
    const { user } = showShared();
    expect(screen.getByText('For all planned meals')).toHaveClass(ui.eyebrow);
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeInTheDocument();
    expect(await screen.findByText('1 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'rice 100g' })).toBeChecked();
    expect(screen.getByRole('note')).toHaveTextContent('Your pantry staples are left off.');
    await user.click(screen.getByRole('button', { name: 'About the shopping list' }));
    expect(await screen.findByText(/uncooked meals of all your confirmed plans/)).toBeInTheDocument();
  });

  it("asks for the list, and saves ticks, on the user's own day", async () => {
    // The server's clock is UTC: just after midnight in Prague it still says
    // yesterday, so the day comes from the browser.
    const { days } = sharedServer();
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350g' }));
    await waitFor(() => expect(days.length).toBeGreaterThanOrEqual(3));
    expect(new Set(days)).toEqual(new Set([todayISO()]));
  });

  it('saves a tick with the amount it was shown for', async () => {
    const { puts } = sharedServer();
    const { user } = showShared();
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350g' }));
    expect(screen.getByRole('checkbox', { name: 'chicken 350g' })).toBeChecked();
    await waitFor(() => expect(puts).toEqual([[{ name: 'chicken', quantity_grams: 350, ticked: true }]]));
  });

  it('shows the tick the server kept, not the one it was sent', async () => {
    // Between the tick and the read-back a partner's new plan raised the line.
    const { net } = sharedServer();
    const { user } = showShared();
    const chicken = await screen.findByRole('checkbox', { name: 'chicken 350g' });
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
    await user.click(await screen.findByRole('checkbox', { name: 'chicken 350g' }));
    await user.click(screen.getByRole('checkbox', { name: 'rice 100g' }));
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
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save those ticks. Check your connection and try again.");
    expect(screen.getByText('1 of 3 in the basket')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'leek 50g' })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bought everything' })).toBeInTheDocument();
  });

  it('copies the list it shows', async () => {
    sharedServer();
    const { user } = showShared();
    await user.click(await screen.findByRole('button', { name: 'Copy shopping list' }));
    expect(await navigator.clipboard.readText()).toBe('chicken — 350g\nrice — 100g\nleek — 50g');
  });

  it('says so when the planned meals need nothing, with nothing to tick or copy', async () => {
    sharedServer([]);
    showShared();
    expect(await screen.findByText('Nothing to buy for your planned meals.')).toBeInTheDocument();
    expect(screen.queryByText(/in the basket/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy shopping list' })).not.toBeInTheDocument();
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
