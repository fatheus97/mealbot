import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { DietChoice, MoreWishes, Stepper, SwitchRow } from './NewFormParts';
import { DEFAULT_PREFERENCES, usePreferencesStore } from '../store/usePreferencesStore';
import { FIELD_LIMITS } from '../constants/fieldLimits';
import type { DietaryProfile } from '../types';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { setMobileViewport } from '../test/media';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import newForm from './NewForm.module.css';

// jsdom applies no module CSS, so a rule is read from the sheet itself.
const sheet = readFileSync(resolve(process.cwd(), 'src/components/NewForm.module.css'), 'utf8');
const moduleRule = (selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? '' : sheet.slice(at, sheet.indexOf('}', at));
};

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
});

function Counted({ start = 3, onChange }: { start?: number; onChange?: (n: number) => void }) {
  const [value, setValue] = useState(start);
  return (
    <Stepper
      label="People"
      value={value}
      min={1}
      max={5}
      onChange={(n) => {
        setValue(n);
        onChange?.(n);
      }}
      fewerLabel="Fewer people"
      moreLabel="More people"
    />
  );
}

describe('DietChoice, for someone alone whose saved profile does not apply', () => {
  const saved = (over: Partial<DietaryProfile> = {}): DietaryProfile => ({
    diet_types: [],
    allergens: [],
    avoid_ingredients: [],
    updated_at: '2026-12-01T10:00:00Z',
    ...over,
  });
  const NOTE = /only the diets and allergies chosen here count, not your saved ones/;
  const add = () => screen.getByRole('button', { name: 'Add the saved ones' });

  function Choice({ profile }: { profile: DietaryProfile | null }) {
    const s = usePreferencesStore();
    return (
      <DietChoice
        dietTypes={s.dietTypes}
        allergens={s.allergens}
        onToggleDiet={s.toggleDietType}
        onToggleAllergen={s.toggleAllergen}
        traces={s.avoidTraces}
        onTraces={s.setAvoidTraces}
        unused={profile}
      />
    );
  }

  beforeEach(() => usePreferencesStore.setState({ ...DEFAULT_PREFERENCES }));

  it('says so and fills nothing until asked, then adds what is missing and keeps what was chosen', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ dietTypes: ['vegan'], allergens: ['milk'], avoidIngredients: 'olives' });
    render(
      <Choice
        profile={saved({ diet_types: ['vegan', 'halal'], allergens: ['milk', 'eggs'], avoid_ingredients: ['kiwi'] })}
      />,
    );
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(usePreferencesStore.getState()).toMatchObject({ dietTypes: ['vegan'], allergens: ['milk'], avoidIngredients: 'olives' });

    await user.click(add());
    expect(usePreferencesStore.getState()).toMatchObject({
      dietTypes: ['vegan', 'halal'],
      allergens: ['milk', 'eggs'],
      avoidIngredients: 'olives, kiwi',
    });

    // Nothing left to add: the button says so without dropping the focus, and
    // another tap takes nothing back out (the chips are toggles underneath).
    expect(add()).toHaveAttribute('aria-disabled', 'true');
    expect(add()).toHaveFocus();
    await user.click(add());
    expect(usePreferencesStore.getState().allergens).toEqual(['milk', 'eggs']);
  });

  it('adds saved traces to an allergy already chosen', async () => {
    usePreferencesStore.setState({ allergens: ['milk'] });
    render(<Choice profile={saved({ allergens: ['milk'], traces: ['milk'] })} />);
    expect(add()).toHaveAttribute('aria-disabled', 'false');
    await userEvent.click(add());
    expect(usePreferencesStore.getState()).toMatchObject({ allergens: ['milk'], avoidTraces: true });
    expect(add()).toHaveAttribute('aria-disabled', 'true');
    // Said beside the allergy with the chips closed.
    expect(screen.getByText('Milk / dairy, traces too')).toBeInTheDocument();
  });

  it('counts an avoid list alone: an allergy outside the 14 is typed there', () => {
    render(<Choice profile={saved({ avoid_ingredients: ['kiwi'] })} />);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it.each([
    ['no saved profile', null],
    ['an empty one', saved()],
    ['one whose values the app no longer knows', saved({ diet_types: ['fruitarian'] })],
  ])('says nothing for %s', (_, profile) => {
    render(<Choice profile={profile} />);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add the saved ones' })).toBeNull();
  });

  it('stops at the avoid list\'s own limit, and says there is more to add', async () => {
    usePreferencesStore.setState({
      avoidIngredients: Array.from({ length: FIELD_LIMITS.avoidIngredients - 1 }, (_, i) => `food ${i}`).join(', '),
    });
    render(<Choice profile={saved({ avoid_ingredients: ['kiwi', 'mango'] })} />);
    await userEvent.click(add());
    expect(usePreferencesStore.getState().avoidIngredients.split(', ')).toHaveLength(FIELD_LIMITS.avoidIngredients);
    expect(add()).toHaveAttribute('aria-disabled', 'false');
  });

  it('is all in Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = render(<Choice profile={saved({ allergens: ['eggs'] })} />);
    expect(screen.getByRole('button', { name: 'Přidat uložené' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe('Stepper', () => {
  it('steps by one and stops at the bounds', async () => {
    const user = userEvent.setup();
    render(<Counted />);
    const field = screen.getByLabelText('People');
    const fewer = screen.getByRole('button', { name: 'Fewer people' });
    const more = screen.getByRole('button', { name: 'More people' });

    // Each press checked on its own, so a step of two cannot hide in a bound.
    await user.click(more);
    expect(field).toHaveValue(4);
    await user.click(more);
    expect(field).toHaveValue(5);
    expect(more).toHaveAttribute('aria-disabled', 'true');
    await user.click(more);
    expect(field).toHaveValue(5);

    await user.click(fewer);
    expect(field).toHaveValue(4);
    expect(more).toHaveAttribute('aria-disabled', 'false');
    await user.click(fewer);
    await user.click(fewer);
    await user.click(fewer);
    expect(field).toHaveValue(1);
    expect(fewer).toHaveAttribute('aria-disabled', 'true');
    await user.click(fewer);
    expect(field).toHaveValue(1);
  });

  it('keeps the keyboard focus on the button that reaches a bound', async () => {
    const user = userEvent.setup();
    render(<Counted start={4} />);
    const more = screen.getByRole('button', { name: 'More people' });
    more.focus();
    await user.keyboard(' ');
    expect(screen.getByLabelText('People')).toHaveValue(5);
    // Still a live, focusable button: the attribute disabled would have
    // dropped the focus to <body>.
    expect(more).toBeEnabled();
    expect(more).toHaveFocus();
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
    // The note explains the switch, so it is read with it.
    expect(toggle).toHaveAccessibleDescription('No shopping');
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
        traces={false}
        onTraces={vi.fn()}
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

  it('keeps the screening disclaimer on screen while the chips are closed', async () => {
    const user = userEvent.setup();
    render(<Diets />);
    // One copy only: the selector inside the panel leaves it to DietChoice.
    expect(screen.getByText(/not a guarantee/i)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Edit diets and allergies' }));
    expect(screen.getByText(/not a guarantee/i)).toBeVisible();
  });

  it('keeps the sulphite caveat on screen while the chips are closed', async () => {
    const user = userEvent.setup();
    render(
      <DietChoice dietTypes={[]} allergens={['sulphites']} onToggleDiet={vi.fn()} onToggleAllergen={vi.fn()} traces={false} onTraces={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'About sulphite screening' })).toBeVisible();
    // Open, the chip carries it, and only once.
    await user.click(screen.getByRole('button', { name: 'Edit diets and allergies' }));
    expect(screen.getAllByRole('button', { name: 'About sulphite screening' })).toHaveLength(1);
  });

  it('holds the summary to one line while the chips are open', async () => {
    const user = userEvent.setup();
    render(<Diets />);
    const summary = screen.getByText('Peanuts', { selector: 'span' });
    expect(summary).not.toHaveClass(newForm.oneLine);
    await user.click(screen.getByRole('button', { name: 'Edit diets and allergies' }));
    expect(summary).toHaveClass(newForm.oneLine);
    expect(moduleRule('.oneLine')).toMatch(/white-space: nowrap/);
  });

  it('keeps the visible word first in its name, and reads None chosen when empty', () => {
    render(<DietChoice dietTypes={[]} allergens={[]} onToggleDiet={vi.fn()} onToggleAllergen={vi.fn()} traces={false} onTraces={vi.fn()} />);
    const edit = screen.getByRole('button', { name: 'Edit diets and allergies' });
    expect(edit).toHaveTextContent('Edit');
    expect(screen.getByText('None chosen')).toBeInTheDocument();
  });

  it('speaks Czech', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { container } = render(
      <DietChoice dietTypes={[]} allergens={[]} onToggleDiet={vi.fn()} onToggleAllergen={vi.fn()} traces={false} onTraces={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Upravit dietu a alergeny' })).toBeInTheDocument();
    expect(untranslatedEnglishIn(container)).toEqual([]);
  });
});

describe('switch in High Contrast', () => {
  it('draws the thumb with a border, which forced colours keep', () => {
    // Forced colours paint every background as the page colour, so a thumb
    // drawn with background alone would vanish there.
    expect(moduleRule('.switch::before')).toMatch(/border: 1px solid transparent/);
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
    const row = screen.getByRole('button', { name: /anything else/i });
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
    expect(screen.queryByRole('button', { name: /anything else/i })).toBeNull();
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
    expect(screen.getByRole('button', { name: /anything else/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Tastes')).toBe(field);
    expect(field).toHaveValue('spicy');
  });
});
