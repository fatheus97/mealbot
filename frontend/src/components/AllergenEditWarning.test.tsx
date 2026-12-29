import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AllergenEditWarning, AllergenRecipeNote } from './AllergenEditWarning';
import type { AllergenWarning } from '../types';
import { DEFAULT_LOCALE, useLocaleStore } from '../store/useLocaleStore';
import ui from '../theme/ui.module.css';
import floating from './FloatingAlert.module.css';

const milk: AllergenWarning = {
  allergen: 'milk',
  label: 'Milk',
  ingredient: 'double cream',
  source: 'ingredient',
};

const gluten: AllergenWarning = {
  allergen: 'cereals_with_gluten',
  label: 'Cereals containing gluten',
  ingredient: 'Serve with bread on the side.',
  source: 'step',
};

const walnuts: AllergenWarning = {
  allergen: 'child',
  label: 'Not for a child this young',
  ingredient: 'walnuts',
  source: 'ingredient',
};

describe('food that is not for the age of the youngest child', () => {
  const forTheChild = 'Not for the youngest child who eats this:';

  it.each([
    ['after an edit', (w: AllergenWarning[]) => <AllergenEditWarning warnings={w} onDismiss={vi.fn()} />, /this recipe contains/i],
    ['over a saved recipe', (w: AllergenWarning[]) => <AllergenRecipeNote warnings={w} />, /someone in your household avoids/i],
  ])('is no allergy %s', (_, shown, ofAnAllergy) => {
    const { rerender } = render(shown([walnuts]));
    expect(screen.getByText(forTheChild)).toBeInTheDocument();
    expect(screen.getByText('walnuts')).toBeInTheDocument();
    expect(screen.queryByText(ofAnAllergy)).not.toBeInTheDocument();

    rerender(shown([milk, walnuts]));
    expect(screen.getByText(ofAnAllergy)).toHaveTextContent('Milk');
    expect(screen.getByText(forTheChild).nextElementSibling).toHaveTextContent(/^walnuts$/);

    rerender(shown([milk]));
    expect(screen.queryByText(forTheChild)).not.toBeInTheDocument();
  });
});

describe('AllergenEditWarning', () => {
  it('renders nothing when there are no warnings', () => {
    const { container } = render(
      <AllergenEditWarning warnings={[]} onDismiss={vi.fn()} />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('says an edit could not be checked when the plan lost its allergies', () => {
    // A shared plan whose diets and allergies are gone: no warnings would read
    // as "checked, all clear".
    const onDismiss = vi.fn();
    render(<AllergenEditWarning warnings={[]} unchecked onDismiss={onDismiss} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This edit was not checked for allergies.');
    expect(screen.getByRole('alert')).toHaveTextContent(/we saved your change/i);
  });

  it('names the allergen and the offending ingredient', () => {
    render(<AllergenEditWarning warnings={[milk]} onDismiss={vi.fn()} />);
    expect(screen.getByText(/this recipe contains Milk/i)).toBeInTheDocument();
    expect(screen.getByText('double cream')).toBeInTheDocument();
    expect(screen.queryByText(/may not have checked it for everybody/)).toBeNull();
  });

  it('says beside what it found that it did not check for everybody', () => {
    render(<AllergenEditWarning warnings={[milk]} unchecked onDismiss={vi.fn()} />);
    expect(screen.getByText(/this recipe contains Milk/i)).toBeInTheDocument();
    expect(screen.getByText(/may not have checked it for everybody/)).toBeInTheDocument();
  });

  it('says the change was saved anyway', () => {
    // The whole point of warn-don't-block: the user must not be left thinking
    // their edit was rejected.
    render(<AllergenEditWarning warnings={[milk]} onDismiss={vi.fn()} />);
    expect(screen.getByText(/we saved your change/i)).toBeInTheDocument();
  });

  it('reads in Czech for a Czech reader, the allergen names included', () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    try {
      render(<AllergenEditWarning warnings={[milk, gluten]} onDismiss={vi.fn()} />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Mléko, Lepek (obiloviny)');
      expect(alert).toHaveTextContent('V postupu: Serve with bread on the side.');
      expect(alert).not.toHaveTextContent(/Heads up|declared|In a step/);
      expect(screen.getByRole('button', { name: 'Zavřít upozornění' })).toBeInTheDocument();
    } finally {
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
    }
  });

  it('marks a step hit as coming from a step', () => {
    // "bread" in the method reads very differently from "bread" in the
    // ingredient list — the user needs to know where to look.
    render(<AllergenEditWarning warnings={[gluten]} onDismiss={vi.fn()} />);
    expect(screen.getByText(/In a step:/)).toBeInTheDocument();
  });

  it('de-duplicates the headline when one allergen trips twice', () => {
    const second: AllergenWarning = { ...milk, ingredient: 'butter' };
    render(
      <AllergenEditWarning warnings={[milk, second]} onDismiss={vi.fn()} />,
    );
    // "Milk, Milk" would look broken.
    expect(screen.getByText(/this recipe contains Milk \/ dairy\./i)).toBeInTheDocument();
    // ...but both offending ingredients are still listed.
    expect(screen.getByText('double cream')).toBeInTheDocument();
    expect(screen.getByText('butter')).toBeInTheDocument();
  });

  it('lists at most four offenders so the dismiss button stays reachable', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      ...milk,
      ingredient: `offender-${i}`,
    }));
    render(<AllergenEditWarning warnings={many} onDismiss={vi.fn()} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });

  it('is announced assertively', () => {
    // It appears after the save has already happened, so a polite region could
    // be missed entirely by a screen-reader user.
    render(<AllergenEditWarning warnings={[milk]} onDismiss={vi.fn()} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('calls onDismiss when the close button is clicked', async () => {
    const onDismiss = vi.fn();
    const user = userEvent.setup();
    render(<AllergenEditWarning warnings={[milk]} onDismiss={onDismiss} />);

    await user.click(screen.getByRole('button', { name: 'Dismiss warning' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('floats on the warning skin, so it cannot shift content', () => {
    // .claude/rules/frontend.md: a banner rendered IN flow above the editor
    // pushes the control the user is reaching for out from under the cursor.
    // FloatingAlert.test.tsx reads the rule that floats it.
    render(<AllergenEditWarning warnings={[milk]} onDismiss={vi.fn()} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass(floating.alert);
    expect(alert).toHaveClass(ui.bannerWarn);
  });
});
