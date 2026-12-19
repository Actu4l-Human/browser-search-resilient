import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { fetchDirect } from '../src/backends/direct.js';
import { config } from '../src/config.js';
import { createPinnedLookup } from '../src/security/url.js';

const addresses = [
  { address: '93.184.216.34', family: 4 as const },
  { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 as const },
];

test('pinned lookup supports Node all-address callback shape', async () => {
  const lookup = createPinnedLookup(addresses);
  const result = await new Promise<unknown[]>((resolve) => {
    lookup('example.com', { all: true }, (...args) => resolve(args));
  });

  assert.equal(result[0], null);
  assert.deepEqual(result[1], addresses);
});

test('pinned lookup supports legacy single-address callback shape', async () => {
  const lookup = createPinnedLookup(addresses);
  const result = await new Promise<unknown[]>((resolve) => {
    lookup('example.com', { family: 4 }, (...args) => resolve(args));
  });

  assert.equal(result[0], null);
  assert.equal(result[1], '93.184.216.34');
  assert.equal(result[2], 4);
});

test('direct reads reject incomplete, oversized and timed-out bodies without caching missing rules', { timeout: 5000 }, async (t) => {
  const saved = { robotsEnabled: config.robotsEnabled, maxResponseBytes: config.maxResponseBytes };
  config.robotsEnabled = false;
  config.maxResponseBytes = 256;
  t.after(() => Object.assign(config, saved));

  let policy = 'unavailable';
  let documentReads = 0;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    if (req.url === '/robots.txt') {
      if (policy === 'unavailable') res.writeHead(503).end();
      else if (policy === 'incomplete') res.writeHead(200, { 'Content-Length': 500 }).end('User-agent: *');
      else if (policy === 'oversized') res.end('#'.repeat(257));
      else if (policy === 'absent') res.writeHead(404).end();
      else res.end('User-agent: *\nDisallow: /blocked\n');
      return;
    }
    documentReads++;
    if (req.url === '/cut') res.writeHead(200, { 'Content-Length': 256 }).end('incomplete');
    else if (req.url === '/slow') res.write('first chunk');
    else res.end('x'.repeat(req.url === '/large' ? 257 : 256));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  // Only the transport is local; use real Node response streams and abort handling.
  const request = http.request;
  const deadline = new AbortController();
  const intercept = t.mock.method(http, 'request', (options: http.RequestOptions, receive: (res: http.IncomingMessage) => void) =>
    request({ host: '127.0.0.1', port: address.port, path: options.path, signal: options.signal, agent: false }, (res) => {
      receive(res);
      if (options.path === '/slow') res.once('data', () => deadline.abort());
    }),
  );
  syncBuiltinESMExports();
  t.after(() => {
    intercept.mock.restore();
    syncBuiltinESMExports();
  });

  const fetch = (path: string) => fetchDirect(`http://93.184.216.34${path}`, 1000, false);
  assert.equal((await fetch('/complete')).content?.length, 256);
  assert.equal((await fetch('/cut')).outcome, 'network_error');
  const large = await fetch('/large');
  assert.equal(large.outcome, 'network_error');
  assert.match(large.reason ?? '', /exceeded 256 bytes/);
  assert.equal(large.content, undefined);

  config.robotsEnabled = true;
  const reads = documentReads;
  for (policy of ['unavailable', 'incomplete', 'oversized', 'deny']) {
    assert.equal((await fetch('/blocked')).outcome, 'policy_denied', policy);
  }
  assert.equal(documentReads, reads);
  assert.equal((await fetch('/allowed')).outcome, 'success');
  policy = 'absent';
  assert.equal((await fetch(':8081/allowed')).outcome, 'success');

  config.robotsEnabled = false;
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const slow = await fetch('/slow');
  assert.equal(slow.outcome, 'network_error');
  assert.match(slow.reason ?? '', /abort|timeout|timed out/i);
});
