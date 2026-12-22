import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, onlineManager, useMutation } from '@tanstack/react-query';
import { WaitingForSignal } from './WaitingForSignal';
import { sharedShoppingKey } from '../hooks/useServerState';

const line = () => screen.queryByText(/without a signal/);
const send = vi.fn(() => Promise.resolve('ok'));

function Buttons() {
  const save = useMutation({ mutationFn: send });
  const tick = useMutation({ mutationKey: sharedShoppingKey, mutationFn: send });
  return (
    <>
      <button onClick={() => save.mutate()}>save</button>
      <button onClick={() => tick.mutate()}>tick</button>
    </>
  );
}

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Buttons />
      <WaitingForSignal />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

afterEach(() => {
  onlineManager.setOnline(true);
  send.mockClear();
});

it('says that a save waits for a signal, until it has gone out', async () => {
  const user = show();
  await user.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(line()).toBeNull();

  act(() => onlineManager.setOnline(false));
  await user.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(line()).toBeInTheDocument());
  expect(send).toHaveBeenCalledTimes(1);

  act(() => onlineManager.setOnline(true));
  await waitFor(() => expect(line()).toBeNull());
  expect(send).toHaveBeenCalledTimes(2);
});

it('dismissed, it is said again the next time something waits', async () => {
  const user = show();
  for (const time of [1, 2]) {
    act(() => onlineManager.setOnline(false));
    await user.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(line()).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(line()).toBeNull();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(time));
  }
});

it('leaves ticks on the shopping list to the list, which says it in its own words', async () => {
  const user = show();
  act(() => onlineManager.setOnline(false));
  await user.click(screen.getByRole('button', { name: 'tick' }));
  await act(async () => {});
  expect(line()).toBeNull();
});
