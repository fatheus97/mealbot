import { expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createQueryClient } from './queryClient';

it('reads again what failed in an app opened without a signal, once the signal is there', async () => {
  const queryClient = createQueryClient();
  const read = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  const { result } = renderHook(() => useQuery({ queryKey: ['x'], queryFn: read, retry: false }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.isError).toBe(true));

  // No "offline" came before it: the phone was already offline.
  read.mockResolvedValue('there');
  act(() => { window.dispatchEvent(new Event('online')); });
  await waitFor(() => expect(result.current.data).toBe('there'));

  // Fresh now, so the next one reads nothing.
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(read).toHaveBeenCalledTimes(2);
});
