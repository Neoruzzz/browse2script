'use strict';

/**
 * Implementation approaches. This is not a code generator: the agent writes the
 * script manually. These entries help the agent explain tradeoffs and ask the
 * user which approach they want.
 */
const APPROACHES = [
  {
    id: 'browser-js',
    alias: 'playwright-js',
    label: 'Browser automation — JavaScript',
    kind: 'browser',
    language: 'JavaScript / TypeScript',
    detection: 'high',
    requires: 'Playwright (or another browser automation harness)',
    bestFor: 'High-detection sites, JavaScript apps, WebSockets, login and anti-bot pages.',
    notes: 'Needs a real browser. Slower and much more expensive to scale than HTTP, but closest to what the user did.',
  },
  {
    id: 'browser-py',
    alias: 'playwright-python',
    label: 'Browser automation — Python',
    kind: 'browser',
    language: 'Python',
    detection: 'high',
    requires: 'Playwright for Python (or another browser automation harness)',
    bestFor: 'High-detection sites in a Python project.',
    notes: 'Needs a real browser. Slower and heavier than HTTP; use when the site actually requires it.',
  },
  {
    id: 'http-python',
    alias: 'curl-cffi',
    label: 'HTTP only — Python (browser-like TLS)',
    kind: 'http',
    language: 'Python',
    detection: 'medium',
    requires: 'An HTTP client with browser-like TLS, for example curl-cffi',
    bestFor: 'Medium-detection APIs: no JS challenge, but fingerprint/header checks exist. Cheaper to scale than a browser.',
    notes: 'Not a browser and not magic stealth: it impersonates browser TLS/headers. Signed requests, JS challenges and captchas can still block it.',
  },
  {
    id: 'http-rust',
    alias: 'rust',
    label: 'HTTP only — Rust (plain reqwest)',
    kind: 'http',
    language: 'Rust',
    detection: 'low',
    requires: 'An HTTP client such as reqwest',
    bestFor: 'Low-detection APIs inside a Rust service or CLI; cheapest to scale.',
    notes: 'No page JavaScript. TLS fingerprint differs from a real browser; not suitable for medium/high detection.',
  },
  {
    id: 'http-node',
    alias: 'node-fetch',
    label: 'HTTP only — Node (plain fetch)',
    kind: 'http',
    language: 'JavaScript / TypeScript',
    detection: 'low',
    requires: 'Node 18+ native fetch or another HTTP client',
    bestFor: 'Low-detection APIs inside a Node service; cheapest to scale.',
    notes: 'No page JavaScript. TLS fingerprint differs from a real browser; not suitable for medium/high detection.',
  },
  {
    id: 'hybrid',
    alias: 'hybrid',
    label: 'Hybrid — browser for login, HTTP for API',
    kind: 'hybrid',
    language: 'Any',
    detection: 'high',
    requires: 'A browser automation tool plus an HTTP client',
    bestFor: 'Sites where login or a challenge needs a browser, but the useful API can be replayed over HTTP afterwards.',
    notes: 'The agent must extract cookies/tokens from the browser session and pass them to the HTTP client. More moving parts, but scales better than full browser automation for bulk work.',
  },
];

const ALIASES = new Map();
for (const item of APPROACHES) {
  ALIASES.set(item.id, item.id);
  ALIASES.set(item.alias, item.id);
}
ALIASES.set('playwright', 'browser-js');
ALIASES.set('js', 'browser-js');
ALIASES.set('python', 'browser-py');
ALIASES.set('curl', 'http-python');
ALIASES.set('curl-cffi', 'http-python');
ALIASES.set('reqwest', 'http-rust');
ALIASES.set('node', 'http-node');
ALIASES.set('fetch', 'http-node');

function normalizeApproach(value) {
  return ALIASES.get(String(value || '').trim().toLowerCase()) || String(value || '').trim().toLowerCase();
}

function approachById(id) {
  const normalized = normalizeApproach(id);
  return APPROACHES.find((item) => item.id === normalized) || null;
}

function recommendApproaches(inventory) {
  const stats = (inventory && inventory.stats) || {};
  const replayability = (inventory && inventory.replayability) || [];
  const browserRequired = replayability.filter((item) => item.verdict === 'browser-required');
  const hasActions = Number(stats.steps || 0) > 1;
  const hasWebSockets = Number(stats.websockets || 0) > 0;
  const hasSecrets = Number(stats.secrets || 0) > 0;
  const hasCsrf = replayability.some((item) => (item.reasons || []).some((reason) => /csrf/i.test(reason)));
  const antiBot = (inventory && inventory.antiBot) || {};
  const antiBotDetected = !!antiBot.detected;
  const reasons = [];

  const browserNeeded = hasActions || hasWebSockets || browserRequired.length > 0 || antiBotDetected;
  if (hasActions) reasons.push('the capture contains user actions, not just HTTP requests');
  if (hasWebSockets) reasons.push('the session uses WebSockets');
  if (browserRequired.length) reasons.push(`${browserRequired.length} endpoint(s) have browser-only markers`);
  if (antiBotDetected) reasons.push(`anti-bot providers detected: ${(antiBot.providers || []).map((item) => item.name).join(', ')}`);
  if (hasSecrets || hasCsrf) reasons.push('the flow uses auth/cookies/CSRF, so treat it as at least medium detection');

  // Priority order: HTTP is much cheaper to scale than a browser. Use a browser
  // only when the capture (or the site) actually requires it.
  const detectionLevel = (browserRequired.length || antiBotDetected)
    ? 'high'
    : (hasActions || hasWebSockets ? 'high' : (hasSecrets || hasCsrf ? 'medium' : 'low'));

  const recommended = [];
  if (browserNeeded) {
    const browserReason = antiBotDetected
      ? 'high detection / anti-bot markers; browser replay is the reliable baseline'
      : 'actions/WebSockets require browser replay';
    recommended.push({ id: 'browser-js', label: 'Browser automation — JavaScript', reason: browserReason });
    recommended.push({ id: 'browser-py', label: 'Browser automation — Python', reason: 'same, Python project' });
    if (!browserRequired.length) {
      recommended.push({ id: 'hybrid', label: 'Hybrid — browser login + HTTP API', reason: 'only helps if the useful work is API calls after login; it does not reproduce clicks' });
    }
    if (!browserRequired.length && !hasActions) {
      recommended.push({ id: 'http-python', label: 'HTTP only — Python (browser-like TLS)', reason: 'possible if the site tolerates HTTP; much cheaper to scale' });
    }
  } else if (detectionLevel === 'medium') {
    recommended.push({ id: 'http-python', label: 'HTTP only — Python (browser-like TLS)', reason: 'medium detection: browser-like TLS/headers, still much cheaper than a browser' });
    recommended.push({ id: 'browser-js', label: 'Browser automation — JavaScript', reason: 'fallback if HTTP starts getting blocked' });
    recommended.push({ id: 'hybrid', label: 'Hybrid — browser login + HTTP API', reason: 'browser for the auth/challenge, HTTP for bulk work' });
  } else {
    recommended.push({ id: 'http-node', label: 'HTTP only — Node (plain fetch)', reason: 'low detection: simplest and cheapest to scale' });
    recommended.push({ id: 'http-rust', label: 'HTTP only — Rust (plain reqwest)', reason: 'low detection: cheapest for a Rust service' });
    recommended.push({ id: 'http-python', label: 'HTTP only — Python (browser-like TLS)', reason: 'low/medium detection; safer HTTP client than plain fetch' });
    recommended.push({ id: 'browser-js', label: 'Browser automation — JavaScript', reason: 'fallback if the site changes or starts blocking HTTP' });
  }

  return {
    browserNeeded,
    hasActions,
    hasWebSockets,
    hasSecrets,
    hasCsrf,
    browserRequiredCount: browserRequired.length,
    detectionLevel,
    scalingNote: 'HTTP is much cheaper to scale than launching browsers. Use HTTP for low/medium detection; switch to a browser only for high detection, JS challenges, or actions that must be reproduced.',
    reasons,
    recommended,
    all: APPROACHES,
  };
}

module.exports = { APPROACHES, normalizeApproach, approachById, recommendApproaches };
