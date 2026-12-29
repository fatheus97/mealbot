import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// public/sw.js run as it is against a small stand-in for the browser's cache
// and network. The real thing is walked in e2e/signup.mjs.

const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
const ORIGIN = 'https://mealbot.test';
const pathOf = (key: string | { url: string }) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).pathname;
const sum = (body: string) => `sum-of-${body}`;
const html = (version: string) => ['src="/assets/app-VERSION.js"', 'href="/assets/app-VERSION.css"']
  .map((named) => `<x ${named.replace('VERSION', version)} data-integrity="${sum(version)}">`).join('');

interface FakeRequest { url: string; method: string; mode: string }

function browser() {
  /** What the server has, by path. `signal` off fails every request, `slow`
   *  names the start of the paths that never answer, `cut` a file that breaks
   *  off halfway without an error (Safari), `full` is the storage. */
  const server = new Map<string, string>();
  const net = { signal: true, slow: null as string | null, cut: null as string | null, full: false };
  const kept = new Map<string, Response>();
  const fetch = vi.fn(async (key: string | FakeRequest, { integrity }: { integrity?: string } = {}) => {
    if (net.slow !== null && pathOf(key).startsWith(net.slow)) return new Promise<Response>(() => {});
    if (!net.signal) throw new TypeError('Failed to fetch');
    const body = pathOf(key) === net.cut ? 'hal' : server.get(pathOf(key));
    if (integrity !== undefined && integrity !== sum(body ?? 'gone')) throw new TypeError('Failed integrity check');
    const response = new Response(body ?? 'gone', { status: body === undefined ? 404 : 200, headers: { 'Content-Security-Policy': "default-src 'self'" } });
    // As a browser: a response knows its address, and so does a copy of it.
    const url = new URL(typeof key === 'string' ? key : key.url, ORIGIN).href;
    const clone = response.clone.bind(response);
    return Object.defineProperties(response, {
      url: { value: url },
      clone: { value: () => Object.defineProperty(clone(), 'url', { value: url }) },
    });
  });
  const cache = {
    put: async (key: string, response: Response) => {
      if (net.full) throw new DOMException('full', 'QuotaExceededError');
      kept.set(pathOf(key), response);
    },
    keys: async () => [...kept.keys()].map((path) => ({ url: ORIGIN + path })),
    delete: async (key: string) => kept.delete(pathOf(key)),
  };
  const caches = {
    open: async () => cache,
    match: async (key: string | FakeRequest) => kept.get(pathOf(key))?.clone(),
  };
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    location: { origin: ORIGIN },
    skipWaiting: vi.fn(),
    clients: { claim: async () => undefined },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  new Function('self', 'caches', 'fetch', source)(self, caches, fetch);

  /** What the worker answers with, or null when it leaves the request alone. */
  const ask = (path: string, { method = 'GET', mode = 'navigate' } = {}) => {
    let answer = null as Promise<Response> | null;
    const work: Promise<unknown>[] = [];
    listeners.get('fetch')?.({
      request: { url: ORIGIN + path, method, mode },
      respondWith: (response: Promise<Response>) => { answer = response; },
      waitUntil: (promise: Promise<unknown>) => { work.push(promise); },
    });
    return answer && { text: answer.then((r) => r.text()), done: () => Promise.all(work) };
  };
  const deploy = (version: string, { missing = false } = {}) => {
    server.clear();
    server.set('/app', html(version)).set('/app/shopping', html(version)).set(`/assets/app-${version}.js`, version);
    if (!missing) server.set(`/assets/app-${version}.css`, version);
  };
  const install = async (more: object = {}) => {
    for (const step of ['install', 'activate']) {
      const work: Promise<unknown>[] = [];
      listeners.get(step)?.({ waitUntil: (promise: Promise<unknown>) => { work.push(promise); }, ...more });
      await Promise.all(work);
    }
  };
  return { net, kept, deploy, install, ask, fetch };
}

describe('the worker that opens the app without a signal', () => {
  let b: ReturnType<typeof browser>;
  beforeEach(async () => {
    b = browser();
    b.deploy('one');
    await b.install();
  });
  afterEach(() => vi.useRealTimers());

  it('opens any screen of the app, with its files, from the first visit on', async () => {
    b.net.signal = false;
    expect(await b.ask('/app/shopping')?.text).toBe(html('one'));
    expect(await b.ask('/assets/app-one.js', { mode: 'cors' })?.text).toBe('one');
  });

  it.each([['takes', undefined], ['refuses', new TypeError('No such rule')]])('is always asked first, and still installs where the browser %s that rule', async (_what, refusal) => {
    const addRoutes = vi.fn<(rule: { condition: { urlPattern: URLPattern }; source: string }) => Promise<void>>(async () => { if (refusal) throw refusal; });
    b = browser();
    b.deploy('one');
    await b.install({ addRoutes });
    const [{ condition, source }] = addRoutes.mock.calls[0];
    expect(source).toBe('fetch-event');
    // Two patterns always compare equal, so ask it.
    for (const path of ['/app', '/app/shopping?a=b', '/assets/app-one.js']) expect(condition.urlPattern.test(`https://trymealbot.com${path}`)).toBe(true);
    b.net.signal = false;
    expect(await b.ask('/app')?.text).toBe(html('one'));
  });

  it('shows a new version at once, keeps it, and in the end drops the old files', async () => {
    b.deploy('two');
    const visit = b.ask('/app');
    expect(await visit?.text).toBe(html('two'));
    await visit?.done();
    // The last version's too: a page of it can still be opening.
    expect([...b.kept.keys()].sort()).toEqual(['/app', '/assets/app-one.css', '/assets/app-one.js', '/assets/app-two.css', '/assets/app-two.js']);
    b.deploy('three');
    await b.ask('/app')?.done();
    expect([...b.kept.keys()].sort()).toEqual(['/app', '/assets/app-three.css', '/assets/app-three.js', '/assets/app-two.css', '/assets/app-two.js']);
  });

  it('keeps the page with its headers but without the address it was opened under', async () => {
    b.deploy('two');
    await b.ask('/app?fbclid=secret')?.done();
    const kept = b.kept.get('/app');
    expect(await kept?.clone().text()).toBe(html('two'));
    expect(kept?.url).toBe('');
    expect(kept?.headers.get('Content-Security-Policy')).toBe("default-src 'self'");
  });

  it.each([
    ['cannot be had', true, null],
    ['breaks off halfway', false, '/assets/app-two.js'],
  ])('keeps the old version whole when a file of the new one %s', async (_what, missing, cut) => {
    b.deploy('two', { missing });
    b.net.cut = cut;
    // Not the new page either: it would open without that file.
    expect(await b.ask('/app')?.text).toBe(html('one'));
    b.net.signal = false;
    expect(await b.ask('/app')?.text).toBe(html('one'));
    expect(await b.ask('/assets/app-one.css', { mode: 'no-cors' })?.text).toBe('one');
  });

  it('opens the kept app while the server is down behind its proxy', async () => {
    b.fetch.mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));
    expect(await b.ask('/app')?.text).toBe(html('one'));
    const fresh = browser();
    fresh.fetch.mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));
    expect(await fresh.ask('/app')?.text).toBe('Bad Gateway');
  });

  it.each([
    ['the page', '/app'],
    ["a new version's files", '/assets/'],
  ])('does not wait for minutes when a weak signal holds %s', async (_what, slow) => {
    vi.useFakeTimers();
    b.deploy('two');
    b.net.slow = slow;
    const visit = b.ask('/app');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await visit?.text).toBe(html('one'));
  });

  it("shows the server's page when the device has no room to keep it", async () => {
    b.deploy('two');
    b.net.full = true;
    expect(await b.ask('/app')?.text).toBe(html('two'));
    b.net.signal = false;
    expect(await b.ask('/app')?.text).toBe(html('one'));
  });

  it('gets a file the page does not name from the server, and does not keep it', async () => {
    b.fetch.mockResolvedValueOnce(new Response('font'));
    const font = b.ask('/assets/archivo.woff2', { mode: 'cors' });
    expect(await font?.text).toBe('font');
    await font?.done();
    expect(b.kept.has('/assets/archivo.woff2')).toBe(false);
  });

  it.each([
    ['the API', '/api/shopping', { mode: 'cors' }],
    ['a page outside the app', '/cs', {}],
    ['a page whose name only starts like it', '/apple', {}],
    ['a form sent to the app', '/app', { method: 'POST' }],
    ['a link that works once', '/app?verify_token=secret', {}],
  ])('leaves %s alone', (_what, path, how) => {
    expect(b.ask(path, how)).toBeNull();
  });

  it('fails like any page when nothing was kept yet', async () => {
    const fresh = browser();
    fresh.net.signal = false;
    await expect(fresh.ask('/app')?.text).rejects.toThrow('Failed to fetch');
  });
});
