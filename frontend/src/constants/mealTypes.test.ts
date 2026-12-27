import { describe, it, expect } from 'vitest';
import { mealTypeLabel, toMealType } from './mealTypes';

describe('toMealType', () => {
  it('keeps an enum value and falls back to a main course', () => {
    expect(toMealType('soup')).toBe('soup');
    expect(toMealType('dinner')).toBe('dinner');
    expect(toMealType('mystery_meal')).toBe('main_course');
  });
});

describe('mealTypeLabel', () => {
  it('prefers a non-blank server-provided label', () => {
    expect(mealTypeLabel('soup', 'Polévka')).toBe('Polévka');
  });

  it('falls through a blank/whitespace server label to the enum label', () => {
    expect(mealTypeLabel('soup', '   ')).toBe('Soup');
    expect(mealTypeLabel('soup', '')).toBe('Soup');
    expect(mealTypeLabel('soup', null)).toBe('Soup');
    expect(mealTypeLabel('soup', undefined)).toBe('Soup');
  });

  it('maps known enum values to their English label', () => {
    expect(mealTypeLabel('main_course')).toBe('Main course');
    expect(mealTypeLabel('sweet_breakfast')).toBe('Sweet breakfast');
    expect(mealTypeLabel('breakfast')).toBe('Breakfast');
  });

  it('titlecases an unknown value as a last resort', () => {
    expect(mealTypeLabel('mystery_meal')).toBe('Mystery Meal');
  });
});
