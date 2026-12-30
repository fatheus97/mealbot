import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, fireEvent, render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../contexts/AuthContext';
import { ReceiptScanner } from './ReceiptScanner';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { renderWithProviders, setMobileViewport } from '../test/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import styles from './ReceiptScanner.module.css';
import type { StockItem } from '../types';
import ui from '../theme/ui.module.css';

const sheet = readFileSync(resolve(process.cwd(), 'src/components/ReceiptScanner.module.css'), 'utf8');
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
};

vi.mock('../api', () => ({
  authFetch: vi.fn(),
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  scanReceipt: vi.fn(),
  answerNameQuestion: vi.fn(),
  mergeFridgeItems: vi.fn(),
}));

vi.mock('../appstore/mealbotStore', async (original) => ({
  ...(await original<typeof import('../appstore/mealbotStore')>()),
  inApp: vi.fn(() => false),
  thisShop: vi.fn(() => 'apple'),
}));

import { answerNameQuestion, scanReceipt, mergeFridgeItems } from '../api';
import { inApp, thisShop } from '../appstore/mealbotStore';

const mockedScanReceipt = scanReceipt as ReturnType<typeof vi.fn>;
const mockedMergeFridge = mergeFridgeItems as ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('mealbot_is_subscribed', 'true');
  mockedScanReceipt.mockReset();
  mockedMergeFridge.mockReset();
});

function createFile(name = 'receipt.jpg', type = 'image/jpeg'): File {
  return new File(['fake-image-data'], name, { type });
}

/** Install a navigator.mediaDevices.getUserMedia mock. Returns the spy + the
 *  per-track stop() spy so tests can assert the camera is released. */
function mockCamera(behavior: 'granted' | 'denied' | 'notfound') {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  const getUserMedia = vi.fn(() =>
    behavior === 'granted'
      ? Promise.resolve(stream)
      : Promise.reject(
          new DOMException('x', behavior === 'denied' ? 'NotAllowedError' : 'NotFoundError'),
        ),
  );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  return { getUserMedia, stop };
}

/** Stub canvas 2D + toBlob (jsdom implements neither). mode 'deferred' holds the
 *  toBlob callback so a test can fire it after a cancel/double-tap. */
function mockCanvas(mode: 'sync' | 'deferred') {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  let deferred: (() => void) | null = null;
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    ((cb: BlobCallback) => {
      const blob = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });
      if (mode === 'sync') cb(blob);
      else deferred = () => cb(blob);
    }) as HTMLCanvasElement['toBlob'],
  );
  return { flush: () => deferred?.() };
}

describe('ReceiptScanner', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('leaves no untranslated English when switched to Czech, idle AND in review', async () => {
    // The REVIEW state is where almost all of this component's copy lives —
    // the table headers, the type badges, the per-item labels. None of it
    // renders until a scan resolves, so an idle-only assertion proves nothing
    // about it.
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'kuřecí prsa', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
        { name: 'sušenky', quantity_grams: 200, need_to_use: true, item_type: 'snack' as const },
      ],
    });

    const user = userEvent.setup();
    const { container } = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(untranslatedEnglishIn(container)).toEqual([]);

    await user.upload(screen.getByLabelText(/vyberte obrázek/i), createFile());
    await waitFor(() => expect(screen.getByDisplayValue('kuřecí prsa')).toBeInTheDocument());
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });

  it('renders file input (no scan button — upload auto-triggers)', () => {
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(screen.getByLabelText(/select receipt image/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^scan receipt$/i })).not.toBeInTheDocument();
  });

  it('shows scanning state during scan', async () => {
    // Make scanReceipt hang indefinitely
    mockedScanReceipt.mockReturnValue(new Promise(() => {}));

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    const input = screen.getByLabelText(/select receipt image/i);
    const file = createFile();
    await user.upload(input, file);

    await waitFor(() => {
      expect(screen.getByText(/scanning receipt/i)).toBeInTheDocument();
    });
  });

  describe('food photo mode', () => {
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    });

    it('scans as a receipt by default', async () => {
      mockedScanReceipt.mockResolvedValue({ generation_id: 1, items: [] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      expect(screen.getByRole('radio', { name: /^receipt$/i })).toBeChecked();
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

      await waitFor(() => expect(mockedScanReceipt).toHaveBeenCalledTimes(1));
      expect(mockedScanReceipt.mock.calls[0][1]).toBe('receipt');
      expect(await screen.findByText(/no food items found in receipt/i)).toBeInTheDocument();
    });

    it('sends source=food_photo, images only, with its own copy', async () => {
      let resolveScan: (v: unknown) => void = () => {};
      mockedScanReceipt.mockReturnValue(new Promise((r) => { resolveScan = r; }));
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('radio', { name: /food photo/i }));
      const input = screen.getByLabelText(/select a photo of your food/i);
      expect(input).toHaveAttribute('accept', 'image/jpeg,image/png');
      await user.upload(input, createFile('food.jpg'));

      expect(await screen.findByText(/looking at your photo/i)).toBeInTheDocument();
      expect(mockedScanReceipt.mock.calls[0][1]).toBe('food_photo');

      resolveScan({ generation_id: 2, items: [] });
      expect(await screen.findByText(/no food found in the photo/i)).toBeInTheDocument();
    });

    it('asks how much is left in an opened package before it can be added', async () => {
      mockedScanReceipt.mockResolvedValue({
        generation_id: 4,
        items: [
          // As the server sends an opened pack: the day of the photo, marked use soon.
          { name: 'cane sugar', quantity_grams: 500, need_to_use: true, item_type: 'ingredient' as const, opened: true, opened_on: '2026-12-29' },
          { name: 'penne', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const, pack_grams: 250 },
        ],
      });
      mockedMergeFridge.mockResolvedValue([]);
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('radio', { name: /food photo/i }));
      await user.upload(screen.getByLabelText(/select a photo of your food/i), createFile('food.jpg'));

      // Two packs are said in the row, so a misread shows.
      expect(await screen.findByText('2 × 250 g')).toBeInTheDocument();
      expect(await screen.findByText(/opened package \(500 g\)\. how much is left\?/i)).toBeInTheDocument();
      // The opened row starts empty (no full-bag guess); the sealed one is prefilled.
      expect(screen.getAllByDisplayValue('500')).toHaveLength(1);

      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      expect(screen.getByText(/row 1 \(cane sugar\) needs a quantity/i)).toBeInTheDocument();
      expect(mockedMergeFridge).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Item 1: almost nothing left' }));
      expect(screen.getByDisplayValue('25')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Item 1: ½ left' }));
      expect(screen.getByDisplayValue('250')).toBeInTheDocument();
      // Typing an exact amount still works.
      const qty = screen.getByDisplayValue('250');
      await user.clear(qty);
      await user.type(qty, '30');

      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      await waitFor(() => expect(mockedMergeFridge).toHaveBeenCalledTimes(1));
      const merged = mockedMergeFridge.mock.calls[0][0] as Array<{ name: string; quantity_grams: number; need_to_use: boolean; opened_on: string | null; pack_grams: number | null }>;
      expect(merged.map((i) => i.pack_grams)).toEqual([null, 250]);
      expect(merged.map((i) => [i.name, i.quantity_grams])).toEqual([['cane sugar', 30], ['penne', 500]]);
      // What the server said of the opened pack reaches the fridge.
      expect(merged.map((i) => [i.need_to_use, i.opened_on])).toEqual([[true, '2026-12-29'], [false, null]]);
    });

    it("adds an opened pack to the fridge's opened one, never to a closed one of the same date", async () => {
      const olives = { name: 'olives', need_to_use: false, expiration_date: '2027-01-12', date_kind: 'estimated_table' as const };
      const opened = { ...olives, quantity_grams: 200, item_type: 'ingredient' as const, opened: true, opened_on: '2026-12-29' };
      mockedScanReceipt.mockResolvedValue({ generation_id: 4, items: [opened] });
      const user = userEvent.setup();
      renderWithProviders(
        <ReceiptScanner
          currentFridge={[{ ...olives, quantity_grams: 700 }, { ...olives, quantity_grams: 40, opened_on: '2026-12-29' }]}
        />,
      );
      await user.click(screen.getByRole('radio', { name: /food photo/i }));
      await user.upload(screen.getByLabelText(/select a photo of your food/i), createFile('food.jpg'));
      await user.click(await screen.findByRole('button', { name: 'Item 1: ½ left' }));

      expect(screen.getByText(/140/)).toBeInTheDocument();
      expect(screen.queryByText(/800/)).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'About this date' }));
      expect(screen.getByRole('tooltip')).toHaveTextContent(/This pack is open/);
    });

    it('a camera capture in food photo mode is scanned as a food photo', async () => {
      mockCamera('granted');
      mockCanvas('sync');
      mockedScanReceipt.mockResolvedValue({ generation_id: 3, items: [] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('radio', { name: /food photo/i }));
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      fireEvent.loadedMetadata(await screen.findByLabelText(/camera preview/i));
      await user.click(screen.getByRole('button', { name: /^capture$/i }));

      await waitFor(() => expect(mockedScanReceipt).toHaveBeenCalledTimes(1));
      expect(mockedScanReceipt.mock.calls[0][1]).toBe('food_photo');
    });
  });

  it('shows review table after successful scan with new items', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'chicken breast', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    const input = screen.getByLabelText(/select receipt image/i);
    await user.upload(input, createFile());

    await waitFor(() => {
      expect(screen.getByDisplayValue('chicken breast')).toBeInTheDocument();
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
    });

    // Neither is in the fridge yet.
    expect(screen.getAllByText('New item')).toHaveLength(2);

    // Should show Add to Fridge and Cancel buttons
    expect(screen.getByRole('button', { name: /add to fridge/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });

  it.each([
    ['desktop table', false],
    ['mobile cards', true],
  ])('explains the estimated expiry dates once, in review only (%s)', async (_layout, mobile) => {
    // ONE hint on the intro line, not one per "Date" label: on mobile that
    // label repeats on every card.
    setMobileViewport(mobile);
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'chicken breast', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(screen.queryByRole('button', { name: 'About these dates' })).not.toBeInTheDocument();

    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await waitFor(() => expect(screen.getByDisplayValue('rice')).toBeInTheDocument());

    const hints = screen.getAllByRole('button', { name: 'About these dates' });
    expect(hints).toHaveLength(1);
    await user.click(hints[0]);
    expect(screen.getByRole('tooltip')).toHaveTextContent(/not read from the package/i);
  });

  it('renders one list on a phone too, a label over each field, and edits still flow', async () => {
    setMobileViewport(true);
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'chicken breast', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
        { name: 'rice', quantity_grams: 1000, need_to_use: true, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await waitFor(() =>
      expect(screen.getByDisplayValue('chicken breast')).toBeInTheDocument(),
    );

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const name = screen.getByLabelText(/item 1 name/i);
    expect(name.closest('li')).toHaveClass(styles.row);
    // The field's own label, shown over it while the scanner is narrow.
    expect(within(name.closest('li')!).getByText('Qty')).toHaveClass(styles.fieldLabel);
    const qty = screen.getByLabelText(/item 1 quantity/i);
    await user.clear(qty);
    expect(screen.getAllByText('New item')).toHaveLength(1);
    await user.type(qty, '250');
    expect(qty).toHaveValue('250');
    expect(screen.getAllByText('New item')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /add to fridge/i })).toBeInTheDocument();
  });

  it('shows delta for existing fridge items', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'chicken breast', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const currentFridge = [
      { name: 'chicken breast', quantity_grams: 200, need_to_use: false },
    ];

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={currentFridge} />);

    const input = screen.getByLabelText(/select receipt image/i);
    await user.upload(input, createFile());

    // What the fridge will hold once this is added.
    expect(await screen.findByText('Fridge will hold 700 g')).toHaveClass(styles.result);
  });

  it('calls merge on confirm and shows success', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'olive oil', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });
    mockedMergeFridge.mockResolvedValue([
      { name: 'olive oil', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
    ]);

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    const input = screen.getByLabelText(/select receipt image/i);
    await user.upload(input, createFile());

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /add to fridge/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /add to fridge/i }));

    await waitFor(() => {
      expect(mockedMergeFridge).toHaveBeenCalledWith([
        { name: 'olive oil', quantity_grams: 500, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      ], [7], expect.anything());
      expect(screen.getByText(/items added to fridge/i)).toBeInTheDocument();
    });
  });

  it('threads a null generation_id (guarded-commit degrade) through to merge', async () => {
    // Server returns generation_id: null when the scan telemetry write is
    // skipped. The client must send no id so api.ts omits the query param.
    mockedScanReceipt.mockResolvedValue({
      generation_id: null,
      items: [
        { name: 'olive oil', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });
    mockedMergeFridge.mockResolvedValue([]);

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await waitFor(() => screen.getByRole('button', { name: /add to fridge/i }));
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));

    await waitFor(() => {
      expect(mockedMergeFridge).toHaveBeenCalledWith([
        { name: 'olive oil', quantity_grams: 500, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      ], [], expect.anything());
    });
  });

  it('with onSave, Confirm saves through it instead of merging, with no ids when a scan is unlinked', async () => {
    const row = (name: string) => ({ name, quantity_grams: 100, need_to_use: false, item_type: 'ingredient' as const });
    mockedScanReceipt
      .mockResolvedValueOnce({ generation_id: 3, items: [row('Eggs')] })
      .mockResolvedValueOnce({ generation_id: null, items: [row('Milk')] });
    let finish: () => void = () => {};
    const onSave = vi.fn(() => new Promise<void>((r) => { finish = () => r(); }));

    const user = userEvent.setup();
    renderWithProviders(
      <ReceiptScanner currentFridge={[]} onSave={onSave} saveLabel={(n) => `Replace with ${n}`} />,
    );
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await screen.findByDisplayValue('Eggs');
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await screen.findByDisplayValue('Milk');
    await user.click(screen.getByRole('button', { name: 'Replace with 2' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]).toEqual([
      [
        { name: 'Eggs', quantity_grams: 100, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
        { name: 'Milk', quantity_grams: 100, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      ],
      [],
    ]);
    // In flight, a second Confirm must not go out (the parent may be reloading
    // the token it needs).
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => finish());
    expect(mockedMergeFridge).not.toHaveBeenCalled();
  });

  it('with onSave, the idle state offers Empty the fridge, which saves an empty list', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Refused, reloaded.'));
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} onSave={onSave} />);

    await user.click(screen.getByRole('button', { name: 'Empty the fridge' }));
    expect(onSave).toHaveBeenCalledWith([], []);
    // A refusal shows, and the pickers stay for the next try.
    expect(await screen.findByRole('alert')).toHaveTextContent('Refused, reloaded.');
    expect(screen.getByRole('button', { name: 'Empty the fridge' })).toBeEnabled();
  });

  it('without onSave there is no Empty the fridge button', () => {
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(screen.queryByRole('button', { name: 'Empty the fridge' })).not.toBeInTheDocument();
  });

  it.each([
    ['without a subscription', 'mealbot_is_subscribed', 1, null],
    ['with the email unconfirmed', 'mealbot_email_verified', 0, 'Confirm your email address'],
  ])('%s it says so before the photo, not after it', async (_name, hint, offers, says) => {
    localStorage.setItem(hint, 'false');
    const { getUserMedia } = mockCamera('granted');
    const offered = vi.fn();
    window.addEventListener('mealbot:paywall', offered);
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /take photo/i }));
    expect(offered).toHaveBeenCalledTimes(offers);
    // false: the click was stopped, so the browser opens no file picker.
    expect(fireEvent.click(document.querySelector('input[type="file"]')!)).toBe(false);
    expect(offered).toHaveBeenCalledTimes(offers * 2);
    expect(getUserMedia).not.toHaveBeenCalled();
    if (says) expect(screen.getByText(new RegExp(says))).toBeInTheDocument();
    window.removeEventListener('mealbot:paywall', offered);
  });

  it('shows error on scan failure', async () => {
    mockedScanReceipt.mockRejectedValue(new Error('Receipt scan failed: 502'));

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    const input = screen.getByLabelText(/select receipt image/i);
    await user.upload(input, createFile());

    await waitFor(() => {
      expect(screen.getByText(/receipt scan failed/i)).toBeInTheDocument();
    });
  });

  it('cancel returns to idle state', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    const input = screen.getByLabelText(/select receipt image/i);
    await user.upload(input, createFile());

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /cancel/i }));

    // Should be back to idle state — file input visible, no review rows
    expect(screen.getByLabelText(/select receipt image/i)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('rice')).not.toBeInTheDocument();
  });

  it('clears the qty cell on backspace without auto-zero', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

    const qty = (await screen.findByDisplayValue('1000')) as HTMLInputElement;
    await user.clear(qty);

    expect(qty.value).toBe('');
  });

  it('blocks confirm when a row has an invalid qty', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

    const qty = await screen.findByDisplayValue('1000');
    await user.clear(qty);
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));

    expect(screen.getByText(/needs a quantity greater than 0/i)).toBeInTheDocument();
    expect(mockedMergeFridge).not.toHaveBeenCalled();
  });

  it('forwards decimal qty values as floats on confirm', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'yeast', quantity_grams: 100, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });
    mockedMergeFridge.mockResolvedValue([
      { name: 'yeast', quantity_grams: 12.5, need_to_use: false, item_type: 'ingredient' as const },
    ]);

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

    const qty = await screen.findByDisplayValue('100');
    await user.clear(qty);
    await user.type(qty, '12,5'); // the comma of a Czech keypad
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));

    await waitFor(() => {
      expect(mockedMergeFridge).toHaveBeenCalledWith([
        { name: 'yeast', quantity_grams: 12.5, need_to_use: false, expiration_date: null, date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      ], [7], expect.anything());
    });
  });

  // Units (Q85 A): a row's amount is typed in its unit, Add sends grams.
  it('shows a scanned amount in its unit, and the fridge total in it only when the fridge row agrees', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'eggs', quantity_grams: 600, need_to_use: false, item_type: 'ingredient' as const, unit: 'ks' as const, piece_grams: 60 },
        { name: 'milk', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const, unit: 'ml' as const, piece_grams: null },
        { name: 'kiwi', quantity_grams: 300, need_to_use: false, item_type: 'ingredient' as const, unit: 'ks' as const, piece_grams: 75 },
      ],
    });
    mockedMergeFridge.mockResolvedValue([]);
    const currentFridge = [
      { name: 'eggs', quantity_grams: 120, need_to_use: false, unit: 'ks' as const, piece_grams: 60 },
      { name: 'milk', quantity_grams: 500, need_to_use: false, unit: 'g' as const, piece_grams: null },
      { name: 'kiwi', quantity_grams: 100, need_to_use: false, unit: 'ks' as const, piece_grams: 100 },
    ];
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={currentFridge} />);
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

    const eggs = await screen.findByLabelText('Item 1 quantity');
    expect(eggs).toHaveValue('10');
    expect(within(eggs.closest('li')!).getByText('pcs')).toHaveClass(styles.unit);
    expect(screen.getByLabelText('Item 2 quantity')).toHaveValue('1000');
    expect(within(screen.getByLabelText('Item 2 quantity').closest('li')!).getByText('ml')).toBeInTheDocument();
    // Same unit (and piece weight): pieces. Otherwise grams, which always add up.
    expect(screen.getByText('Fridge will hold 12 pcs')).toBeInTheDocument();
    expect(screen.getByText('Fridge will hold 1500 g')).toBeInTheDocument();
    expect(screen.getByText('Fridge will hold 400 g')).toBeInTheDocument();

    await user.clear(eggs);
    await user.type(eggs, '12');
    expect(screen.getByText('Fridge will hold 14 pcs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));
    await waitFor(() => expect(mockedMergeFridge).toHaveBeenCalledTimes(1));
    const merged = mockedMergeFridge.mock.calls[0][0] as StockItem[];
    expect(merged.map((i) => [i.name, i.quantity_grams, i.unit, i.piece_grams])).toEqual([
      ['eggs', 720, 'ks', 60],
      ['milk', 1000, 'ml', null],
      // Untouched, the scanned grams go back exact.
      ['kiwi', 300, 'ks', 75],
    ]);
  });

  it('asks what is left of an opened pack of pieces in pieces, and adds grams', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 4,
      items: [
        { name: 'eggs', quantity_grams: 600, need_to_use: true, item_type: 'ingredient' as const, opened: true, unit: 'ks' as const, piece_grams: 60 },
      ],
    });
    mockedMergeFridge.mockResolvedValue([]);
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(screen.getByRole('radio', { name: /food photo/i }));
    await user.upload(screen.getByLabelText(/select a photo of your food/i), createFile('food.jpg'));

    expect(await screen.findByText('Opened package (10 pcs). How much is left?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Item 1: ½ left' }));
    expect(screen.getByLabelText('Item 1 quantity')).toHaveValue('5');
    expect(screen.getByRole('button', { name: 'Item 1: ½ left' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));
    await waitFor(() => expect(mockedMergeFridge).toHaveBeenCalledTimes(1));
    expect(mockedMergeFridge.mock.calls[0][0]).toEqual([
      expect.objectContaining({ name: 'eggs', quantity_grams: 300, unit: 'ks', piece_grams: 60 }),
    ]);
  });

  it('allows removing items from review', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'chicken', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const },
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const },
      ],
    });

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);

    const input = screen.getByLabelText(/select receipt image/i);
    await user.upload(input, createFile());

    await waitFor(() => {
      expect(screen.getByDisplayValue('chicken')).toBeInTheDocument();
    });

    // Remove the first item
    const removeButtons = screen.getAllByRole('button', { name: /remove/i });
    await user.click(removeButtons[0]);

    expect(screen.queryByDisplayValue('chicken')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
  });

  it('saves a scan date as the AI estimate it is, and a retyped date as unknown', async () => {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'milk', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const,
          expiration_date: '2099-01-10', date_kind: 'estimated_ai' as const },
        { name: 'ham', quantity_grams: 200, need_to_use: false, item_type: 'ingredient' as const,
          expiration_date: '2099-01-05', date_kind: 'estimated_ai' as const },
      ],
    });
    mockedMergeFridge.mockResolvedValue([]);

    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await screen.findByDisplayValue('ham');

    // The user corrects ham's date from the pack, without saying which kind.
    fireEvent.change(screen.getByDisplayValue('2099-01-05'), { target: { value: '2099-01-08' } });
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));

    await waitFor(() => {
      expect(mockedMergeFridge).toHaveBeenCalledWith([
        { name: 'milk', quantity_grams: 1000, need_to_use: false, expiration_date: '2099-01-10', date_kind: 'estimated_ai', opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
        { name: 'ham', quantity_grams: 200, need_to_use: false, expiration_date: '2099-01-08', date_kind: null, opened_on: null, pack_grams: null, unit: 'g', piece_grams: null },
      ], [7], expect.anything());
    });
  });

  it.each([
    ['desktop table', false],
    ['mobile cards', true],
  ])('says per row whose estimate a date is, until the user retypes it (%s)', async (_layout, mobile) => {
    setMobileViewport(mobile);
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [
        { name: 'chicken breast', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const,
          expiration_date: '2099-01-05', date_kind: 'estimated_table' as const },
        { name: 'rice', quantity_grams: 1000, need_to_use: false, item_type: 'ingredient' as const,
          expiration_date: '2099-06-01', date_kind: 'estimated_ai' as const },
      ],
    });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await screen.findByDisplayValue('rice');

    expect(screen.getAllByText('Estimate')).toHaveLength(2);
    const hints = screen.getAllByRole('button', { name: 'About this date' });
    expect(hints).toHaveLength(2);
    await user.click(hints[0]);
    expect(screen.getByRole('tooltip')).toHaveTextContent(/USDA FoodKeeper/);
    await user.click(hints[1]);
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Estimated by AI/);

    // A retyped date is the user's, of no known kind: its tag goes.
    fireEvent.change(screen.getByDisplayValue('2099-01-05'), { target: { value: '2099-01-08' } });
    expect(screen.getAllByText('Estimate')).toHaveLength(1);
    // So does a renamed row's: the estimate was made for the old name.
    fireEvent.change(screen.getByDisplayValue('rice'), { target: { value: 'basmati rice' } });
    expect(screen.queryByText('Estimate')).not.toBeInTheDocument();
  });

  describe('several scans in one list', () => {
    const item = (name: string, expiration_date: string | null = null) => ({
      name, quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const, expiration_date,
    });

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    });

    /** Scan once (rice), so the review list is on screen. */
    async function firstScan(user: ReturnType<typeof userEvent.setup>) {
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
      await screen.findByDisplayValue('rice');
    }

    it('appends a second scan and sends every scan id to merge', async () => {
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockResolvedValueOnce({ generation_id: 8, items: [item('milk')] });
      mockedMergeFridge.mockResolvedValue([]);
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);

      expect(screen.getByText('Add another photo or receipt')).toBeInTheDocument();
      // The source can change between scans.
      await user.click(screen.getByRole('radio', { name: /food photo/i }));
      await user.upload(screen.getByLabelText(/select a photo of your food/i), createFile('food.jpg'));
      await screen.findByDisplayValue('milk');
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
      expect(mockedScanReceipt.mock.calls[1][1]).toBe('food_photo');

      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      await waitFor(() => expect(mockedMergeFridge).toHaveBeenCalledTimes(1));
      const [items, ids, copy] = mockedMergeFridge.mock.calls[0];
      expect((items as Array<{ name: string }>).map((i) => i.name)).toEqual(['rice', 'milk']);
      expect(ids).toEqual([7, 8]);
      expect(copy).toEqual({
        rateLimited: 'Too many scans at once. Wait a minute and try again.',
        fallback: 'Failed to merge items.',
        connectionLost:
          "The connection dropped, so we can't tell whether the items were added. Check your fridge list before adding them again.",
      });
    });

    it('a scan without a telemetry id still appends, and then the save sends no ids', async () => {
      // The server compares the scans it can resolve with the whole list, so
      // sending [7] here would record a correction nobody made.
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockResolvedValueOnce({ generation_id: null, items: [item('milk')] });
      mockedMergeFridge.mockResolvedValue([]);
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
      await screen.findByDisplayValue('milk');

      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      await waitFor(() => expect(mockedMergeFridge).toHaveBeenCalledTimes(1));
      expect(mockedMergeFridge.mock.calls[0][1]).toEqual([]);
    });

    it('flags a name found in another scan, never a repeat within one scan', async () => {
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice'), item('Milk'), item(' milk ')] })
        .mockResolvedValueOnce({ generation_id: 8, items: [item('MILK'), item('butter')] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      expect(screen.queryByText(/also in another scan/i)).not.toBeInTheDocument();

      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
      await screen.findByDisplayValue('butter');
      // The three milk rows (two from scan 1, one from scan 2); not rice or butter.
      expect(screen.getAllByText("Also in another scan. Remove one if it's the same food.")).toHaveLength(3);

      // Removing the second scan's milk clears the flag on the first scan's rows.
      await user.click(screen.getAllByRole('button', { name: /remove/i })[3]);
      expect(screen.queryByText(/also in another scan/i)).not.toBeInTheDocument();
    });

    it('flags a row whose date has passed', async () => {
      mockedScanReceipt.mockResolvedValueOnce({
        generation_id: 7,
        items: [item('rice', '2999-01-01'), item('old yoghurt', '2001-01-01'), item('salt')],
      });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);

      expect(screen.getAllByText('Past its date')).toHaveLength(1);
      // Moving the date into the future clears it.
      fireEvent.change(screen.getByDisplayValue('2001-01-01'), { target: { value: '2999-02-02' } });
      expect(screen.queryByText('Past its date')).not.toBeInTheDocument();
    });

    it('keeps the rows when a later scan fails, and shows why', async () => {
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockRejectedValueOnce(new Error('That photo could not be read.'));
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

      expect(await screen.findByText('That photo could not be read.')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('That photo could not be read.');
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /add to fridge/i })).toBeEnabled();
    });

    it('keeps the rows when the save fails, and shows why', async () => {
      mockedScanReceipt.mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] });
      mockedMergeFridge.mockRejectedValueOnce(new Error('The server said no.'));
      const user = userEvent.setup();
      const { queryClient } = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      await firstScan(user);
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));

      expect(await screen.findByText('The server said no.')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('The server said no.');
      // A failed merge may still have landed (dropped connection): refetch the truth.
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['fridge'] });
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
      // A retry sends the same list again.
      mockedMergeFridge.mockResolvedValueOnce([]);
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      await waitFor(() => expect(mockedMergeFridge).toHaveBeenCalledTimes(2));
      expect(mockedMergeFridge.mock.calls[1][1]).toEqual([7]);
    });

    it.each([
      ['the rate limit', 'Too many scans at once. Wait a minute and try again.'],
      ['the usage cap', 'You have used your €2.00 of AI generation for this month.'],
    ])('shows %s message from the scan call, with translated copy passed in', async (_case, message) => {
      // scanReceipt picks the sentence (api.test.ts covers the 429 split); the
      // scanner must hand it translated copy and show what it throws.
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockImplementationOnce((_f: File, _s: string, copy: { rateLimited: string }) =>
          Promise.reject(new Error(message.startsWith('Too many') ? copy.rateLimited : message)));
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      expect(mockedScanReceipt.mock.calls[0][2]).toEqual({
        rateLimited: 'Too many scans at once. Wait a minute and try again.',
        fallback: 'Failed to scan receipt.',
      });
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
    });

    it('passes Czech copy to the scan call when the UI is Czech', async () => {
      useLocaleStore.setState({ locale: 'cs', explicit: true });
      mockedScanReceipt.mockResolvedValueOnce({ generation_id: 7, items: [item('rýže')] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await user.upload(screen.getByLabelText(/vyberte obrázek/i), createFile());
      await screen.findByDisplayValue('rýže');
      expect(mockedScanReceipt.mock.calls[0][2]).toEqual({
        rateLimited: 'Příliš mnoho skenů najednou. Chvíli počkejte a zkuste to znovu.',
        fallback: 'Účtenku se nepodařilo naskenovat.',
      });
    });

    it('keeps the table up and disables Add and Cancel while a scan runs', async () => {
      let resolveScan: (v: unknown) => void = () => {};
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockReturnValueOnce(new Promise((r) => { resolveScan = r; }));
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());

      expect(await screen.findByText(/scanning receipt/i)).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/scanning receipt/i);
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /add to fridge/i })).toBeDisabled();
      // Cancel would let the scan land after the list is gone and reopen it.
      expect(screen.getByRole('button', { name: /^cancel$/i })).toBeDisabled();
      expect(screen.getByLabelText(/select receipt image/i)).toBeDisabled();

      resolveScan({ generation_id: 8, items: [item('milk')] });
      await screen.findByDisplayValue('milk');
      expect(screen.getByRole('button', { name: /add to fridge/i })).toBeEnabled();
    });

    it('opens the camera from the list: Cancel goes back to it, a capture appends', async () => {
      mockCamera('granted');
      mockCanvas('sync');
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockResolvedValueOnce({ generation_id: 8, items: [item('milk')] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);

      await user.click(screen.getByRole('button', { name: /take photo/i }));
      await screen.findByLabelText(/camera preview/i);
      await user.click(screen.getByRole('button', { name: /^cancel$/i }));
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /take photo/i }));
      fireEvent.loadedMetadata(await screen.findByLabelText(/camera preview/i));
      await user.click(screen.getByRole('button', { name: /^capture$/i }));
      await screen.findByDisplayValue('milk');
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
    });

    it('blocks Add and Cancel while the camera is acquired; after a save nothing holds it', async () => {
      let resolveStream!: (s: MediaStream) => void;
      const stop = vi.fn();
      const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
      const getUserMedia = vi.fn(() => new Promise<MediaStream>((r) => { resolveStream = r; }));
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
      mockedScanReceipt.mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] });
      mockedMergeFridge.mockResolvedValue([]);
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);

      await user.click(screen.getByRole('button', { name: /take photo/i })); // permission prompt open
      expect(screen.getByRole('button', { name: /add to fridge/i })).toBeDisabled();
      expect(screen.getByRole('button', { name: /^cancel$/i })).toBeDisabled();

      resolveStream(stream);
      await screen.findByLabelText(/camera preview/i);
      await user.click(screen.getByRole('button', { name: /^cancel$/i })); // back to the list
      await user.click(screen.getByRole('button', { name: /add to fridge/i }));
      expect(await screen.findByText(/items added to fridge/i)).toBeInTheDocument();
      expect(stop).toHaveBeenCalled();
      // No stream left behind: Take photo asks for a fresh camera.
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      expect(getUserMedia).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['receipt', /select receipt image/i, 'No food items found in receipt.'],
      ['food photo', /select a photo of your food/i, 'No food found in the photo.'],
    ])('an added %s scan that finds nothing says so and keeps the list', async (kind, label, message) => {
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockResolvedValueOnce({ generation_id: 8, items: [] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      if (kind === 'food photo') await user.click(screen.getByRole('radio', { name: /food photo/i }));
      await user.upload(screen.getByLabelText(label), createFile());

      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(message));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // information, not an error
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
    });

    it('an edit made before a finished scan renders keeps the new rows', async () => {
      let resolveScan: (v: unknown) => void = () => {};
      mockedScanReceipt
        .mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] })
        .mockReturnValueOnce(new Promise((r) => { resolveScan = r; }));
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);
      await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
      await screen.findByText(/scanning receipt/i);

      // The scan finishes and queues its rows (microtasks only, so React has
      // not rendered them yet); then an edit arrives from the list on screen.
      const rice = screen.getByDisplayValue('rice');
      resolveScan({ generation_id: 8, items: [item('milk')] });
      for (let i = 0; i < 50; i++) await Promise.resolve();
      fireEvent.change(rice, { target: { value: 'brown rice' } });

      expect(await screen.findByDisplayValue('milk')).toBeInTheDocument();
      expect(screen.getByDisplayValue('brown rice')).toBeInTheDocument();
    });

    it('a camera denied from the list keeps the rows', async () => {
      mockCamera('denied');
      mockedScanReceipt.mockResolvedValueOnce({ generation_id: 7, items: [item('rice')] });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await firstScan(user);

      await user.click(screen.getByRole('button', { name: /take photo/i }));
      expect(await screen.findByText(/permission denied/i)).toBeInTheDocument();
      expect(screen.getByDisplayValue('rice')).toBeInTheDocument();
    });
  });

  describe('camera capture', () => {
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    });

    it('hides "Take photo" when getUserMedia is unavailable', () => {
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      expect(screen.queryByRole('button', { name: /take photo/i })).not.toBeInTheDocument();
      // File upload is still the available path.
      expect(screen.getByLabelText(/select receipt image/i)).toBeInTheDocument();
    });

    it('opens a live camera preview when permission is granted', async () => {
      const { getUserMedia } = mockCamera('granted');
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('button', { name: /take photo/i }));

      const video = await screen.findByLabelText(/camera preview/i);
      expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment' } });
      expect(screen.getByRole('button', { name: /^cancel$/i })).toBeInTheDocument();
      // Capture is gated until the video reports a frame (avoids a black capture).
      expect(screen.getByRole('button', { name: /starting camera/i })).toBeDisabled();
      fireEvent.loadedMetadata(video);
      expect(screen.getByRole('button', { name: /^capture$/i })).toBeEnabled();
    });

    it('disables the file input while the camera is being acquired', async () => {
      // getUserMedia stays pending so the "opening" window is observable.
      const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => {}));
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('button', { name: /take photo/i }));
      // The file input can't race the in-flight getUserMedia (clobber/leak fix).
      expect(screen.getByLabelText(/select receipt image/i)).toBeDisabled();
      expect(screen.getByRole('button', { name: /opening camera/i })).toBeDisabled();
    });

    it('opens under StrictMode (mountedRef reset on the simulated remount)', async () => {
      // Regression guard: StrictMode runs effect setup→cleanup→setup; if the
      // mount effect doesn't reset mountedRef=true, openCamera treats the live
      // component as unmounted and the preview never appears.
      mockCamera('granted');
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const user = userEvent.setup();
      render(
        <StrictMode>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <ReceiptScanner currentFridge={[]} />
            </AuthProvider>
          </QueryClientProvider>
        </StrictMode>,
      );

      await user.click(screen.getByRole('button', { name: /take photo/i }));
      await waitFor(() =>
        expect(screen.getByLabelText(/camera preview/i)).toBeInTheDocument(),
      );
    });

    it('falls back to file upload with a message when permission is denied', async () => {
      mockCamera('denied');
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('button', { name: /take photo/i }));

      await waitFor(() =>
        expect(screen.getByText(/permission denied/i)).toBeInTheDocument(),
      );
      // Fallback preserved: no preview, file input still present.
      expect(screen.queryByLabelText(/camera preview/i)).not.toBeInTheDocument();
      expect(screen.getByLabelText(/select receipt image/i)).toBeInTheDocument();
    });

    it('can retry the camera after a denial (opens from the error state)', async () => {
      const stop = vi.fn();
      const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
      const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(new DOMException('x', 'NotAllowedError'))
        .mockResolvedValueOnce(stream);
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });

      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      // 1st attempt denied → error state (button still shown).
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      await waitFor(() =>
        expect(screen.getByText(/permission denied/i)).toBeInTheDocument(),
      );
      // 2nd attempt granted → the post-await openable-state check must NOT reject
      // the "error" state, so the preview opens.
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      await waitFor(() =>
        expect(screen.getByLabelText(/camera preview/i)).toBeInTheDocument(),
      );
      expect(getUserMedia).toHaveBeenCalledTimes(2);
    });

    it('releases the camera (stops tracks) on cancel', async () => {
      const { stop } = mockCamera('granted');
      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);

      await user.click(screen.getByRole('button', { name: /take photo/i }));
      await waitFor(() => screen.getByRole('button', { name: /^cancel$/i }));
      await user.click(screen.getByRole('button', { name: /^cancel$/i }));

      expect(stop).toHaveBeenCalled();
      // Back to idle — file input visible again.
      expect(screen.getByLabelText(/select receipt image/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/camera preview/i)).not.toBeInTheDocument();
    });

    it('does not double-open on rapid re-clicks (no stranded stream)', async () => {
      // getUserMedia stays pending so both clicks land while "opening".
      let resolveStream!: (s: MediaStream) => void;
      const stop = vi.fn();
      const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
      const getUserMedia = vi.fn(
        () => new Promise<MediaStream>((r) => { resolveStream = r; }),
      );
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });

      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      const btn = screen.getByRole('button', { name: /take photo/i });
      await user.click(btn); // opening (getUserMedia pending)
      await user.click(btn); // guarded — must NOT fire a second getUserMedia
      expect(getUserMedia).toHaveBeenCalledTimes(1);

      resolveStream(stream);
      await waitFor(() =>
        expect(screen.getByLabelText(/camera preview/i)).toBeInTheDocument(),
      );
    });

    it('captures a photo and scans it (canvas → JPEG → handleScan)', async () => {
      mockCamera('granted');
      mockCanvas('sync');
      mockedScanReceipt.mockResolvedValue({ generation_id: 3, items: [] });

      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      fireEvent.loadedMetadata(await screen.findByLabelText(/camera preview/i));
      await user.click(screen.getByRole('button', { name: /^capture$/i }));

      await waitFor(() => expect(mockedScanReceipt).toHaveBeenCalledTimes(1));
      const file = mockedScanReceipt.mock.calls[0][0] as File;
      expect(file.name).toBe('receipt.jpg');
      expect(file.type).toBe('image/jpeg');
    });

    it('drops the capture (no scan) if the user cancels during the encode', async () => {
      mockCamera('granted');
      const canvas = mockCanvas('deferred');

      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      fireEvent.loadedMetadata(await screen.findByLabelText(/camera preview/i));
      await user.click(screen.getByRole('button', { name: /^capture$/i })); // toBlob pending
      await user.click(screen.getByRole('button', { name: /^cancel$/i })); // → idle
      canvas.flush(); // toBlob callback fires after the cancel

      expect(mockedScanReceipt).not.toHaveBeenCalled();
      expect(screen.getByLabelText(/select receipt image/i)).toBeInTheDocument();
    });

    it('does not double-scan on a rapid double-tap of Capture', async () => {
      mockCamera('granted');
      const canvas = mockCanvas('deferred');
      mockedScanReceipt.mockResolvedValue({ generation_id: 3, items: [] });

      const user = userEvent.setup();
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await user.click(screen.getByRole('button', { name: /take photo/i }));
      fireEvent.loadedMetadata(await screen.findByLabelText(/camera preview/i));
      const capture = screen.getByRole('button', { name: /^capture$/i });
      await user.click(capture); // capturing → toBlob pending
      await user.click(capture); // guarded — no second encode
      canvas.flush();

      await waitFor(() => expect(mockedScanReceipt).toHaveBeenCalledTimes(1));
    });
  });
});

describe('the one name it asks about', () => {
  const scan = async (question: { index: number; read: string } | null) => {
    vi.mocked(answerNameQuestion).mockClear();
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7, question,
      items: ['milk', 'hard Italian cheese'].map((name) => (
        { name, quantity_grams: 100, need_to_use: false, item_type: 'ingredient' as const }
      )),
    });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await screen.findByDisplayValue('milk');
    return user;
  };
  const inRow = (name: string) => within(screen.getByDisplayValue(name).closest('li')!);

  it('asks at that row only, and counts the first answer', async () => {
    const user = await scan({ index: 1, read: 'Grana Padano' });
    const row = inRow('hard Italian cheese');
    expect(row.getByText('We read "Grana Padano" and call it "hard Italian cheese". Is that right?')).toBeInTheDocument();
    expect(inRow('milk').queryByRole('button', { name: 'Yes' })).not.toBeInTheDocument();

    await user.click(row.getByRole('button', { name: 'No' }));
    expect(row.getByRole('status')).toHaveTextContent('Thank you. You can write the right name in the row.');
    expect(row.getByRole('button', { name: 'No' })).toHaveFocus();
    await user.click(row.getByRole('button', { name: 'Yes' }));
    expect(vi.mocked(answerNameQuestion).mock.calls).toEqual([['Grana Padano', false]]);
    expect(row.getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says when a name is new to us, and stops asking once it is rewritten', async () => {
    const user = await scan({ index: 0, read: 'Milk' });
    expect(inRow('milk').getByText('"milk" is new to us. Is that the right name for it?')).toBeInTheDocument();
    await user.type(screen.getByDisplayValue('milk'), 'y');
    expect(screen.queryByText(/new to us/)).not.toBeInTheDocument();
  });

  it('asks nothing when the server has no question', async () => {
    await scan(null);
    expect(screen.queryByRole('button', { name: 'Yes' })).not.toBeInTheDocument();
  });
});

describe('from the clipboard', () => {
  const button = () => screen.queryByRole('button', { name: 'From the clipboard' });
  /** What the browser holds, by type. Set after userEvent.setup(), which brings a clipboard of its own. */
  const clipboard = (...items: Record<string, string>[]) => {
    const read = vi.fn(() => Promise.resolve(items.map((item) => ({
      types: Object.keys(item),
      getType: (type: string) => Promise.resolve(new Blob([item[type]], { type })),
    }))));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } });
    return read;
  };
  const drawn = { width: 1200, height: 2600, close: vi.fn() };
  const found = { items: [{ name: 'milk', quantity_grams: 1000, item_type: 'ingredient' }], generation_id: 7 };

  beforeEach(() => {
    vi.mocked(inApp).mockReturnValue(false);
    vi.mocked(thisShop).mockReturnValue('apple');
    mockedScanReceipt.mockResolvedValue(found);
    vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.resolve(drawn)));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  const scanned = async () => {
    await waitFor(() => expect(mockedScanReceipt).toHaveBeenCalled());
    const [file, source] = mockedScanReceipt.mock.calls[0] as [File, string];
    return { file, source };
  };

  it('scans a copied picture as a JPEG, in the way that is chosen', async () => {
    const context = { drawImage: vi.fn(), fillRect: vi.fn() };
    mockCanvas('sync');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const user = userEvent.setup();
    clipboard({ 'text/html': '<img>', 'image/png': 'png-bytes' });
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(screen.getByLabelText('Food photo'));
    await user.click(button()!);

    const { file, source } = await scanned();
    expect([file.type, source]).toEqual(['image/jpeg', 'food_photo']);
    expect(context.drawImage).toHaveBeenCalledWith(drawn, 0, 0, 1200, 2600);
    expect(await screen.findByDisplayValue('milk')).toBeInTheDocument();
  });

  it('makes a picture too large for a canvas smaller, in the same shape', async () => {
    const context = { drawImage: vi.fn(), fillRect: vi.fn() };
    mockCanvas('sync');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const huge = { width: 8000, height: 6000, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.resolve(huge)));
    const user = userEvent.setup();
    clipboard({ 'image/png': 'png-bytes' });
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(button()!);
    await scanned();
    expect(context.drawImage).toHaveBeenCalledWith(huge, 0, 0, 4000, 3000);
  });

  it('scans copied text as a receipt, also with Food photo chosen', async () => {
    const user = userEvent.setup();
    clipboard({ 'text/plain': '  2x milk 1 l\nbread  ', 'text/html': '<p>' });
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(screen.getByLabelText('Food photo'));
    await user.click(button()!);

    const { file, source } = await scanned();
    expect([file.type, source]).toEqual(['text/plain', 'receipt']);
    expect(await file.text()).toBe('2x milk 1 l\nbread');
    expect(screen.getByLabelText('Receipt')).toBeChecked();
  });

  it.each([[[]], [[{ 'text/plain': ' \n ' }]], [[{ 'text/html': '<p>' }]]])('says so when there is nothing to scan (%j)', async (items) => {
    const user = userEvent.setup();
    clipboard(...(items as Record<string, string>[]));
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(button()!);
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no picture or text in the clipboard.');
    expect(mockedScanReceipt).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
  });

  it('says so when the browser refuses, and keeps the button', async () => {
    const user = userEvent.setup();
    clipboard().mockRejectedValue(new DOMException('x', 'NotAllowedError'));
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(button()!);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't read the clipboard.");
    expect(button()).toBeEnabled();
  });

  it('holds the other ways to scan while the browser asks, and drops the answer once the screen is gone', async () => {
    const user = userEvent.setup();
    let answer!: (items: { types: string[]; getType: () => Promise<Blob> }[]) => void;
    clipboard().mockReturnValue(new Promise((done) => { answer = done; }));
    const { unmount } = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(button()!);
    expect(screen.getByRole('button', { name: 'Reading the clipboard…' })).toBeDisabled();
    expect(screen.getByLabelText(/select receipt image/i)).toBeDisabled();
    unmount();
    await act(async () => answer([{ types: ['text/plain'], getType: () => Promise.resolve(new Blob(['milk'])) }]));
    expect(mockedScanReceipt).not.toHaveBeenCalled();
  });

  const paste = (at: Element, { files = [], text = '' }: { files?: File[]; text?: string }) =>
    fireEvent.paste(at, { clipboardData: { files, getData: () => text } });
  const pdf = new File(['%PDF'], 'order.pdf', { type: 'application/pdf' });

  it('scans a PDF pasted with the keyboard as a receipt, whatever is chosen', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.click(screen.getByLabelText('Food photo'));
    paste(document.activeElement!, { files: [pdf] }); // the radio has the focus
    const { file, source } = await scanned();
    expect([file, source]).toEqual([pdf, 'receipt']);
    expect(await screen.findByDisplayValue('milk')).toBeInTheDocument();
  });

  it('scans pasted text, but leaves a paste into a field or a dialog alone', async () => {
    renderWithProviders(<><ReceiptScanner currentFridge={[]} /><input aria-label="other" /><div role="dialog"><button>ok</button></div></>);
    expect(paste(screen.getByLabelText('other'), { text: 'milk' })).toBe(true);
    expect(paste(screen.getByRole('button', { name: 'ok' }), { files: [pdf] })).toBe(true);
    expect(mockedScanReceipt).not.toHaveBeenCalled();
    // On the button for the source, where the keyboard leaves the focus. Taken: the page does nothing else with it.
    expect(paste(screen.getByLabelText('Receipt'), { text: ' 2x milk ' })).toBe(false);
    expect(await (await scanned()).file.text()).toBe('2x milk');
  });

  it('scans nothing pasted while a scan runs or on another screen', async () => {
    mockedScanReceipt.mockReturnValue(new Promise(() => {}));
    const { rerender } = renderWithProviders(<ReceiptScanner currentFridge={[]} active={false} />);
    expect(paste(document.body, { files: [pdf] })).toBe(true); // not taken from the screen that is on
    await act(async () => {});
    expect(mockedScanReceipt).not.toHaveBeenCalled();
    rerender(<ReceiptScanner currentFridge={[]} />);
    paste(document.body, { files: [pdf] });
    await scanned();
    paste(document.body, { files: [pdf] });
    await act(async () => {});
    expect(mockedScanReceipt).toHaveBeenCalledTimes(1);
  });

  it('is not offered where it cannot work: an old browser, our Android app', () => {
    clipboard();
    vi.mocked(inApp).mockReturnValue(true);
    const { unmount } = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(button()).toBeInTheDocument(); // the iPhone app
    unmount();
    vi.mocked(thisShop).mockReturnValue('google');
    const android = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(button()).toBeNull();
    android.unmount();
    vi.mocked(inApp).mockReturnValue(false); // Android's Chrome can ask
    const chrome = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(button()).toBeInTheDocument();
    chrome.unmount();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {} });
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    expect(button()).toBeNull();
  });
});

describe('ReceiptScanner in the new look', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  const item = (name: string, extra: Record<string, unknown> = {}) => ({
    name, quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const, ...extra,
  });

  async function scanOnce(user: ReturnType<typeof userEvent.setup>, first: string) {
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await screen.findByDisplayValue(first);
  }

  it('asks the source with two choices in one row, the chosen in ink', () => {
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    const group = screen.getByRole('radiogroup', { name: 'What are you scanning?' });
    expect(group).toHaveClass(styles.segmented);
    const receipt = within(group).getByRole('radio', { name: 'Receipt' });
    expect(receipt).toBeChecked();
    // A native radio under its label, so arrow keys move between them.
    expect(receipt).toHaveClass(ui.srOnly);
    expect(receipt.closest('label')).toHaveClass(styles.choice);
    expect(moduleRule('.choice:has(:checked)')).toMatch(/background: var\(--fg\);\s*color: var\(--bg\);/);
    expect(sheet).toMatch(/\.choice:has\(:focus-visible\),\s*\.file:has\(:focus-visible\) \{\s*outline: 2px solid var\(--fg\);/);
  });

  it('offers the camera and the file as two buttons, the file input inside its label', () => {
    mockCamera('granted');
    try {
      renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      expect(screen.getByRole('button', { name: 'Take photo' })).toHaveClass(ui.secondary);
      const file = screen.getByLabelText('Select receipt image or PDF');
      expect(file).toHaveClass(ui.srOnly);
      expect(file.closest('label')).toHaveClass(ui.secondary, styles.file);
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('heads the rows of each scan once the list holds two, never for one', async () => {
    mockedScanReceipt
      .mockResolvedValueOnce({ generation_id: 7, items: [item('rice'), item('milk')] })
      .mockResolvedValueOnce({ generation_id: 8, items: [item('apples')] });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await scanOnce(user, 'rice');
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();

    await user.click(screen.getByRole('radio', { name: /food photo/i }));
    await user.upload(screen.getByLabelText(/select a photo of your food/i), createFile('food.jpg'));
    await screen.findByDisplayValue('apples');
    expect(screen.getByRole('heading', { name: 'Receipt · 2 items' })).toHaveClass(styles.group);
    expect(screen.getByRole('heading', { name: 'Food photo · 1 item' })).toHaveClass(styles.group);
  });

  it("lays the rows out by the scanner's own width: a grid under column labels when wide, else cards", async () => {
    mockedScanReceipt.mockResolvedValue({ generation_id: 7, items: [item('rice')] });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await scanOnce(user, 'rice');
    const row = screen.getByLabelText('Item 1 name').closest('li')!;
    expect(row).toHaveClass(styles.row);
    // The column labels are for sight only; each field keeps its own label.
    const head = document.querySelector(`.${styles.head}`)!;
    expect(head).toHaveAttribute('aria-hidden', 'true');
    expect(head).toHaveTextContent('IngredientQtyDateNeed to use?');
    expect(within(row).getByText('Qty')).toHaveClass(styles.fieldLabel);
    // jsdom has no layout: the switch is the stylesheet's. Narrow by default,
    // a card with labels shown and no head row; the scanner is the container.
    expect(moduleRule('.scanner')).toMatch(/container: scanner \/ inline-size;/);
    expect(moduleRule('.head')).toMatch(/display: none;/);
    expect(moduleRule('.fieldLabel')).not.toMatch(/clip-path/);
    const wide = sheet.slice(sheet.indexOf('@container scanner (min-width: 752px) {'));
    expect(sheet).toContain('@container scanner (min-width: 752px) {');
    expect(wide).toMatch(/\.row \{\s*display: grid;\s*grid-template-columns: minmax\(160px, 1fr\)/);
    expect(wide).toMatch(/\.head \{\s*display: grid;/);
    expect(wide).toMatch(/\.fieldLabel \{[^}]*clip-path: inset\(50%\);/);
  });

  it('marks a refused amount on its field, and says why next to Add', async () => {
    mockedScanReceipt.mockResolvedValue({ generation_id: 7, items: [item('rice')] });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await scanOnce(user, 'rice');
    const qty = screen.getByLabelText(/item 1 quantity/i);
    await user.clear(qty);
    await user.click(screen.getByRole('button', { name: /add to fridge/i }));
    expect(qty).toHaveAttribute('aria-invalid', 'true');
    expect(moduleRule('.qty[aria-invalid="true"]')).toMatch(/border-color: var\(--accent-text\);/);
    // In the sticky footer, so it shows wherever the list is scrolled to.
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/needs a quantity greater than 0/i);
    expect(alert).toHaveClass(styles.footerAlert);
    expect(alert.parentElement).toHaveClass(styles.footer);
  });

  it('lets go of the camera when its host hides it', async () => {
    const { stop } = mockCamera('granted');
    try {
      const user = userEvent.setup();
      const { rerender } = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await user.click(screen.getByRole('button', { name: 'Take photo' }));
      await screen.findByLabelText(/camera preview/i);
      expect(stop).not.toHaveBeenCalled();
      rerender(<ReceiptScanner currentFridge={[]} active={false} />);
      expect(stop).toHaveBeenCalled();
      expect(screen.queryByLabelText(/camera preview/i)).toBeNull();
      expect(screen.getByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('lets go of a camera granted after its host hid it', async () => {
    const stop = vi.fn();
    let grant: (s: MediaStream) => void = () => {};
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(() => new Promise<MediaStream>((resolve) => { grant = resolve; })) },
    });
    try {
      const user = userEvent.setup();
      const { rerender } = renderWithProviders(<ReceiptScanner currentFridge={[]} />);
      await user.click(screen.getByRole('button', { name: 'Take photo' }));
      rerender(<ReceiptScanner currentFridge={[]} active={false} />);
      await act(async () => grant({ getTracks: () => [{ stop }] } as unknown as MediaStream));
      expect(stop).toHaveBeenCalled();
      expect(screen.queryByLabelText(/camera preview/i)).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it("marks the answer that set an opened pack's amount, in ink", async () => {
    mockedScanReceipt.mockResolvedValue({ generation_id: 4, items: [item('cane sugar', { need_to_use: true, opened: true })] });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await scanOnce(user, 'cane sugar');
    const half = screen.getByRole('button', { name: 'Item 1: ½ left' });
    expect(half).toHaveClass(styles.leftChoice);
    expect(half).toHaveAttribute('aria-pressed', 'false');
    await user.click(half);
    expect(half).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Item 1: ¼ left' })).toHaveAttribute('aria-pressed', 'false');
    expect(moduleRule('.leftChoice[aria-pressed="true"]')).toMatch(/background: var\(--fg\);\s*color: var\(--bg\);/);
  });

  it.each([true, false])('ends the review with Cancel and Add, stuck to the bottom, tall on a phone (%s)', async (mobile) => {
    setMobileViewport(mobile);
    mockedScanReceipt.mockResolvedValue({ generation_id: 7, items: [item('rice')] });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await scanOnce(user, 'rice');
    const add = screen.getByRole('button', { name: /add to fridge/i });
    expect(add).toHaveClass(ui.primary, styles.add);
    expect(add.parentElement).toHaveClass(styles.footer);
    expect(add.previousElementSibling).toBe(screen.getByRole('button', { name: 'Cancel' }));
    if (mobile) expect(add).toHaveClass(ui.tall);
    else expect(add).not.toHaveClass(ui.tall);
    expect(moduleRule('.footer')).toMatch(/position: sticky;\s*bottom: 0;/);
    // Tabbing down the list keeps each control clear of the bars that stick.
    expect(moduleRule('.list :is(input, button)')).toMatch(/scroll-margin: 64px 0 160px;/);
    // Add shrinks beside Cancel (a long Start fresh label wraps inside it).
    expect(moduleRule('.add')).toMatch(/flex: 1 1 0;\s*min-width: 0;/);
  });

  it('names each row’s remove, and flags a twin and a past date in accent', async () => {
    mockedScanReceipt
      .mockResolvedValueOnce({ generation_id: 7, items: [item('milk', { expiration_date: '2001-01-01' })] })
      .mockResolvedValueOnce({ generation_id: 8, items: [item('milk')] });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await scanOnce(user, 'milk');
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await waitFor(() => expect(screen.getAllByDisplayValue('milk')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Remove item 2' })).toHaveClass(styles.remove);
    expect(screen.getAllByText("Also in another scan. Remove one if it's the same food.")[0]).toHaveClass(styles.twin);
    expect(screen.getByText('Past its date')).toHaveClass(styles.past);
  });

  it('heads the scans in Czech with Czech plurals', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    mockedScanReceipt
      .mockResolvedValueOnce({ generation_id: 7, items: [item('rýže'), item('mléko'), item('máslo')] })
      .mockResolvedValueOnce({ generation_id: 8, items: ['a', 'b', 'c', 'd', 'e'].map((n) => item(`jablko ${n}`)) });
    const user = userEvent.setup();
    renderWithProviders(<ReceiptScanner currentFridge={[]} />);
    await user.upload(screen.getByLabelText(/vyberte obrázek/i), createFile());
    await screen.findByDisplayValue('rýže');
    await user.click(screen.getByRole('radio', { name: 'Fotku jídla' }));
    await user.upload(screen.getByLabelText('Vyberte fotku jídla'), createFile('food.jpg'));
    await screen.findByDisplayValue('jablko e');
    expect(screen.getByRole('heading', { name: 'Účtenka · 3 položky' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Fotka jídla · 5 položek' })).toBeInTheDocument();
    expect(screen.getAllByText('Nová položka')).toHaveLength(8);
  });
});

// A timer still pending when the test ends fires after jsdom is torn down:
// react-dom's setState then throws `window is not defined` and fails the CI
// job after every test has passed (run 49821717010).
describe('ReceiptScanner timers', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => vi.useRealTimers());

  // gcTime Infinity: react-query schedules no garbage-collection timers, so
  // vi.getTimerCount() counts only what the scanner itself left behind.
  function renderScanner() {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false, gcTime: Infinity },
      },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ReceiptScanner currentFridge={[]} />
        </AuthProvider>
      </QueryClientProvider>,
    );
  }

  async function addOneScan() {
    mockedScanReceipt.mockResolvedValue({
      generation_id: 7,
      items: [{ name: 'olive oil', quantity_grams: 500, need_to_use: false, item_type: 'ingredient' as const }],
    });
    mockedMergeFridge.mockResolvedValue([]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.upload(screen.getByLabelText(/select receipt image/i), createFile());
    await user.click(await screen.findByRole('button', { name: /add to fridge/i }));
    expect(await screen.findByText(/items added to fridge/i)).toBeInTheDocument();
  }

  // Lets react-query's 0 ms notify batch run, short of any real timer.
  const flushZeroDelay = () => vi.advanceTimersByTime(1);

  it('the "added" notice clears itself after 3 s', async () => {
    renderScanner();
    await addOneScan();

    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByText(/items added to fridge/i)).not.toBeInTheDocument();
  });

  it('unmounting before the notice clears leaves no pending timer', async () => {
    const { unmount } = renderScanner();
    await addOneScan();

    unmount();
    flushZeroDelay();
    expect(vi.getTimerCount()).toBe(0);
  });
});
