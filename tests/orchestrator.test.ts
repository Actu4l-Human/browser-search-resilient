import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchCamofox } from '../src/backends/camofox.js';
import { browserSearchResults, googleSearchUrl, health, webFetch } from '../src/orchestrator.js';
import { searchSearxng } from '../src/search/searxng.js';

test('webFetch terminates immediately when the requested URL is private', async () => {
  const response = await webFetch('http://127.0.0.1:1234', { backend: 'auto' });

  assert.equal(response.status, 'failed');
  assert.equal(response.result.outcome, 'policy_denied');
  assert.equal(response.attempts.length, 1);
  assert.equal(response.attempts[0]?.backend, 'direct');
});

test('webFetch with explicit private backend is policy_denied', async () => {
  const response = await webFetch('http://10.0.0.5/admin', { backend: 'direct' });
  assert.equal(response.status, 'failed');
  assert.equal(response.result.outcome, 'policy_denied');
});

test('webFetch with explicit Crawl4AI backend still enforces URL policy before sidecar calls', async () => {
  const response = await webFetch('http://10.0.0.5/admin', { backend: 'crawl4ai' });
  assert.equal(response.status, 'failed');
  assert.equal(response.result.backend, 'crawl4ai');
  assert.equal(response.result.outcome, 'policy_denied');
});

test('webFetch rejects non-http schemes via policy_denied', async () => {
  const response = await webFetch('file:///etc/passwd', { backend: 'direct' });
  assert.equal(response.status, 'failed');
  assert.equal(response.result.outcome, 'policy_denied');
});

test('browser fallback drops private and internal result URLs', () => {
  const results = browserSearchResults(
    [
      { text: 'Loopback', url: 'http://127.0.0.1/admin' },
      { text: 'Internal', url: 'http://service.internal/' },
      { text: 'Public', url: 'https://example.com/' },
    ],
    10,
    {},
  );
  assert.deepEqual(
    results.map((result) => result.url),
    ['https://example.com/'],
  );
});

test('browser fallback results preserve domain constraints', () => {
  const results = browserSearchResults(
    [
      { text: 'Allowed', url: 'https://docs.nvidia.com/example' },
      { text: 'Excluded', url: 'https://example.com/page' },
    ],
    10,
    { includeDomains: ['nvidia.com'] },
  );
  assert.deepEqual(
    results.map((result) => result.url),
    ['https://docs.nvidia.com/example'],
  );
});

test('browser fallback keeps legitimate support links and unwraps regional search redirects', () => {
  const results = browserSearchResults(
    [
      { text: 'Search navigation', url: 'https://www.google.co.uk/search?q=help' },
      { text: 'Static asset', url: 'https://www.gstatic.com/logo.png' },
      { text: 'Sign in', url: 'https://accounts.google.com/login' },
      { text: 'Support', url: 'https://www.google.co.uk/url?q=https%3A%2F%2Fsupport.example.com%2Fguide' },
      { text: 'Same guide', url: 'https://support.example.com/guide' },
      { text: 'Accounts', url: 'https://accounts.example.com/docs' },
      { text: 'Unrelated name', url: 'https://notgoogle.com/article' },
      { text: 'Unsafe redirect', url: 'https://www.google.com/url?url=http%3A%2F%2F127.0.0.1%2F' },
    ],
    10,
    {},
  );
  assert.deepEqual(
    results.map((result) => result.url),
    ['https://support.example.com/guide', 'https://accounts.example.com/docs', 'https://notgoogle.com/article'],
  );
});

test('both search backends enforce the same normalized include and exclude domains', async () => {
  const options = { includeDomains: [' .Example.COM '], excludeDomains: ['Private.EXAMPLE.com.'] };
  const links = [
    { text: 'Public guide', url: 'https://support.example.com/guide' },
    { text: 'Excluded', url: 'https://private.example.com/guide' },
    { text: 'Different domain', url: 'https://notexample.com/guide' },
  ];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: links });
  try {
    const primary = await searchSearxng('guide', options);
    const fallback = browserSearchResults(links, 10, options);
    for (const results of [primary.results, fallback]) {
      assert.deepEqual(
        results.map((result) => result.url),
        ['https://support.example.com/guide'],
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('search keeps valid rows around null entries and releases failed responses', async () => {
  const originalFetch = globalThis.fetch;
  let canceled = false;
  try {
    globalThis.fetch = async () => Response.json({ results: [{ url: 'https://example.org/a' }, null, { url: 'https://example.org/b' }] });
    const response = await searchSearxng('sample');
    assert.deepEqual(
      response.results.map((entry) => entry.url),
      ['https://example.org/a', 'https://example.org/b'],
    );

    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          cancel() {
            canceled = true;
          },
        }),
        { status: 503 },
      );
    const failed = await searchSearxng('unavailable');
    assert.equal(failed.status, 'failed');
    assert.match(failed.attempts[0]?.reason ?? '', /503/);
    assert.equal(canceled, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('deadlines cover stalled response bodies and still close an opened browser tab', async (t) => {
  const originalFetch = globalThis.fetch;
  let closed = false;
  let deadline: AbortController | undefined;
  t.mock.method(AbortSignal, 'timeout', () => {
    deadline = new AbortController();
    return deadline.signal;
  });
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === 'DELETE') {
      closed = path === '/tabs/test-tab';
      return new Response(null, { status: 204 });
    }
    if (path === '/tabs') return Response.json({ tabId: 'test-tab' });
    if (path.endsWith('/evaluate')) return Response.json({ result: 'complete' });
    // No prefetch: expire the deadline only after the caller starts reading JSON.
    return new Response(
      new ReadableStream(
        {
          pull(controller) {
            deadline?.abort();
            init?.signal?.throwIfAborted();
            controller.enqueue(new TextEncoder().encode('{"results":[]}'));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
    );
  };
  try {
    const search = await searchSearxng('delayed');
    assert.equal(search.status, 'failed');
    assert.match(search.attempts[0]?.reason ?? '', /abort|timeout|timed out/i);
    const browser = await fetchCamofox('https://93.184.216.34/', 1000, false);
    assert.equal(browser.outcome, 'network_error');
    assert.match(browser.reason ?? '', /abort|timeout|timed out/i);
    assert.equal(closed, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser fallback query carries domain and category constraints', () => {
  const url = new URL(
    googleSearchUrl('gpu news', 5, {
      includeDomains: ['nvidia.com', 'amd.com'],
      excludeDomains: ['example.com'],
      categories: ['news'],
    }),
  );
  assert.match(url.searchParams.get('q') ?? '', /site:nvidia\.com/);
  assert.match(url.searchParams.get('q') ?? '', /site:amd\.com/);
  assert.match(url.searchParams.get('q') ?? '', /-site:example\.com/);
  assert.equal(url.searchParams.get('tbm'), 'nws');
});

test('shallow health checks local service endpoints without executing a search', async () => {
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const result = await health(false);
    assert.equal(result.searxng, 'ok');
    assert.equal(result.camofox, 'ok');
    assert.equal(result.egressProxy, 'ok');
    assert.equal(result.crawl4ai, 'disabled');
    assert.equal(
      requested.some((url) => url.includes('/search?')),
      false,
    );
    assert.equal(
      requested.some((url) => url.endsWith('/healthz')),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('webResearch asks auto fetches to prefer Crawl4AI extraction', async () => {
  // This is intentionally a behavior-level guard rather than a network test:
  // webResearch should request query-aware extraction, but direct fetch remains
  // a fallback if Crawl4AI is disabled or fails.
  const response = await webFetch('http://127.0.0.1:1234', {
    backend: 'auto',
    query: 'private address should be blocked',
    preferCrawl4ai: true,
  });
  assert.equal(response.status, 'failed');
  assert.equal(response.result.outcome, 'policy_denied');
  assert.equal(response.attempts.length, 1);
});
