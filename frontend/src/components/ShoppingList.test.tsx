import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ShoppingList } from './ShoppingList';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { renderWithProviders, setMobileViewport } from '../test/test-utils';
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

function show(props: Partial<Parameters<typeof ShoppingList>[0]> = {}) {
  const onToggle = vi.fn();
  const user = userEvent.setup();
  const view = renderWithProviders(
    <ShoppingList items={items} startDate="2026-12-03" checked={new Set()} onToggle={onToggle} {...props} />,
  );
  return { ...view, onToggle, user };
}

afterEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  setMobileViewport(false);
});

describe('ShoppingList', () => {
  it('heads the list with its plan, its title and how much is in the basket', () => {
    show({ checked: new Set([0, 2]) });
    expect(screen.getByText('Plan from Dec 3, 2026')).toHaveClass(ui.eyebrow);
    expect(screen.getByRole('heading', { name: 'Shopping' })).toBeInTheDocument();
    expect(screen.getByText('2 of 3 in the basket')).toBeInTheDocument();
  });

  it('leaves the plan line out for a plan with no date yet', () => {
    show({ startDate: null });
    expect(screen.queryByText(/Plan from/)).not.toBeInTheDocument();
    expect(screen.getByText('0 of 3 in the basket')).toBeInTheDocument();
  });

  it('names each box by its row and ticks it from anywhere on the row', async () => {
    const { user, onToggle } = show({ checked: new Set([1]) });
    const milk = screen.getByRole('checkbox', { name: 'Milk 500g' });
    expect(milk).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Eggs 200g' })).not.toBeChecked();
    await user.click(screen.getByText('Leeks'));
    expect(onToggle).toHaveBeenCalledWith(2);
  });

  it('strikes a ticked row through and fills its box in ink', () => {
    expect(moduleRule('.row:has(:checked) .name')).toMatch(/color: var\(--fg-muted\);\s*text-decoration-line: line-through;/);
    expect(moduleRule('.box:checked')).toMatch(/background: var\(--fg\);\s*color: var\(--bg\);/);
    expect(moduleRule('.box:checked::after')).toMatch(/border: solid var\(--bg\);/);
    expect(moduleRule('.box')).toMatch(/appearance: none;/);
  });

  it('says what the list leaves out and that ticks are not kept', () => {
    show();
    expect(screen.getByText("Ticks aren't saved.")).toBeInTheDocument();
    // Staples are dropped when the list is made (a regenerate remakes it), so
    // one saved later can be on it.
    expect(screen.getByRole('note')).toHaveTextContent('Pantry staples saved when this list was made are left off.');
  });

  it('ends with Copy, and Share only where the browser can share', () => {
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
    setMobileViewport(true);
    const { container } = show();
    expect(container.querySelector('section')).toHaveClass(styles.phone);
    expect(moduleRule('.phone .row')).toMatch(/min-height: 50px;/);
    expect(moduleRule('.phone .box')).toMatch(/width: 22px;\s*height: 22px;/);
    expect(moduleRule('.row')).toMatch(/min-height: 44px;/);
    expect(moduleRule('.box')).toMatch(/width: 20px;\s*height: 20px;/);
  });

  it('speaks Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // The rows are the plan's own words, Czech in a Czech plan.
    const cz = [{ name: 'Vejce', quantity_grams: 200 }, { name: 'Mléko', quantity_grams: 500 }, { name: 'Pórek', quantity_grams: 300 }];
    const { container } = show({ items: cz, checked: new Set([0]) });
    expect(screen.getByRole('heading', { name: 'Nákup' })).toBeInTheDocument();
    expect(screen.getByText('V košíku 1 z 3')).toBeInTheDocument();
    expect(screen.getByText(/^Jídelníček od /)).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});
