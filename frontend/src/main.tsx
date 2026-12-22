import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@fontsource-variable/archivo'
import './index.css'
import App from './App.tsx'
import { syncDocumentLang } from './i18n/documentLang'
import { installErrorCapture } from './feedback/context'
import { installTheme } from './theme/tokens'

// index.css paints with custom properties only; this sets them for the OS
// colour scheme and follows it when it changes. Before the first render, so no
// screen ever paints without them.
installTheme()

// app.html ships `<html lang="en">`; keep the attribute honest once a locale is
// chosen. Not cosmetic — a screen reader picks its pronunciation rules from it,
// so Czech text under lang="en" is read out with English phonetics. Wired here
// rather than in a component because it is app bootstrap, not rendering.
syncDocumentLang()

// The last few uncaught errors ride along with a feedback report, so a "it
// broke" message arrives with what broke. Installed before render so an error
// during the first render is kept too.
installErrorCapture()

// Define a stable client with pragmatic cache boundaries
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1, // Only retry once to avoid hiding systemic backend failures
      refetchOnWindowFocus: false, // Prevents aggressive polling
      staleTime: 1000 * 60 * 5, // Data remains fresh for 5 minutes
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)

// Opens the app without a signal. Only a built app: in development the files
// have no hash in their names, so a kept one would hide every change.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js', { scope: '/app' }).catch(() => undefined)
}
