import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { QueryClient, QueryClientProvider, onlineManager, useMutation, useQuery } from '@tanstack/react-query';
import { WaitingForSignal } from './WaitingForSignal';
import { sharedShoppingKey } from '../hooks/useServerState';

const line = () => screen.queryByText(/without a signal/);
const send = vi.fn(() => Promise.resolve('ok'));

function Screen() {
  const { data, refetch } = useQuery({ queryKey: ['screen'], queryFn: () => Promise.resolve('loaded') });
  return <button onClick={() => void refetch()}>{data ?? 'blank'}</button>;
}

function Buttons() {
  const [open, setOpen] = useState(false);
  const save = useMutation({ mutationFn: send });
  const tick = useMutation({ mutationKey: sharedShoppingKey, mutationFn: send });
  return (
    <>
      <button onClick={() => save.mutate()}>save</button>
      <button onClick={() => tick.mutate()}>tick</button>
      <button onClick={() => setOpen(!open)}>screen</button>
      {open && <Screen />}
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

it('says that a screen opened without a signal loads later, and nothing over one that has its data', async () => {
  const user = show();
  act(() => onlineManager.setOnline(false));
  await user.click(screen.getByRole('button', { name: 'screen' }));
  await waitFor(() => expect(line()).toHaveTextContent('This loads by itself'));

  // Something to send as well: that one says to keep the app open.
  await user.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(line()).toHaveTextContent('Keep the app open until then'));

  act(() => onlineManager.setOnline(true));
  expect(await screen.findByRole('button', { name: 'loaded' })).toBeInTheDocument();
  await waitFor(() => expect(line()).toBeNull());

  act(() => onlineManager.setOnline(false));
  await user.click(screen.getByRole('button', { name: 'loaded' }));
  await act(async () => {});
  expect(line()).toBeNull();
});

it('says nothing any more once the blank screen is left', async () => {
  const user = show();
  act(() => onlineManager.setOnline(false));
  await user.click(screen.getByRole('button', { name: 'screen' }));
  await waitFor(() => expect(line()).toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: 'screen' }));
  await waitFor(() => expect(line()).toBeNull());
});

it('leaves ticks on the shopping list to the list, which says it in its own words', async () => {
  const user = show();
  act(() => onlineManager.setOnline(false));
  await user.click(screen.getByRole('button', { name: 'tick' }));
  await act(async () => {});
  expect(line()).toBeNull();
});
