import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { DietChoice, MoreWishes, Stepper, SwitchRow } from './NewFormParts';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { setMobileViewport } from '../test/media';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import newForm from './NewForm.module.css';

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
});

function Counted({ start = 2, onChange }: { start?: number; onChange?: (n: number) => void }) {
  const [value, setValue] = useState(start);
  return (
    <Stepper
      label="People"
      value={value}
      min={1}
      max={3}
      onChange={(n) => {
        setValue(n);
        onChange?.(n);
      }}
      fewerLabel="Fewer people"
      moreLabel="More people"
    />
  );
}

describe('Stepper', () => {
  it('steps by one and stops at the bounds', async () => {
    const user = userEvent.setup();
    render(<Counted />);
    const field = screen.getByLabelText('People');
    const fewer = screen.getByRole('button', { name: 'Fewer people' });
    const more = screen.getByRole('button', { name: 'More people' });

    await user.click(more);
    expect(field).toHaveValue(3);
    expect(more).toBeDisabled();

    await user.click(fewer);
    await user.click(fewer);
    expect(field).toHaveValue(1);
    expect(fewer).toBeDisabled();
    expect(more).toBeEnabled();
  });

  it('still takes a typed number, as the plain field did', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Counted onChange={onChange} />);
    const field = screen.getByLabelText('People');
    await user.clear(field);
    // Cleared is 0, which falls back to 1 as before.
    expect(onChange).toHaveBeenLastCalledWith(1);
    await user.type(field, '3');
    expect(field).toHaveValue(13);
    expect(onChange).toHaveBeenLastCalledWith(13);
  });
});

describe('SwitchRow', () => {
  it('is a labelled checkbox with the switch role', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<SwitchRow label="Only stock" note="No shopping" checked={false} onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Only stock' });
    expect(toggle).toHaveAttribute('type', 'checkbox');
    expect(toggle).toHaveClass(newForm.switch);
    expect(screen.getByText('No shopping')).toHaveClass(newForm.note);
    await user.click(screen.getByText('Only stock'));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('DietChoice', () => {
  function Diets() {
    const [diets, setDiets] = useState<string[]>([]);
    return (
      <DietChoice
        dietTypes={diets as never[]}
        allergens={['peanuts']}
        onToggleDiet={(d) => setDiets((was) => (was.includes(d) ? was.filter((x) => x !== d) : [...was, d]))}
        onToggleAllergen={vi.fn()}
      />
    );
  }

  it('says what is chosen and opens the chips on Edit', async () => {
    const user = userEvent.setup();
    render(<Diets />);
    // The summary names it; the chip itself waits behind Edit.
    expect(screen.getByText('Peanuts', { selector: 'span' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Peanuts', hidden: true })).not.toBeVisible();

    const edit = screen.getByRole('button', { name: 'Edit diets and allergies' });
    expect(edit).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Vegan' })).toBeNull();

    await user.click(edit);
    expect(edit).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'Vegan' }));
    expect(screen.getByText('Vegan, Peanuts')).toBeInTheDocument();
  });

  it('keeps the visible word first in its name, and reads None chosen when empty', () => {
    render(<DietChoice dietTypes={[]} allergens={[]} onToggleDiet={vi.fn()} onToggleAllergen={vi.fn()} />);
    const edit = screen.getByRole('button', { name: 'Edit diets and allergies' });
    expect(edit).toHaveTextContent('Edit');
    expect(screen.getByText('None chosen')).toBeInTheDocument();
  });

  it('speaks Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = render(
      <DietChoice dietTypes={[]} allergens={[]} onToggleDiet={vi.fn()} onToggleAllergen={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Upravit dietu a alergeny' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe('MoreWishes', () => {
  it('folds the fields behind one row on a phone', async () => {
    setMobileViewport(true);
    const user = userEvent.setup();
    render(
      <MoreWishes summary="tastes, foods to avoid">
        <input aria-label="Tastes" />
      </MoreWishes>,
    );
    const row = screen.getByRole('button', { name: /more wishes/i });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Tastes')).not.toBeVisible();
    await user.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Tastes')).toBeVisible();
  });

  it('shows them open with no row on a desktop', () => {
    render(
      <MoreWishes summary="tastes">
        <input aria-label="Tastes" />
      </MoreWishes>,
    );
    expect(screen.queryByRole('button', { name: /more wishes/i })).toBeNull();
    expect(screen.getByLabelText('Tastes')).toBeVisible();
  });

  it('keeps a typed field when the window crosses the phone width', async () => {
    // One tree on both sides of 640px, so a rotate remounts nothing.
    const user = userEvent.setup();
    const { rerender } = render(
      <MoreWishes summary="tastes">
        <input aria-label="Tastes" />
      </MoreWishes>,
    );
    const field = screen.getByLabelText('Tastes');
    await user.type(field, 'spicy');
    setMobileViewport(true);
    rerender(
      <MoreWishes summary="tastes">
        <input aria-label="Tastes" />
      </MoreWishes>,
    );
    // The row appearing proves the width really flipped.
    expect(screen.getByRole('button', { name: /more wishes/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Tastes')).toBe(field);
    expect(field).toHaveValue('spicy');
  });
});
