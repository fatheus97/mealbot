import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

// Named by their label, in either UI language.
const countrySelect = () => screen.getByRole('combobox', { name: /^(country|země)/i });
const languageSelect = () => screen.getByRole('combobox', { name: /^(language|jazyk)/i });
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
  it('renders all form fields', () => {
    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Save"
      />,
    );

    expect(countrySelect()).toBeInTheDocument();
    expect(languageSelect()).toBeInTheDocument();
    expect(screen.getByLabelText(/traditional/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/experimental/i)).toBeInTheDocument();
    expect(screen.getByText(/include spices/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument();
  });

  it('renders with custom submit label', () => {
    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Get Started"
      />,
    );

    expect(screen.getByRole('button', { name: /get started/i })).toBeInTheDocument();
  });

  it('calls onSubmit with form values', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    // The options arrive with the /countries fetch on mount.
    await user.selectOptions(countrySelect(), await screen.findByRole('option', { name: 'Germany' }));

    // Select experimental
    await user.click(screen.getByLabelText(/experimental/i));

    // Uncheck spices (first checkbox)
    const checkboxes = screen.getAllByRole('checkbox');
    await user.click(checkboxes[0]); // include_spices

    // Submit
    await user.click(screen.getByRole('button', { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith({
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
    });
  });

  it('submits with initial values when nothing is changed', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={{
          country: 'France',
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
        }}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    // Wait for /countries fetch so 'France' passes the whitelist gate.
    await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeEnabled());

    await user.click(screen.getByRole('button', { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith({
      country: 'France',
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
    });
  });

  it('toggles need_to_use_enabled off and submits the change', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: /enable "need to use" tracking/i }));
    await user.click(screen.getByRole('button', { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ need_to_use_enabled: false }),
    );
  });

  it('toggles show_nutrition on and submits the change', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    // Opt-in (nutrition design, owner decision 3): starts unticked.
    const box = screen.getByRole('checkbox', { name: /show approximate nutrition/i });
    expect(box).not.toBeChecked();
    await user.click(box);
    await user.click(screen.getByRole('button', { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ show_nutrition: true }),
    );
  });

  it('toggles waste_tracking_enabled on and submits the change', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    // Starts UNticked (opt-in).
    const waste = screen.getByRole('checkbox', { name: /ask where food went/i });
    expect(waste).not.toBeChecked();
    await user.click(waste);
    await user.click(screen.getByRole('button', { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ waste_tracking_enabled: true }),
    );
  });

  it('shows "Saving..." when loading, and ignores another submit', async () => {
    const onSubmit = vi.fn();
    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={onSubmit}
        submitLabel="Save"
        loading={true}
      />,
    );

    const button = screen.getByRole('button', { name: /saving/i });
    // Not `disabled`: a browser drops the focus from a control that becomes
    // disabled, and the person who pressed Save would land on the page.
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(button);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('button is enabled when not loading', () => {
    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Save"
        loading={false}
      />,
    );

    expect(screen.getByRole('button', { name: /save/i })).toBeEnabled();
  });

  it('shows correct description for traditional variability', () => {
    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Save"
      />,
    );

    expect(screen.getByText(/classic dishes/i)).toBeInTheDocument();
  });

  it('shows correct description for experimental variability', async () => {
    const user = userEvent.setup();

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Save"
      />,
    );

    await user.click(screen.getByLabelText(/experimental/i));
    expect(screen.getByText(/creative combinations/i)).toBeInTheDocument();
  });

  it('disables submit when the saved country is not in the whitelist', async () => {
    // Backend's country list is the source of truth. The picker offers only
    // its entries, but a stored value from before a list change must not
    // reach PATCH either; it shows as itself, flagged, until replaced.
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={{ ...defaultValues, country: 'Atlantis' }}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeDisabled());
    expect(countrySelect()).toHaveValue('Atlantis');
    expect(screen.getByText(/pick a country from the list/i)).toBeInTheDocument();

    // Submission is also blocked at the form level (button disabled is a UX
    // hint, not a guarantee — assert the click doesn't call onSubmit either).
    await user.click(screen.getByRole('button', { name: /save/i }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('does not lock out a returning user when /countries fetch fails', async () => {
    // Regression: if the whitelist fetch errors, the client used to leave
    // countrySet empty and reject every pre-populated country. The backend
    // still whitelists at PATCH — the client should fall back to server-side
    // validation, not block saves entirely.
    mockedAuthFetch.mockImplementation((url: string) => {
      if (url === '/countries') return Promise.reject(new Error('network'));
      return Promise.reject(new Error(`Unexpected authFetch: ${url}`));
    });

    render(
      <PreferencesForm
        initialValues={{
          country: 'France',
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
        }}
        onSubmit={vi.fn()}
        submitLabel="Save"
      />,
    );

    await waitFor(() =>
      expect(mockedAuthFetch).toHaveBeenCalledWith('/countries'),
    );

    expect(screen.getByRole('button', { name: /save/i })).toBeEnabled();
    expect(screen.queryByText(/pick a country from the list/i)).not.toBeInTheDocument();
    // The saved value still shows, and stays what the form sends.
    expect(countrySelect()).toHaveValue('France');
    expect(screen.getByRole('option', { name: 'France' })).toBeInTheDocument();
  });

  it('offers a blank country and every fetched one', async () => {
    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Save"
      />,
    );

    await screen.findByRole('option', { name: 'Germany' });
    expect(optionLabels(countrySelect())).toEqual(['Not set', 'Czechia', 'France', 'Germany', 'Italy']);
    expect(countrySelect()).toHaveValue('');
    // Language is required: no blank choice.
    expect(optionLabels(languageSelect())).toEqual(['Czech', 'English', 'Spanish']);
  });

  it('names options in Czech for a Czech UI and still sends the English value', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={onSubmit}
        submitLabel="Uložit"
      />,
    );

    await screen.findByRole('option', { name: 'Česko' });
    // Czech collation: Č sorts right after C, not after Z as its code point would.
    expect(optionLabels(countrySelect())).toEqual(['Nevybráno', 'Česko', 'Francie', 'Itálie', 'Německo']);
    expect(optionLabels(languageSelect())).toEqual(['angličtina', 'čeština', 'španělština']);

    await user.selectOptions(countrySelect(), screen.getByRole('option', { name: 'Česko' }));
    await user.selectOptions(languageSelect(), screen.getByRole('option', { name: 'čeština' }));
    await user.click(screen.getByRole('button', { name: 'Uložit' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ country: 'Czech Republic', language: 'Czech' }),
    );
  });

  it('falls back to the English name when Intl cannot name a code', async () => {
    useLocaleStore.setState({ locale: 'cs', explicit: true });
    // XX is well formed but unassigned (Intl returns nothing); "1" is malformed
    // (Intl throws). Neither may leave a blank option.
    mockWhitelists(
      [{ code: 'XX', name: 'Atlantis' }, { code: '1', name: 'Lemuria' }, { code: 'FR', name: 'France' }],
    );

    render(
      <PreferencesForm
        initialValues={defaultValues}
        onSubmit={vi.fn()}
        submitLabel="Uložit"
      />,
    );

    await screen.findByRole('option', { name: 'Francie' });
    expect(optionLabels(countrySelect())).toEqual(['Nevybráno', 'Atlantis', 'Francie', 'Lemuria']);
  });

  it('disables submit when the saved language is not in the whitelist', async () => {
    // Same pattern as country — the language field is templated into the LLM
    // prompt, so a non-whitelist value must be blocked at the form level
    // instead of falling through to the opaque "failed to save" path.
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <PreferencesForm
        initialValues={{ ...defaultValues, language: 'Klingon' }}
        onSubmit={onSubmit}
        submitLabel="Save"
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: /save/i })).toBeDisabled());
    expect(languageSelect()).toHaveValue('Klingon');
    expect(screen.getByText(/pick a language from the list/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /save/i }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // Settings: no button, each change reported on its own, as it is made.
  it('reports each change as it is made, with no submit button, when it saves on change', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PreferencesForm initialValues={defaultValues} onChange={onChange} />);

    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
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
