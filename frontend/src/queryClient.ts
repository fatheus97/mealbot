import { QueryClient } from '@tanstack/react-query'

export function createQueryClient(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1, // Only retry once to avoid hiding systemic backend failures
        refetchOnWindowFocus: false, // Prevents aggressive polling
        staleTime: 1000 * 60 * 5, // Data remains fresh for 5 minutes
      },
    },
  })
  // TanStack Query takes it that the app starts online, so for an app opened
  // without a signal (public/sw.js) the first "online" is no change to it, and
  // what failed to load stays failed. This is what it does on any other one.
  window.addEventListener('online', () => queryClient.getQueryCache().onOnline())
  return queryClient
}
