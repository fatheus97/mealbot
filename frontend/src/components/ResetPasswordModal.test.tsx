import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResetPasswordModal } from './ResetPasswordModal';
import { untranslatedEnglishIn } from '../test/i18nAssertions';
import { useLocaleStore, DEFAULT_LOCALE } from '../store/useLocaleStore';

vi.mock('../api', () => ({
  resetPassword: vi.fn(),
  requestPasswordReset: vi.fn(),
}));
const login = vi.fn();
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ login }) }));

import { resetPassword } from '../api';
import { LoginFailedError, ResetLinkDeadError } from '../contexts/authErrors';
const mockedReset = resetPassword as ReturnType<typeof vi.fn>;

function setUrl(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

beforeEach(() => {
  mockedReset.mockReset();
  login.mockReset();
  setUrl('');
});

afterEach(() => {
  setUrl('');
});

describe('ResetPasswordModal', () => {
  it('renders nothing when there is no reset_token in the URL', () => {
    const { container } = render(<ResetPasswordModal />);
    expect(container).toBeEmptyDOMElement();
  });

  it('opens on a reset_token and strips it from the URL immediately', async () => {
    setUrl('?reset_token=secret-tok&other=keep');
    render(<ResetPasswordModal />);

    expect(screen.getByRole('heading', { name: /choose a new password/i })).toBeInTheDocument();
    // The single-use secret must not linger in the address bar / history.
    await waitFor(() => {
      expect(window.location.search).not.toContain('reset_token');
    });
    // Unrelated params are preserved.
    expect(window.location.search).toContain('other=keep');
  });

  it('marks both fields as a new password in a real form, for password managers', () => {
    setUrl('?reset_token=tok');
    render(<ResetPasswordModal />);
    const fields = screen.getAllByPlaceholderText(/password/i);
    const form = fields[0].closest('form');
    if (!form) throw new Error('the reset fields are not in a <form>');
    expect(fields.map((f) => [f.closest('form') === form, f.getAttribute('name'), f.getAttribute('autocomplete')])).toEqual([
      [true, 'new-password', 'new-password'],
      [true, 'confirm-password', 'new-password'],
    ]);
  });

  it('gates submit on the backend complexity rules and confirmation match', async () => {
    setUrl('?reset_token=tok');
    const user = userEvent.setup();
    render(<ResetPasswordModal />);

    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    const submit = screen.getByRole('button', { name: /set new password/i });

    await user.type(pw, 'short');
    expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await user.clear(pw);
    await user.type(pw, 'longenoughbutnocaps1');
    expect(screen.getByText(/an upper-case letter/i)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    // Over the backend's 128-char cap: flagged as too long, not as a bogus
    // complexity failure. paste() avoids typing 129 chars one keypress at a time.
    await user.clear(pw);
    await user.click(pw);
    await user.paste('A1' + 'a'.repeat(127)); // 129 chars, otherwise valid
    expect(screen.getByText(/128 characters or fewer/i)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await user.clear(pw);
    await user.type(pw, 'ValidPass123');
    await user.type(confirm, 'Different123');
    expect(screen.getByText(/don't match/i)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    await user.clear(confirm);
    await user.type(confirm, 'ValidPass123');
    expect(submit).toBeEnabled();

    expect(mockedReset).not.toHaveBeenCalled();
  });

  it('resets, shows the sign-in prompt, and signals a global logout', async () => {
    setUrl('?reset_token=tok-xyz');
    mockedReset.mockResolvedValue(undefined);
    const onLogout = vi.fn();
    window.addEventListener('mealbot:logout', onLogout);

    const user = userEvent.setup();
    render(<ResetPasswordModal />);

    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, 'ValidPass123');
    await user.type(confirm, 'ValidPass123');
    await user.click(screen.getByRole('button', { name: /set new password/i }));

    expect(mockedReset).toHaveBeenCalledWith('tok-xyz', 'ValidPass123');
    expect(await screen.findByText(/your password has been updated/i)).toBeInTheDocument();
    // The link alone signs nobody in: it never says whose account it was.
    expect(login).not.toHaveBeenCalled();
    // The reset revoked every session server-side, so stale UI must be cleared.
    expect(onLogout).toHaveBeenCalledTimes(1);

    window.removeEventListener('mealbot:logout', onLogout);
  });

  it('signs in with the address and the password just chosen, without typing it again', async () => {
    setUrl('?reset_token=tok');
    mockedReset.mockResolvedValue(undefined);
    login.mockRejectedValueOnce(new LoginFailedError(401)).mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    const { container } = render(<ResetPasswordModal />);
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, 'ValidPass123');
    await user.type(confirm, 'ValidPass123{Enter}');

    const address = await screen.findByRole('textbox', { name: 'Email' });
    expect(address).toHaveFocus();
    // Both in one form, so a password manager saves the pair.
    expect(address.closest('form')?.querySelector('[autocomplete="current-password"]')).toHaveValue('ValidPass123');

    await user.type(address, 'other@example.com{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/the address the link was sent to/i);
    await user.clear(address);
    await user.type(address, 'me@example.com{Enter}');
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(login.mock.calls).toEqual([['other@example.com', 'ValidPass123'], ['me@example.com', 'ValidPass123']]);
  });

  it('offers a new link in place when this one is dead', async () => {
    setUrl('?reset_token=stale');
    mockedReset.mockRejectedValue(new ResetLinkDeadError('This reset link is invalid or has expired.'));
    const user = userEvent.setup();
    render(<ResetPasswordModal />);
    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, 'ValidPass123');
    await user.type(confirm, 'ValidPass123{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid or has expired/i);
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
  });

  it('stays on the form after any other failure', async () => {
    setUrl('?reset_token=tok');
    mockedReset.mockRejectedValue(new Error('Could not change your password.'));
    const user = userEvent.setup();
    render(<ResetPasswordModal />);

    const [pw, confirm] = screen.getAllByPlaceholderText(/password/i);
    await user.type(pw, 'ValidPass123');
    await user.type(confirm, 'ValidPass123');
    await user.click(screen.getByRole('button', { name: /set new password/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not change/i);
    expect(screen.getByRole('button', { name: /set new password/i })).toBeEnabled();
  });

  describe('in Czech', () => {
    beforeEach(() => {
      setUrl('?reset_token=tok-cs');
      useLocaleStore.setState({ locale: 'cs', explicit: true });
    });
    afterEach(() =>
      useLocaleStore.setState({ locale: DEFAULT_LOCALE, explicit: false }),
    );

    it('renders no English on the form', () => {
      render(<ResetPasswordModal />);
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });

    // One case per password rule. These used to be FRAGMENTS spliced into
    // "Password needs {problem}." — a shape with no correct Czech translation
    // — so every branch is worth pinning, not just the first.
    it.each([
      ['short', 'Ab1'],
      ['no upper-case', 'abcdefg1'],
      ['no lower-case', 'ABCDEFG1'],
      ['no digit', 'Abcdefgh'],
    ])('states the %s rule as a whole Czech sentence', async (_label, pw) => {
      const user = userEvent.setup();
      render(<ResetPasswordModal />);
      await user.type(screen.getByPlaceholderText(/nové heslo$/i), pw);
      // Every rule sentence starts with "Heslo" and ends in a full stop; a
      // fragment spliced into a carrier could not.
      expect(await screen.findByText(/^Heslo .*\.$/)).toBeInTheDocument();
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });

    it('renders no English on the success state', async () => {
      mockedReset.mockResolvedValue(undefined);
      const user = userEvent.setup();
      render(<ResetPasswordModal />);
      await user.type(screen.getByPlaceholderText(/nové heslo$/i), 'GoodPass123');
      await user.type(screen.getByPlaceholderText(/nové heslo znovu/i), 'GoodPass123');
      await user.click(screen.getByRole('button', { name: /nastavit heslo/i }));
      await waitFor(() =>
        expect(screen.getByText(/heslo bylo změněno/i)).toBeInTheDocument(),
      );
      expect(untranslatedEnglishIn(document.body)).toEqual([]);
    });
  });
});
