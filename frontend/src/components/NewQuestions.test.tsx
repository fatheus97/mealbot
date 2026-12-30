import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NewQuestions } from './NewQuestions';
import { DEFAULT_LOCALE, useLocaleStore } from '../store/useLocaleStore';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import type { UserProfile } from '../types';
import { NO_QUICK, QUESTIONS_VERSION, questionsFor } from '../utils/tastes';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ userId: 1 }) }));
let restockDue = false;
vi.mock('../api', () => ({
  fetchUserProfile: vi.fn(),
  updateUserProfile: vi.fn(),
  fetchRestockStatus: vi.fn(() => Promise.resolve({ due: restockDue, days_since_write: 20 })),
}));
import { fetchUserProfile, updateUserProfile } from '../api';

const fetchProfile = vi.mocked(fetchUserProfile);
const update = vi.mocked(updateUserProfile);
const NONE = { breakfasts: [], lunches: [], dinners: [], likes: [] };

/** The server's half: what is saved is what the next read answers. */
function open(profile: Partial<UserProfile>) {
  let saved = { id: 1, tastes: null, questions_seen: 0, ...profile } as UserProfile;
  fetchProfile.mockImplementation(() => Promise.resolve(saved));
  update.mockImplementation((data) => {
    saved = { ...saved, ...data };
    return Promise.resolve(saved);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<NewQuestions />, { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> });
}
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  restockDue = false;
  useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false });
});

describe('NewQuestions', () => {
  it('asks somebody who signed up before the questions, cuisines first, and saves the answers', async () => {
    open({});
    const user = userEvent.setup();
    await screen.findByRole('dialog', { name: 'Your taste' });
    expect(screen.getByRole('heading', { name: 'Which cuisines do you like?' })).toHaveFocus();
    expect(screen.getByText(/^We didn't ask you this when you signed up/)).toBeInTheDocument();
    await user.click(button('Italian'));
    await user.click(button('lighter meals'));
    await user.click(button('Next'));
    expect(screen.queryByText(/^We didn't ask you this/)).not.toBeInTheDocument();
    await user.click(button('Next'));
    await user.click(button('Next'));
    await user.click(button('Next'));
    await user.click(button('Done'));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(update).toHaveBeenCalledExactlyOnceWith({
      tastes: { ...NONE, likes: ['Italian', 'lighter meals'], quick: { ...NO_QUICK, breakfasts: [1, 2, 3, 4, 5] } },
      questions_seen: QUESTIONS_VERSION,
    });
  });

  it.each([
    ['the cross', () => userEvent.click(button('Close'))],
    ['Skip', () => userEvent.click(button('Skip the questions'))],
    ['Escape', () => userEvent.keyboard('{Escape}')],
  ])('goes away for good with %s', async (_, close) => {
    const first = open({});
    await screen.findByRole('dialog');
    await close();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith({ questions_seen: QUESTIONS_VERSION }));
    first.unmount();

    open({ questions_seen: QUESTIONS_VERSION });
    await act(async () => {});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closed halfway, keeps what was picked', async () => {
    open({});
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Italian' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(update).toHaveBeenCalledExactlyOnceWith({ tastes: { ...NONE, likes: ['Italian'], quick: null }, questions_seen: QUESTIONS_VERSION });
  });

  it('asks only what has no answer yet, and keeps the others', async () => {
    const quick = { ...NO_QUICK, dinners: [1] };
    open({ tastes: { breakfasts: ['porridge'], lunches: ['soup'], dinners: ['curry'], likes: [], quick } });
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Which cuisines do you like?' });
    expect(screen.queryByText(/^Your taste, 1 of/)).not.toBeInTheDocument();
    await user.click(button('Greek'));
    await user.click(button('Done'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toEqual({
      tastes: { breakfasts: ['porridge'], lunches: ['soup'], dinners: ['curry'], likes: ['Greek'], quick },
      questions_seen: QUESTIONS_VERSION,
    });
  });

  it('asks everybody who knows the first questions when a meal should be quick', async () => {
    const tastes = { ...NONE, likes: ['Greek'], quick: null };
    open({ questions_seen: 1, tastes });
    const user = userEvent.setup();
    expect(await screen.findByRole('heading', { name: 'When should a meal be quick?' })).toHaveFocus();
    expect(screen.getByText(/^On the days you mark, Mealbot plans a breakfast of up to 15 minutes/)).toBeInTheDocument();
    const days = (meal: RegExp) => within(screen.getByRole('group', { name: meal })).getAllByRole('button');
    const on = (meal: RegExp) => days(meal).filter((d) => d.getAttribute('aria-pressed') === 'true').map((d) => d.getAttribute('aria-label'));
    // Monday first in English too: working days and the weekend stay together.
    expect(days(/^Breakfast/).map((d) => d.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(on(/^Breakfast/)).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
    expect([...on(/^Lunch/), ...on(/^Dinner/)]).toEqual([]);
    await user.click(days(/^Dinner/)[6]);
    await user.click(days(/^Dinner/)[0]);
    await user.click(days(/^Breakfast/)[4]);
    await user.click(button('Done'));
    await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith({
      tastes: { ...tastes, quick: { breakfasts: [1, 2, 3, 4], lunches: [], dinners: [1, 7] } }, questions_seen: QUESTIONS_VERSION,
    }));
  });

  it('does not take the days it suggests for an answer when they skip', async () => {
    open({ questions_seen: 1 });
    await userEvent.click(await screen.findByRole('button', { name: 'Skip the questions' }));
    await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith({ questions_seen: QUESTIONS_VERSION }));
  });

  it('waits while the question about an old fridge is open', async () => {
    restockDue = true;
    open({});
    await waitFor(() => expect(fetchProfile).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leaves no English behind in Czech', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    open({});
    await screen.findByRole('heading', { name: 'Jaké kuchyně vám chutnají?' });
    expect(button('lehčí jídla')).toBeInTheDocument();
    expect(untranslatedEnglishIn(document.body)).toEqual([]);
  });
});

describe('questionsFor', () => {
  it('asks nothing when the server does not say what was seen', () => {
    expect(questionsFor({ tastes: null })).toEqual([]);
  });
});
