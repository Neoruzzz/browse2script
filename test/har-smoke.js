'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { analyze } = require('../scripts/lib/analyze');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'b2s-runs', 'har-smoke');
const HAR = path.join(OUT, 'flow.har');

function entry(index, url, method, status, mimeType, text, extra = {}) {
  return {
    startedDateTime: new Date(Date.now() + index * 10).toISOString(),
    time: 10,
    request: {
      method,
      url,
      httpVersion: 'HTTP/1.1',
      headers: [
        { name: 'User-Agent', value: 'Mozilla/5.0 Test' },
        { name: 'Accept', value: '*/*' },
        ...(extra.cookie ? [{ name: 'Cookie', value: extra.cookie }] : []),
        ...(extra.requestHeaders || []),
      ],
      cookies: [],
      queryString: [],
      headersSize: -1,
      bodySize: -1,
      ...(extra.postData ? { postData: { mimeType: 'application/json', text: JSON.stringify(extra.postData) } } : {}),
    },
    response: {
      status,
      statusText: status === 200 ? 'OK' : 'Created',
      httpVersion: 'HTTP/1.1',
      headers: [
        { name: 'Content-Type', value: mimeType },
        ...(extra.responseHeaders || []),
      ],
      cookies: [],
      content: { size: text.length, mimeType, text, encoding: 'utf8' },
      redirectURL: '',
      headersSize: -1,
      bodySize: text.length,
    },
    cache: {},
    timings: { send: 1, wait: 5, receive: 4 },
    _resourceType: extra.resourceType || 'XHR',
    serverIPAddress: '127.0.0.1',
  };
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const har = {
    log: {
      version: '1.2',
      creator: { name: 'browse2script test', version: '1.0' },
      entries: [
        entry(0, 'https://example.test/', 'GET', 200, 'text/html', '<html><body>app</body></html>', { resourceType: 'Document', responseHeaders: [{ name: 'cf-ray', value: 'test-ray' }] }),
        entry(1, 'https://example.test/api/login', 'POST', 200, 'application/json', '{"ok":true,"token":"tok_123456"}', {
          cookie: 'visitor=first',
          postData: { email: 'user@example.com', password: 'secret123' },
          responseHeaders: [{ name: 'Set-Cookie', value: 'session=sess_abcdef; Path=/; HttpOnly' }],
        }),
        entry(2, 'https://example.test/api/items', 'GET', 200, 'application/json', '{"items":[{"id":1}]}', {
          cookie: 'visitor=first; session=sess_abcdef',
        }),
        entry(3, 'https://example.test/app.js', 'GET', 200, 'application/javascript', 'fetch("/api/items"); // /api/hidden', { resourceType: 'Script' }),
      ],
    },
  };
  fs.writeFileSync(HAR, JSON.stringify(har, null, 2));

  const result = analyze({ input: HAR, outDir: path.join(OUT, 'analysis'), includeSecrets: true });
  const report = fs.readFileSync(path.join(OUT, 'analysis', 'report.md'), 'utf8');
  const plan = fs.readFileSync(path.join(OUT, 'analysis', 'plan.md'), 'utf8');
  const inventory = JSON.parse(fs.readFileSync(path.join(OUT, 'analysis', 'inventory.json'), 'utf8'));
  const bundles = JSON.parse(fs.readFileSync(path.join(OUT, 'analysis', 'bundles', 'index.json'), 'utf8'));

  assert(report.includes('/api/items'), 'HAR endpoint analyzed');
  assert(report.includes('/api/login'), 'HAR login analyzed');
  assert(inventory.stats.actions === 0, 'HAR has no actions');
  assert(inventory.antiBot.detected, 'HAR anti-bot marker detected');
  assert(plan.includes('Cloudflare'), 'plan explains Cloudflare');
  assert(plan.includes('No semantic actions were captured'), 'plan warns about missing actions');
  assert(plan.includes('Choose an implementation approach'), 'plan has approach chooser');
  assert(bundles.bundles.some((bundle) => bundle.url.endsWith('/app.js')), 'HAR bundle extracted');
  assert(fs.existsSync(path.join(OUT, 'analysis', 'secrets.env')), 'HAR secrets extracted');
  assert(result.counts.http >= 4, 'HAR HTTP rows');

  console.log('HAR PASS');
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
