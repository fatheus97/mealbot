import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import type { Connect, Plugin } from 'vite'

// The app's screens are URLs under /app (src/navigation/view.ts). nginx serves
// app.html for every one of them; do the same here, or a reload on
// /app/fridge would get the marketing page (Vite's own fallback is
// index.html). Paths with a dot are files and pass through.
const appRoutes: Connect.NextHandleFunction = (req, _res, next) => {
  const [path, query] = (req.url ?? '').split('?')
  if (/^\/app(\/[^.]*)?$/.test(path)) req.url = '/app.html' + (query ? `?${query}` : '')
  next()
}
const appRoutesPlugin: Plugin = {
  name: 'mealbot-app-routes',
  configureServer: (server) => void server.middlewares.use(appRoutes),
  configurePreviewServer: (server) => void server.middlewares.use(appRoutes),
}

// Checksums of the files app.html names, for public/sw.js: it keeps only whole
// ones. Not as `integrity`, which would have the browser refuse a file too: a
// wrong checksum then costs opening without a signal, and never the app.
const checksumsPlugin: Plugin = {
  name: 'mealbot-app-checksums',
  apply: 'build',
  writeBundle({ dir = 'dist' }) {
    const page = resolve(dir, 'app.html')
    const html = readFileSync(page, 'utf8')
    const marked = html.replace(/(?:src|href)="(\/assets\/[^"]+)"/g, (tag, path: string) => {
      const sum = createHash('sha384').update(readFileSync(resolve(dir, `.${path}`))).digest('base64')
      return `${tag} data-integrity="sha384-${sum}"`
    })
    if (marked === html) throw new Error('app.html names no files')
    writeFileSync(page, marked)
  },
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // Same-origin in dev: vite proxies /api/* to the backend so the browser
  // sees one origin (http://localhost:5173). Cookies stay SameSite=Lax,
  // matching the prod Caddy topology — no SameSite=None / HTTPS-in-dev
  // gymnastics. Override VITE_PROXY_TARGET when running outside compose
  // (e.g. `npm run dev` on the host: VITE_PROXY_TARGET=http://localhost:8000).
  const proxyTarget = env.VITE_PROXY_TARGET || 'http://backend:8000'

  return {
    plugins: [react(), appRoutesPlugin, checksumsPlugin],
    build: {
      // The oldest the phone apps open on: iOS 16.0 (mobile/ios) and web view 109
      // (minWebViewVersion). Vite's own default writes media queries that Safari
      // before 16.4 skips.
      target: ['chrome109', 'safari16.0'],
      rollupOptions: {
        // Multi-page build: index.html (the static marketing landing at `/`)
        // and cs/index.html (its Czech twin at /cs); app.html (the SPA's own
        // namespace at /app, nginx-routed — see nginx.conf); and the legal
        // pages in both languages at /privacy, /terms, /cs/privacy and
        // /cs/terms; and the unlisted brand manual at /brand (noindex, see
        // nginx.conf). Keeps one image/nginx/CSP instead of a second service.
        //
        // The `cs` entry is NESTED on purpose: rollup preserves an input's
        // path relative to the project root, so this emits dist/cs/index.html
        // and nginx can serve /cs without a rewrite. A flat `cs.html` would
        // have needed one.
        input: {
          main: resolve(import.meta.dirname, 'index.html'),
          app: resolve(import.meta.dirname, 'app.html'),
          cs: resolve(import.meta.dirname, 'cs/index.html'),
          csPrivacy: resolve(import.meta.dirname, 'cs/privacy.html'),
          csTerms: resolve(import.meta.dirname, 'cs/terms.html'),
          // The Czech ad landings (noindex, not in the sitemap): one page per
          // ad promise, so a paid click lands on what the ad said.
          csLednice: resolve(import.meta.dirname, 'cs/lednice.html'),
          csSpotrebovat: resolve(import.meta.dirname, 'cs/spotrebovat.html'),
          // A page for search (indexable, Czech only): docs/search-pages.md.
          csBezlepkovyJidelnicek: resolve(import.meta.dirname, 'cs/bezlepkovy-jidelnicek.html'),
          csPoOtevreni: resolve(import.meta.dirname, 'cs/jak-dlouho-vydrzi-po-otevreni.html'),
          csVLednici: resolve(import.meta.dirname, 'cs/jak-dlouho-vydrzi-v-lednici.html'),
          csNaOsobu: resolve(import.meta.dirname, 'cs/kolik-ryze-testovin-a-masa-na-osobu.html'),
          csKolikVazi: resolve(import.meta.dirname, 'cs/kolik-vazi-cibule-mrkev-a-vejce.html'),
          support: resolve(import.meta.dirname, 'support.html'),
          csSupport: resolve(import.meta.dirname, 'cs/support.html'),
          privacy: resolve(import.meta.dirname, 'privacy.html'),
          terms: resolve(import.meta.dirname, 'terms.html'),
          brand: resolve(import.meta.dirname, 'brand/index.html'),
        },
      },
    },
    server: {
      host: true, // Binds to 0.0.0.0 so the host can access it
      port: 5173,
      strictPort: true,
      watch: {
        usePolling: true, // Mandatory for Windows volume mounts
      },
      proxy: {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
      },
    },
  }
})
