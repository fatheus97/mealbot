import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MealEditor } from './MealEditor';
import { useLocaleStore, DEFAULT_LOCALE } from '../../store/useLocaleStore';
import { untranslatedEnglishIn } from '../../test/i18nAssertions';
import type { PlannedMeal } from '../../types';

function sampleMeal(): PlannedMeal {
  return {
    name: 'Tomato Soup',
    meal_type: 'soup',
    meal_type_label: 'Soup',
    ingredients: [
      { name: 'tomato', quantity_grams: 300, is_spice: false },
      { name: 'salt', quantity_grams: 5, is_spice: true },
    ],
    steps: ['Chop', 'Simmer'],
    total_time_minutes: 30,
  };
}

function renderEditor(overrides: Partial<PlannedMeal> = {}) {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  render(
    <MealEditor
      meal={{ ...sampleMeal(), ...overrides }}
      onSave={onSave}
      onCancel={onCancel}
    />,
  );
  return { onSave, onCancel };
}

describe('MealEditor English keys', () => {
  it('keeps the model\'s English keys on an unchanged name and drops them on a renamed one', async () => {
    // The server's _keep_english_keys rule, for a Cook Now recipe the server
    // never re-keys: cook-mode lines and pieces read these keys.
    const user = userEvent.setup();
    const { onSave } = renderEditor({
      ingredients: [
        { name: 'kuřecí prsa', quantity_grams: 300, is_spice: false, name_en: 'chicken breast' },
        { name: 'voda', quantity_grams: 500, is_spice: false, name_en: 'water' },
        { name: 'vejce', quantity_grams: 120, is_spice: false, name_en: 'egg', canonical_name: 'egg' },
      ],
    });
    const water = screen.getByLabelText('Ingredient 2 name');
    await user.clear(water);
    await user.type(water, 'mléko');
    await user.click(screen.getByRole('button', { name: /save/i }));
    expect(onSave.mock.calls[0][0].ingredients).toEqual([
      { name: 'kuřecí prsa', quantity_grams: 300, is_spice: false, name_en: 'chicken breast' },
      { name: 'mléko', quantity_grams: 500, is_spice: false },
      { name: 'vejce', quantity_grams: 120, is_spice: false, name_en: 'egg', canonical_name: 'egg' },
    ]);
  });
});

it('keeps the tins of an unchanged ingredient', async () => {
  const tin = { grams: 240, total_grams: 400 };
  const beans = { name: 'fazole v nálevu', quantity_grams: 480, is_spice: false, tin };
  const { onSave } = renderEditor({ ingredients: [beans] });
  await userEvent.click(screen.getByRole('button', { name: /save/i }));
  expect(onSave.mock.calls[0][0].ingredients).toEqual([beans]);
});

describe('MealEditor', () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  });

  it('leaves no untranslated English when switched to Czech', () => {
    // Asks the exact question against the dictionaries rather than regexing for
    // text that "looks English" — most Czech is ASCII, so a character class
    // cannot tell them apart. Only sees what is RENDERED; conditional branches
    // need driving open first (see test/i18nAssertions.ts).
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // The overrides matter: the default fixture carries an ENGLISH
    // meal_type_label ("Soup"), and the component correctly prefers the
    // server's label over the dictionary — the model writes it in the plan's
    // language, so in production a Czech user's label is Czech. Passing
    // an English one here would make the assertion fail on test data rather
    // than on a missing translation.
    renderEditor({ name: 'Rajská polévka', meal_type_label: 'Polévka' });
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });

  it('prefills the fields from the meal', () => {
    renderEditor();
    expect((screen.getByLabelText('Meal name') as HTMLInputElement).value).toBe('Tomato Soup');
    expect((screen.getByLabelText('Ingredient 1 name') as HTMLInputElement).value).toBe('tomato');
    expect((screen.getByLabelText('Ingredient 2 name') as HTMLInputElement).value).toBe('salt');
    expect((screen.getByLabelText('Step 1') as HTMLTextAreaElement).value).toBe('Chop');
  });

  it('saves edited content and preserves meal_type/meal_type_label', async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();

    const nameInput = screen.getByLabelText('Meal name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Roasted Tomato Soup');
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as PlannedMeal;
    expect(saved.name).toBe('Roasted Tomato Soup');
    // Not editable — carried through untouched.
    expect(saved.meal_type).toBe('soup');
    expect(saved.meal_type_label).toBe('Soup');
    expect(saved.total_time_minutes).toBe(30);
    expect(saved.ingredients).toHaveLength(2);
  });

  it('adds a filled ingredient into the saved payload', async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();

    await user.click(screen.getByRole('button', { name: /add ingredient/i }));
    await user.type(screen.getByLabelText('Ingredient 3 name'), 'basil');
    await user.clear(screen.getByLabelText('Ingredient 3 grams'));
    await user.type(screen.getByLabelText('Ingredient 3 grams'), '10');
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    const saved = onSave.mock.calls[0][0] as PlannedMeal;
    expect(saved.ingredients.map((i) => i.name)).toEqual(['tomato', 'salt', 'basil']);
  });

  it('drops empty ingredient rows on save', async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();

    // Add a row but leave it blank — it must not reach the payload.
    await user.click(screen.getByRole('button', { name: /add ingredient/i }));
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    const saved = onSave.mock.calls[0][0] as PlannedMeal;
    expect(saved.ingredients).toHaveLength(2);
  });

  it('removes an ingredient', async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();

    await user.click(screen.getByRole('button', { name: /remove ingredient 1/i }));
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    const saved = onSave.mock.calls[0][0] as PlannedMeal;
    expect(saved.ingredients.map((i) => i.name)).toEqual(['salt']);
  });

  it('removes a step', async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();

    await user.click(screen.getByRole('button', { name: /remove step 1/i }));
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    const saved = onSave.mock.calls[0][0] as PlannedMeal;
    expect(saved.steps).toEqual(['Simmer']);
  });

  it('disables Save when the name is blank', async () => {
    const user = userEvent.setup();
    renderEditor();

    await user.clear(screen.getByLabelText('Meal name'));
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
  });

  it('blocks Save with a message when an ingredient has no positive amount', async () => {
    const user = userEvent.setup();
    renderEditor();

    const grams = screen.getByLabelText('Ingredient 1 grams');
    await user.clear(grams);
    await user.type(grams, '0');

    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/positive amount/i);
  });

  it('clears total time to null when emptied', async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();

    await user.clear(screen.getByLabelText('Total time in minutes'));
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    const saved = onSave.mock.calls[0][0] as PlannedMeal;
    expect(saved.total_time_minutes).toBeNull();
  });

  it('calls onCancel without saving', async () => {
    const user = userEvent.setup();
    const { onSave, onCancel } = renderEditor();

    await user.click(screen.getByRole('button', { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });
});
