import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as AuthCtx from '../contexts/AuthContext';
import { MissingIngredients } from './MissingIngredients';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { ConflictError, PaywallError } from '../utils/httpError';
import type { MissingIngredientAnswer, MissingIngredientResponse, PlannedMeal } from '../types';

const RECIPE: PlannedMeal = {
  name: 'Kari',
  meal_type: 'hot_dinner',
  ingredients: [
    { name: 'sůl', quantity_grams: 1, is_spice: true },
    { name: 'limetka', quantity_grams: 65, canonical_name: 'lime' },
    { name: 'rýže', quantity_grams: 200 },
  ],
  steps: ['Uvař'],
};
const LEMON: PlannedMeal = {
  ...RECIPE,
  ingredients: [RECIPE.ingredients[0], { name: 'citron', quantity_grams: 100, canonical_name: 'lemon' }, RECIPE.ingredients[2]],
};
const answer = (over: Partial<MissingIngredientAnswer> = {}): MissingIngredientAnswer => ({
  missing: 'limetka', have_grams: null, solution: 'replace', use: 'citron', use_grams: 100, at_home: true,
  on_fridge_list: false, note: 'Dej o něco méně.', ...over,
});
const response = (over: Partial<MissingIngredientResponse> = {}): MissingIngredientResponse => ({
  answers: [answer()], recipe: LEMON, also_added: [], makes_less: false, suggestion_id: 9, ...over,
});

function open(props: Partial<React.ComponentProps<typeof MissingIngredients>> = {}) {
  const ask = vi.fn().mockResolvedValue(response());
  const take = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MissingIngredients ingredients={RECIPE.ingredients} ask={ask} take={take} onClose={onClose} {...props} />
    </QueryClientProvider>,
  );
  return { ask, take, onClose, user: userEvent.setup() };
}

const button = (name: string) => screen.getByRole('button', { name });
// Its label ends with how much the recipe needs.
const box = (food: string) => screen.getByRole('checkbox', { name: new RegExp(`^${food}( |$)`) });
const amount = (food: string) => screen.getByRole('textbox', { name: new RegExp(`^How much you have \\(optional\\): ${food}`) });

async function askAbout(user: ReturnType<typeof userEvent.setup>, ...foods: string[]) {
  for (const food of foods) await user.click(box(food));
  await user.click(button('What can I do?'));
}

beforeEach(() => {
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
  vi.spyOn(AuthCtx, 'useShowPieces').mockReturnValue(true);
});

describe('MissingIngredients', () => {
  it('asks about what was ticked, spices last in the list, and nothing before a tick', async () => {
    const { ask, user } = open();
    expect(screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent)).toEqual(
      ['limetka 1 pcs', 'rýže 200 g', 'sůl '],
    );
    expect(button('What can I do?')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('What can I do?'));
    expect(ask).not.toHaveBeenCalled();

    await user.click(box('rýže'));
    await user.click(box('rýže')); // it was there after all
    await askAbout(user, 'limetka', 'sůl');
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0]).toEqual([{ missing: ['limetka', 'sůl'], have: {}, pieces: {} }]);
  });

  it('takes how much there is of a food there is some of, in grams or in pieces', async () => {
    const carrots = [
      { name: 'mrkev', quantity_grams: 420, canonical_name: 'carrot' },
      { name: 'rýže', quantity_grams: 200 },
      { name: 'sůl', quantity_grams: 1, is_spice: true },
    ];
    const { ask, user } = open({ ingredients: carrots });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    for (const food of ['mrkev', 'rýže', 'sůl']) await user.click(box(food));
    // A spice has no real weight, so there is nothing to have less of.
    expect(screen.getAllByRole('textbox')).toHaveLength(2);

    const pieces = Number(/mrkev (\d+) pcs/.exec(box('mrkev').closest('label')?.textContent ?? '')?.[1]);
    expect(pieces).toBeGreaterThan(3);
    await user.type(amount('mrkev'), '2,5x');
    expect(amount('mrkev')).toHaveValue('2,5'); // a Czech keypad has a comma
    await user.type(amount('rýže'), '50');
    // A screen reader hears the unit that has no picker of its own.
    expect(amount('rýže')).toHaveAccessibleName('How much you have (optional): rýže, g');
    await user.click(button('What can I do?'));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0][0]).toEqual({
      missing: ['mrkev', 'rýže', 'sůl'],
      have: { mrkev: Math.round((420 / pieces) * 2.5), rýže: 50 }, // whole grams
      pieces: { mrkev: 2.5 },
    });
  });

  it('switches pieces to grams, and asks nothing about a food there is enough of', async () => {
    const { ask, user } = open();
    await user.click(box('limetka'));
    await user.type(amount('limetka'), '1');
    expect(amount('limetka')).toHaveAccessibleDescription("That's enough for the recipe, so it isn't missing.");
    expect(button('What can I do?')).toHaveAttribute('aria-disabled', 'true');
    await user.click(button('What can I do?'));
    expect(ask).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Unit: limetka' }), 'g');
    await user.clear(amount('limetka'));
    await user.type(amount('limetka'), '30');
    await user.click(button('What can I do?'));
    await waitFor(() => expect(ask.mock.calls[0]).toEqual([{ missing: ['limetka'], have: { limetka: 30 }, pieces: {} }]));
  });

  it('starts in grams when amounts are shown in grams, and still takes pieces', async () => {
    vi.spyOn(AuthCtx, 'useShowPieces').mockReturnValue(false);
    const { ask, user } = open();
    await user.click(box('limetka'));
    const unit = screen.getByRole('combobox', { name: 'Unit: limetka' });
    expect(unit).toHaveValue('g');
    await user.selectOptions(unit, 'ks');
    await user.type(amount('limetka'), '0.5');
    await user.click(button('What can I do?'));
    await waitFor(() => expect(ask.mock.calls[0]).toEqual([{ missing: ['limetka'], have: { limetka: 33 }, pieces: { limetka: 0.5 } }]));
  });

  it('sends no amount of a food that was unticked, or of none', async () => {
    const { ask, user } = open();
    await user.click(box('rýže'));
    await user.type(amount('rýže'), '50');
    await user.click(box('rýže'));
    await user.click(box('limetka'));
    await user.type(amount('limetka'), '0');
    await user.click(button('What can I do?'));
    await waitFor(() => expect(ask.mock.calls[0]).toEqual([{ missing: ['limetka'], have: {}, pieces: {} }]));
  });

  it('takes no amount of a food too light to weigh, and still asks about it', async () => {
    const { ask, user } = open({ ingredients: [{ name: 'šafrán', quantity_grams: 0.3 }] });
    await user.click(box('šafrán'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(button('What can I do?'));
    await waitFor(() => expect(ask.mock.calls[0]).toEqual([{ missing: ['šafrán'], have: {}, pieces: {} }]));
  });

  it('says that the whole recipe got smaller', async () => {
    const { user } = open({ ask: vi.fn().mockResolvedValue(response({ makes_less: true })) });
    await askAbout(user, 'rýže');
    expect(await screen.findByText(/so it makes less/)).toBeInTheDocument();
  });

  it.each([
    [{ solution: 'replace' as const }, 'For the rest: citron, 1 pcs'],
    [{ solution: 'leave_out' as const, use: null, use_grams: null }, 'What you have will do'],
  ])('says what to do about the rest of a food (%o)', async (over, said) => {
    const { user } = open({
      ask: vi.fn().mockResolvedValue(response({
        answers: [answer({ missing: 'rýže', have_grams: 50, on_fridge_list: true, ...over })],
      })),
    });
    await askAbout(user, 'rýže');
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.getByText('rýže, you have 50 g')).toBeInTheDocument();
    expect(screen.getByText(/still has more of it/)).toBeInTheDocument();
  });

  it('says that what there is will not do', async () => {
    const { user } = open({
      ask: vi.fn().mockResolvedValue(response({
        answers: [answer({ missing: 'rýže', have_grams: 5, solution: 'needed', use: null, use_grams: null })],
        recipe: null, suggestion_id: null,
      })),
    });
    await askAbout(user, 'rýže');
    expect(await screen.findByRole('dialog', { name: "That won't be enough" })).toBeInTheDocument();
    expect(screen.getByText('The dish needs more of it')).toBeInTheDocument();
  });

  it('shows what to use and how much, and changes the recipe only when told to', async () => {
    const { take, onClose, user } = open();
    await askAbout(user, 'limetka');

    expect(await screen.findByText('Instead: citron, 1 pcs')).toBeInTheDocument();
    expect(screen.getByText('You have it')).toBeInTheDocument();
    expect(screen.getByText('Dej o něco méně.')).toBeInTheDocument();
    expect(take).not.toHaveBeenCalled();

    await user.click(button('Change the recipe'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(take.mock.calls[0][0]).toMatchObject({ recipe: LEMON, suggestion_id: 9 });
  });

  it('leaves the recipe alone when told to keep it', async () => {
    const { take, onClose, user } = open();
    await askAbout(user, 'limetka');
    await user.click(await screen.findByRole('button', { name: 'Leave it as it is' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(take).not.toHaveBeenCalled();
  });

  it('says what to check: not at home, still on the fridge list, and what else the recipe needs', async () => {
    const { user } = open({
      starred: true,
      feedsLeftovers: true,
      ask: vi.fn().mockResolvedValue(response({
        answers: [answer({ at_home: false, on_fridge_list: true }), answer({ missing: 'sůl', solution: 'leave_out', use: null, use_grams: null, note: '' })],
        also_added: ['mouka', 'máslo'],
      })),
    });
    await askAbout(user, 'limetka', 'sůl');
    expect(await screen.findByText(/don't show enough of it/)).toBeInTheDocument();
    expect(screen.queryByText('You have it')).toBeNull();
    expect(screen.getByText(/Your fridge list still has it/)).toBeInTheDocument();
    expect(screen.getByText('Just leave it out')).toBeInTheDocument();
    expect(screen.getByText('The recipe also needs: mouka and máslo.')).toBeInTheDocument();
    expect(screen.getByText(/in your cookbook.*leftovers planned from this meal/)).toBeInTheDocument();
  });

  it('offers no change when the dish needs the food, and goes back to the list', async () => {
    const { take, user } = open({
      ask: vi.fn().mockResolvedValue(response({
        answers: [answer({ missing: 'rýže', solution: 'needed', use: null, use_grams: null, note: '' })], recipe: null, suggestion_id: null,
      })),
    });
    await askAbout(user, 'rýže');
    expect(await screen.findByText("It won't work without it")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change the recipe' })).toBeNull();
    await user.click(button('Choose again'));
    expect(box('rýže')).toBeChecked();
    expect(take).not.toHaveBeenCalled();
  });

  it('can be left while the answer is on its way', async () => {
    const { onClose, user } = open({ ask: vi.fn(() => new Promise<never>(() => {})) });
    await askAbout(user, 'limetka');
    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
    // Still the one with the focus: disabled, it would drop it out of the dialog.
    expect(button('Looking…')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Looking…')).toHaveFocus();
    await user.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says why there is no answer, and steps aside for the paywall', async () => {
    const ask = vi.fn().mockRejectedValueOnce(new Error('No luck.')).mockRejectedValueOnce(new PaywallError());
    const { onClose, user } = open({ ask });
    await askAbout(user, 'limetka');
    expect(await screen.findByText('No luck.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await user.click(button('What can I do?'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('stays open, saying so, when the recipe changed in the meantime', async () => {
    const { onClose, user } = open({ take: vi.fn().mockRejectedValue(new ConflictError('changed')) });
    await askAbout(user, 'limetka');
    await user.click(await screen.findByRole('button', { name: 'Change the recipe' }));
    expect(await screen.findByText(/This meal or its plan has changed in the meantime/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('is all Czech in Czech', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const { user } = open({ ask: vi.fn().mockResolvedValue(response({ also_added: ['mouka', 'máslo'] })) });
    const dialog = screen.getByRole('dialog');
    expect(untranslatedEnglishIn(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole('checkbox', { name: /^limetka/ }));
    await user.click(button('Jak si poradit?'));
    expect(await screen.findByText('Místo toho: citron, 1 ks')).toBeInTheDocument();
    expect(screen.getByText('Do receptu přibude i: mouka a máslo.')).toBeInTheDocument();
    expect(untranslatedEnglishIn(dialog)).toEqual([]);
  });
});
