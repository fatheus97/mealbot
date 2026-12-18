import { describe, it, expect } from 'vitest';
import { mealTypeLabel, toMealType } from './mealTypes';

describe('toMealType', () => {
  it('keeps an enum value, maps legacy ones as the server does, and falls back to a main course', () => {
    expect(toMealType('soup')).toBe('soup');
    expect(toMealType('snack')).toBe('snack');
    expect(toMealType('breakfast')).toBe('savory_breakfast');
    expect(toMealType('lunch')).toBe('light_lunch');
    expect(toMealType('dinner')).toBe('hot_dinner');
    expect(toMealType('mystery_meal')).toBe('main_course');
    // An inherited property is not a legacy value.
    expect(toMealType('constructor')).toBe('main_course');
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
  });

  it('maps legacy breakfast/lunch/dinner values', () => {
    expect(mealTypeLabel('breakfast')).toBe('Breakfast');
    expect(mealTypeLabel('lunch')).toBe('Lunch');
    expect(mealTypeLabel('dinner')).toBe('Dinner');
  });

  it('titlecases an unknown value as a last resort', () => {
    expect(mealTypeLabel('mystery_meal')).toBe('Mystery Meal');
  });
});
