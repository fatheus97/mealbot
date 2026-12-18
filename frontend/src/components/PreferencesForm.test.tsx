import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { PreferencesForm } from './PreferencesForm';
import type { PreferencesFormValues } from './PreferencesForm';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';

vi.mock('../api.ts', () => ({
  authFetch: vi.fn(),
}));

import { authFetch } from '../api.ts';
const mockedAuthFetch = authFetch as ReturnType<typeof vi.fn>;

const defaultValues: PreferencesFormValues = {
  country: '',
  language: 'English',
  variability: 'traditional',
  measurement_system: 'metric',
  include_spices: true,
  show_pieces: false,
  show_nutrition: false,
  track_snacks: true,
  need_to_use_enabled: true,
  waste_tracking_enabled: false,
  default_day_layout: [],
};

type Entry = { code: string; name: string };

const COUNTRIES: Entry[] = [
  { code: 'CZ', name: 'Czech Republic' },
  { code: 'FR', name: 'France' },
  { code: 'DE', name: 'Germany' },
  { code: 'IT', name: 'Italy' },
];
const LANGUAGES: Entry[] = [
  { code: 'en', name: 'English' },
  { code: 'cs', name: 'Czech' },
  { code: 'es', name: 'Spanish' },
];

function mockWhitelists(countries: Entry[] = COUNTRIES, languages: Entry[] = LANGUAGES) {
  mockedAuthFetch.mockImplementation((url: string) => {
    if (url === '/countries') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ entries: countries }),
      });
    }
    if (url === '/languages') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ entries: languages }),
      });
    }
    return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
  });
}

// A cache of its own per test: the app keeps the lists for the session, and a
// test's whitelist must not reach the next one.
function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return rtlRender(ui, { wrapper });
}

// Named by their label, in either UI language.
const countrySelect = () => screen.getByRole('combobox', { name: /^(country|země)/i });
const languageSelect = () => screen.getByRole('combobox', { name: /^(recipe language|jazyk receptů)/i });
const optionLabels = (select: HTMLElement) =>
  within(select).getAllByRole('option').map((o) => o.textContent);

beforeEach(() => {
  mockedAuthFetch.mockReset();
  mockWhitelists();
});

afterEach(() => {
  act(() => useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }));
});

describe('PreferencesForm', () => {
  it('renders all form fields, and no submit button: every change saves itself', () => {
    render(<PreferencesForm initialValues={defaultValues} onChange={vi.fn()} />);

    expect(countrySelect()).toBeInTheDocument();
    expect(languageSelect()).toBeInTheDocument();
    expect(screen.getByLabelText(/traditional/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/experimental/i)).toBeInTheDocument();
    expect(screen.getByText(/include spices/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save|get started/i })).not.toBeInTheDocument();
  });

  it('reports every value the form shows after several changes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    // The options arrive with the /countries fetch on mount.
    await user.selectOptions(countrySelect(), await screen.findByRole('option', { name: 'Germany' }));
    await user.click(screen.getByLabelText(/experimental/i));
    await user.click(screen.getAllByRole('checkbox')[0]); // include_spices

    expect(onChange).toHaveBeenLastCalledWith(
      { include_spices: false },
      {
        country: 'Germany',
        language: 'English',
        variability: 'experimental',
        measurement_system: 'metric',
        include_spices: false,
        show_pieces: false,
        show_nutrition: false,
        track_snacks: true,
        need_to_use_enabled: true,
        waste_tracking_enabled: false,
        default_day_layout: [],
      },
    );
  });

  it('toggles need_to_use_enabled off and reports the change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    await user.click(screen.getByRole('checkbox', { name: /enable "need to use" tracking/i }));

    expect(onChange).toHaveBeenCalledWith({ need_to_use_enabled: false }, expect.anything());
  });

  it('toggles show_nutrition on and reports the change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    // Opt-in (nutrition design, owner decision 3): starts unticked.
    const box = screen.getByRole('checkbox', { name: /show approximate nutrition/i });
    expect(box).not.toBeChecked();
    await user.click(box);

    expect(onChange).toHaveBeenCalledWith({ show_nutrition: true }, expect.anything());
  });

  it('toggles waste_tracking_enabled on and reports the change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    // Starts UNticked (opt-in).
    const waste = screen.getByRole('checkbox', { name: /ask where food went/i });
    expect(waste).not.toBeChecked();
    await user.click(waste);

    expect(onChange).toHaveBeenCalledWith({ waste_tracking_enabled: true }, expect.anything());
  });

  it('shows correct description for traditional variability', () => {
    render(<PreferencesForm initialValues={defaultValues} onChange={vi.fn()} />);

    expect(screen.getByText(/classic dishes/i)).toBeInTheDocument();
  });

  it('shows correct description for experimental variability', async () => {
    const user = userEvent.setup();
    render(<PreferencesForm initialValues={defaultValues} onChange={vi.fn()} />);

    await user.click(screen.getByLabelText(/experimental/i));
    expect(screen.getByText(/creative combinations/i)).toBeInTheDocument();
  });

  it('flags a saved country the list no longer has, and never sends it with another change', async () => {
    // Backend's country list is the source of truth. The picker offers only
    // its entries, but a stored value from before a list change must not
    // reach PATCH either; it shows as itself, flagged, until replaced.
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={{ ...defaultValues, country: 'Atlantis' }} onChange={onChange} />);

    expect(await screen.findByText(/pick a country from the list/i)).toBeInTheDocument();
    expect(countrySelect()).toHaveValue('Atlantis');

    await user.click(screen.getByLabelText(/experimental/i));
    expect(onChange).toHaveBeenCalledWith({ variability: 'experimental' }, expect.anything());
  });

  it('does not flag a returning user when /countries fetch fails', async () => {
    // Regression: if the whitelist fetch errors, the client used to leave
    // countrySet empty and reject every pre-populated country. The backend
    // still whitelists at PATCH — the client should fall back to server-side
    // validation, not block saves entirely.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/countries') return Promise.reject(new Error('network'));
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    render(<PreferencesForm initialValues={{ ...defaultValues, country: 'France' }} onChange={vi.fn()} />);

    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith('/countries'),
    );

    expect(screen.queryByText(/pick a country from the list/i)).not.toBeInTheDocument();
    // The saved value still shows, and stays what the form holds.
    expect(countrySelect()).toHaveValue('France');
    expect(screen.getByRole('option', { name: 'France' })).toBeInTheDocument();
  });

  it('offers a blank country and every fetched one', async () => {
    render(<PreferencesForm initialValues={defaultValues} onChange={vi.fn()} />);

    await screen.findByRole('option', { name: 'Germany' });
    expect(optionLabels(countrySelect())).toEqual(['Not set', 'Czechia', 'France', 'Germany', 'Italy']);
    expect(countrySelect()).toHaveValue('');
    // Language is required: no blank choice.
    expect(optionLabels(languageSelect())).toEqual(['Czech', 'English', 'Spanish']);
  });

  // The pantry is a Settings section of its own, not a place further down
  // this form: the hint names it as the nav does.
  it.each([
    ['en', /use the Pantry section\.$/, /below/i],
    ['cs', /použijte oddíl Spíž\.$/, /níže/i],
  ] as const)('points the spices hint at the pantry section by name (%s)', (locale, names, place) => {
    useLocaleStore.setState({ locale, explicit: true });
    render(<PreferencesForm initialValues={defaultValues} onChange={vi.fn()} />);

    const hint = screen.getByText(/(sůl, pepř, bylinky|salt, pepper, herbs)/);
    expect(hint).toHaveTextContent(names);
    expect(hint).not.toHaveTextContent(place);
  });

  it('names options in Czech for a Czech UI and still sends the English value', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    await screen.findByRole('option', { name: 'Česko' });
    // Czech collation: Č sorts right after C, not after Z as its code point would.
    expect(optionLabels(countrySelect())).toEqual(['Nevybráno', 'Česko', 'Francie', 'Itálie', 'Německo']);
    expect(optionLabels(languageSelect())).toEqual(['angličtina', 'čeština', 'španělština']);

    await user.selectOptions(countrySelect(), screen.getByRole('option', { name: 'Česko' }));
    await user.selectOptions(languageSelect(), screen.getByRole('option', { name: 'čeština' }));

    expect(onChange.mock.calls.map(([change]) => change)).toEqual([
      { country: 'Czech Republic' },
      { language: 'Czech' },
    ]);
  });

  it('falls back to the English name when Intl cannot name a code', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // XX is well formed but unassigned (Intl returns nothing); "1" is malformed
    // (Intl throws). Neither may leave a blank option.
    mockWhitelists(
      [{ code: 'XX', name: 'Atlantis' }, { code: '1', name: 'Lemuria' }, { code: 'FR', name: 'France' }],
    );

    render(<PreferencesForm initialValues={defaultValues} onChange={vi.fn()} />);

    await screen.findByRole('option', { name: 'Francie' });
    expect(optionLabels(countrySelect())).toEqual(['Nevybráno', 'Atlantis', 'Francie', 'Lemuria']);
  });

  it('flags a saved language the list no longer has', async () => {
    // Same pattern as country — the language field is templated into the LLM
    // prompt, so a non-whitelist value is shown flagged instead of falling
    // through to the opaque "failed to save" path.
    render(<PreferencesForm initialValues={{ ...defaultValues, language: 'Klingon' }} onChange={vi.fn()} />);

    expect(await screen.findByText(/pick a language from the list/i)).toBeInTheDocument();
    expect(languageSelect()).toHaveValue('Klingon');
  });

  // Settings: each change reported on its own, as it is made.
  it('reports each change as it is made', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    await user.click(screen.getByLabelText(/experimental/i));
    await user.click(screen.getByRole('checkbox', { name: /ask where food went/i }));

    expect(onChange.mock.calls.map(([change]) => change)).toEqual([
      { variability: 'experimental' },
      { waste_tracking_enabled: true },
    ]);
    // With every value the form now shows, both changes in.
    expect(onChange).toHaveBeenLastCalledWith(
      { waste_tracking_enabled: true },
      { ...defaultValues, variability: 'experimental', waste_tracking_enabled: true },
    );
  });
});
