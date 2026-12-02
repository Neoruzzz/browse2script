'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  ensureDir, writeJson, writeFile, truncate, slug, mask, envName, nowIso,
} = require('./util');
const { recommendApproaches } = require('./approaches');
const { parseHar, isHar } = require('./har');

const ASSET_TYPES = new Set([
  'Image', 'Stylesheet', 'Script', 'Font', 'Media', 'Manifest', 'Other', 'Prefetch', 'SignedExchange', 'Ping',
]);

const SECRET_HEADER_RE = /^(authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-csrf-token|x-xsrf-token|csrf-token|xsrf-token|x-access-token)$/i;
const SECRET_KEY_RE = /(token|secret|password|passwd|api[-_]?key|session|csrf|xsrf|auth)/i;
const BROWSER_ONLY_RE = /(cf_clearance|__cf_bm|cf-ray|datadome|akamai|incapsula|_abck|bm_sz|recaptcha|hcaptcha|turnstile|x-signature|x-signed|signed|challenge)/i;

function parseInput(input) {
  const resolved = path.resolve(input);
  const stat = fs.statSync(resolved);
  const file = stat.isDirectory() ? path.join(resolved, 'session.jsonl') : resolved;
  const raw = fs.readFileSync(file, 'utf8');
  let rows;
  try {
    const parsed = JSON.parse(raw);
    if (isHar(parsed)) rows = parseHar(parsed);
  } catch {
    // Not a single JSON document; fall through to JSONL.
  }
  if (!rows) {
    rows = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  }

  // Normalize the older chromium-cdp-sniffer JSONL shape.
  for (const row of rows) {
    if (row.type === 'http' && !row.ts && row.wallTime) row.ts = row.wallTime * 1000;
    if (row.type === 'websocket') {
      if (!row.ts && row.timestamp) row.ts = row.timestamp * 1000;
      if (!row.event && row.method) row.event = String(row.method).replace('Network.webSocket', '');
    }
  }
  return { file, dir: path.dirname(file), rows };
}

function header(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const wanted = String(name).toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) return headers[key];
  }
  return null;
}

function headerNames(headers) {
  if (!headers || typeof headers !== 'object') return [];
  return Object.keys(headers);
}

function redactHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const key of Object.keys(headers)) {
    out[key] = SECRET_HEADER_RE.test(key) ? mask(headers[key]) : truncate(headers[key], 300);
  }
  return out;
}

function decodeBody(record) {
  const response = record && record.response;
  if (!response || !response.body) return '';
  try {
    if (response.bodyEncoding === 'base64') {
      const bytes = Buffer.from(response.body, 'base64');
      const text = bytes.toString('utf8');
      // Binary payloads are not useful as text; keep a short marker.
      return /[\u0000-\u0008\u000E-\u001F]/.test(text.slice(0, 1000)) ? `[binary ${bytes.length} bytes]` : text;
    }
    return response.body;
  } catch {
    return '';
  }
}

function parseBody(body) {
  if (!body) return null;
  if (typeof body === 'object') return body;
  const text = String(body);
  try { return JSON.parse(text); } catch { /* not JSON */ }
  try {
    const params = new URLSearchParams(text);
    const out = {};
    let any = false;
    params.forEach((value, key) => { out[key] = value; any = true; });
    return any ? out : null;
  } catch {
    return null;
  }
}

function keysDeep(value, depth = 2, prefix = '') {
  const out = [];
  if (!value || typeof value !== 'object' || depth < 0) return out;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 3)) out.push(...keysDeep(item, depth - 1, prefix));
    return out;
  }
  for (const key of Object.keys(value)) {
    const full = prefix ? `${prefix}.${key}` : key;
    out.push(full);
    if (depth > 0) out.push(...keysDeep(value[key], depth - 1, full));
  }
  return out;
}

function normalizePath(pathname) {
  return String(pathname || '/')
    .split('/')
    .map((part) => {
      if (!part) return part;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)) return '{uuid}';
      if (/^[0-9a-f]{16,}$/i.test(part)) return '{hex}';
      if (/^\d+$/.test(part)) return '{id}';
      if (/^[A-Za-z0-9_-]{24,}$/.test(part) && /[A-Z]/.test(part) && /[a-z]/.test(part) && /\d/.test(part)) return '{id}';
      return part;
    })
    .join('/') || '/';
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return ''; }
}

function isEssential(record) {
  if (!record || !record.request) return false;
  const type = record.resourceType || '';
  if (!ASSET_TYPES.has(type)) return true;
  if ((record.request.method || 'GET').toUpperCase() !== 'GET') return true;
  const contentType = String((record.response && record.response.mimeType) || header(record.response && record.response.headers, 'content-type') || '');
  if (/json|graphql/.test(contentType)) return true;
  try {
    const pathname = new URL(record.request.url).pathname;
    return /\/(api|graphql|rpc|rest)\//i.test(pathname);
  } catch {
    return false;
  }
}

function parseJsonBody(record) {
  return parseBody(record.postData || (record.request && record.request.postData));
}

function compactElement(el) {
  if (!el) return null;
  return {
    tag: el.tag,
    id: el.id,
    name: el.name,
    type: el.type,
    role: el.role,
    accName: el.accName,
    label: el.label,
    placeholder: el.placeholder,
    testId: el.testId,
    text: el.text ? truncate(el.text, 120) : null,
    selector: el.selector,
    cssPath: el.cssPath,
    href: el.href,
    rect: el.rect,
    visible: el.visible,
    disabled: el.disabled,
    attrs: el.attrs || null,
    outerHTML: el.outerHTML ? truncate(el.outerHTML, 1000) : null,
    frameUrl: el.url || null,
  };
}

function cssEscape(value) {
  return String(value || '').replace(/["\\]/g, '\\$&');
}

function locatorFor(el) {
  if (!el) return { strategy: 'css', value: 'body' };
  if (el.testId) return { strategy: 'testid', value: el.testId };

  // Form controls: Playwright's accessible name for an input/select is not the
  // `name` attribute. Prefer a real label/placeholder/id/name selector.
  const formControl = ['input', 'textarea', 'select'].includes(el.tag);
  if (formControl) {
    if (el.label) return { strategy: 'label', value: el.label };
    if (el.placeholder) return { strategy: 'placeholder', value: el.placeholder };
    if (el.id && !/^\d/.test(el.id) && el.id.length <= 80) return { strategy: 'id', value: `#${cssEscape(el.id)}` };
    if (el.name) return { strategy: 'css', value: `[name="${cssEscape(el.name)}"]` };
    if (el.role && el.accName) return { strategy: 'role', role: el.role, name: el.accName };
    if (el.selector) return { strategy: 'css', value: el.selector };
    return { strategy: 'css', value: el.cssPath || el.tag || 'body' };
  }

  if (el.role && el.accName && el.accName.length <= 80 && el.visible !== false) {
    return { strategy: 'role', role: el.role, name: el.accName };
  }
  if (el.id && !/^\d/.test(el.id) && el.id.length <= 80) return { strategy: 'id', value: `#${cssEscape(el.id)}` };
  if (el.label) return { strategy: 'label', value: el.label };
  if (el.placeholder) return { strategy: 'placeholder', value: el.placeholder };
  if (el.name) return { strategy: 'css', value: `[name="${cssEscape(el.name)}"]` };
  if (el.text && ['button', 'a', 'summary', 'label'].includes(el.tag) && el.text.length <= 80) {
    return { strategy: 'text', value: el.text };
  }
  if (el.selector) return { strategy: 'css', value: el.selector };
  return { strategy: 'css', value: el.cssPath || el.tag || 'body' };
}

function actionStep(action) {
  const el = action.element || {};
  const step = {
    type: null,
    ts: action.ts,
    actionId: action.id,
    locator: locatorFor(el),
    element: compactElement(el),
    frameUrl: action.url || null,
    frameSelector: (action.frame && action.frame.selector) || null,
    isTop: action.frame ? !!action.frame.top : null,
  };
  switch (action.kind) {
    case 'click':
      step.type = 'click';
      step.button = action.button === 2 ? 'right' : 'left';
      break;
    case 'contextmenu':
      step.type = 'click';
      step.button = 'right';
      break;
    case 'dblclick':
      step.type = 'dblclick';
      break;
    case 'input':
      if (el.tag === 'select') {
        step.type = 'select';
        step.value = el.value;
      } else if (el.type === 'checkbox' || el.type === 'radio') {
        step.type = el.checked ? 'check' : 'uncheck';
      } else if (el.type === 'file') {
        step.type = 'setInputFiles';
        step.files = el.files || [];
      } else if (el.secret) {
        step.type = 'fill';
        step.secret = true;
        step.valueLength = el.valueLength || 0;
      } else {
        step.type = 'fill';
        step.value = el.value ?? '';
      }
      break;
    case 'change':
      if (el.tag === 'select') {
        step.type = 'select';
        step.value = el.value;
        step.selected = el.selectedOptions || [];
      } else if (el.type === 'checkbox' || el.type === 'radio') {
        step.type = el.checked ? 'check' : 'uncheck';
      } else if (el.type === 'file') {
        step.type = 'setInputFiles';
        step.files = el.files || [];
      } else {
        step.type = 'fill';
        if (el.secret) { step.secret = true; step.valueLength = el.valueLength || 0; }
        else step.value = el.value ?? '';
      }
      break;
    case 'keydown':
      step.type = 'press';
      step.key = action.key;
      step.modifiers = {
        ctrl: !!action.ctrl,
        alt: !!action.alt,
        shift: !!action.shift,
        meta: !!action.meta,
      };
      break;
    case 'submit':
      step.type = 'submit';
      step.form = action.form || null;
      break;
    case 'scroll':
      step.type = 'scroll';
      step.x = action.x || 0;
      step.y = action.y || 0;
      break;
    case 'pointerdown':
      step.type = 'pointerdown';
      step.x = action.x;
      step.y = action.y;
      break;
    case 'dragstart':
      step.type = 'dragstart';
      step.dataTransfer = action.dataTransfer || [];
      break;
    case 'drop':
      step.type = 'drop';
      step.x = action.x;
      step.y = action.y;
      step.dataTransfer = action.dataTransfer || [];
      break;
    case 'history':
      step.type = 'history';
      step.method = action.method;
      step.targetUrl = action.targetUrl;
      break;
    default:
      return null;
  }
  return step;
}

function buildSteps(rows) {
  const rawActions = rows.filter((r) => r.type === 'action').sort((a, b) => a.ts - b.ts);
  const netIntents = rows.filter((r) => r.type === 'netintent').sort((a, b) => a.ts - b.ts);
  const navigations = rows.filter((r) => r.type === 'navigation' && r.kind === 'frame' && !r.parentId)
    .sort((a, b) => a.ts - b.ts);
  const httpRecords = rows.filter((r) => r.type === 'http' && r.request)
    .sort((a, b) => (a.ts || 0) - (b.ts || 0));

  const clickTimes = new Map();
  for (const action of rawActions) {
    if (action.kind !== 'click' || !action.element) continue;
    const key = action.element.selector || action.element.cssPath || action.element.tag;
    if (!clickTimes.has(key)) clickTimes.set(key, []);
    clickTimes.get(key).push(action.ts);
  }

  const steps = [];
  let lastInput = null;
  let lastScroll = null;
  let lastClick = null;
  let lastSubmit = null;
  let lastPress = null;

  for (const action of rawActions) {
    const el = action.element || {};
    const key = el.selector || el.cssPath || el.tag;

    if (action.kind === 'pointerdown') {
      const times = clickTimes.get(key) || [];
      if (times.some((ts) => Math.abs(ts - action.ts) < 1500)) continue; // click already covers it
      const step = actionStep(action);
      if (step) steps.push(step);
      continue;
    }
    if (action.kind === 'pointerup' || action.kind === 'pointermove' || action.kind === 'focus') continue;

    if (action.kind === 'input') {
      const step = actionStep(action);
      if (!step) continue;
      if (lastInput && lastInput.locatorKey === key && action.ts - lastInput.ts <= 1200) {
        lastInput.step.value = step.value;
        lastInput.step.secret = step.secret;
        lastInput.step.valueLength = step.valueLength;
        lastInput.step.endTs = action.ts;
      } else {
        step.locatorKey = key;
        steps.push(step);
        lastInput = { ts: action.ts, locatorKey: key, step };
      }
      continue;
    }

    if (action.kind === 'change') {
      const step = actionStep(action);
      if (!step) continue;
      if (lastInput && lastInput.locatorKey === key && action.ts - lastInput.ts <= 2000) {
        lastInput.step.value = step.value;
        lastInput.step.secret = step.secret;
        lastInput.step.valueLength = step.valueLength;
        lastInput.step.selected = step.selected;
        lastInput.step.files = step.files;
        lastInput.step.endTs = action.ts;
        lastInput.step.committed = true;
      } else {
        steps.push(step);
      }
      continue;
    }

    if (action.kind === 'click') {
      if (lastClick && lastClick.key === key && action.ts - lastClick.ts < 300) continue;
      const step = actionStep(action);
      if (!step) continue;
      lastClick = { ts: action.ts, key, step };
      steps.push(step);
      continue;
    }

    if (action.kind === 'submit') {
      if (lastClick && action.ts - lastClick.ts < 1500) continue; // click on submit already covers it
      if (lastPress && action.ts - lastPress < 1500) continue; // Enter already covers it
      if (lastSubmit && action.ts - lastSubmit < 1500) continue;
      const step = actionStep(action);
      if (step) { steps.push(step); lastSubmit = action.ts; }
      continue;
    }

    if (action.kind === 'keydown') {
      if (!action.key) continue;
      const step = actionStep(action);
      if (step) {
        steps.push(step);
        if (action.key === 'Enter') lastPress = action.ts;
      }
      continue;
    }

    if (action.kind === 'scroll') {
      const step = actionStep(action);
      if (!step) continue;
      if (lastScroll && action.ts - lastScroll.ts <= 700 && !step.element) {
        lastScroll.step.y = step.y;
        lastScroll.step.x = step.x;
        lastScroll.step.endTs = action.ts;
      } else {
        steps.push(step);
        lastScroll = { ts: action.ts, step };
      }
      continue;
    }

    const step = actionStep(action);
    if (step) steps.push(step);
  }

  // Attach navigations to the action that caused them, or insert a goto.
  const merged = steps.slice();
  let lastNavUrl = null;
  for (const nav of navigations) {
    if (!nav.url || nav.url === 'about:blank' || nav.url === lastNavUrl) continue;
    lastNavUrl = nav.url;
    let prior = null;
    for (let i = merged.length - 1; i >= 0; i--) {
      const candidate = merged[i];
      if (candidate.ts > nav.ts) continue;
      if (nav.ts - candidate.ts > 4000) break;
      if (['click', 'press', 'submit'].includes(candidate.type)) { prior = candidate; break; }
    }
    if (prior) {
      prior.resultUrl = nav.url;
      prior.navigation = true;
    } else {
      merged.push({ type: 'goto', ts: nav.ts, url: nav.url, navigation: true });
    }
  }

  merged.sort((a, b) => a.ts - b.ts);

  // A click used only to focus an input is redundant when the very next step
  // fills/selects the same element. Keeping it makes generated code noisy and
  // can trigger unexpected focus handlers.
  const locatorKey = (step) => JSON.stringify(step.locator || {});
  for (let i = 0; i < merged.length - 1; i++) {
    const current = merged[i];
    const next = merged[i + 1];
    if (current.type !== 'click') continue;
    if (!['fill', 'select', 'check', 'uncheck', 'setInputFiles'].includes(next.type)) continue;
    if (next.ts - current.ts > 2500) continue;
    if (locatorKey(current) !== locatorKey(next)) continue;
    merged.splice(i, 1);
    i--;
  }

  const firstDocument = httpRecords.find((r) => (r.resourceType === 'Document' || r.resourceType === 'XHR' || r.resourceType === 'Fetch') && r.request && String(r.request.url || '').startsWith('http'));
  const startUrl = (navigations[0] && navigations[0].url)
    || (firstDocument && firstDocument.request.url)
    || (rows.find((r) => r.type === 'page-meta' && r.url) || {}).url
    || null;
  if (startUrl && (!merged.length || merged[0].type !== 'goto')) {
    merged.unshift({ type: 'goto', ts: merged.length ? merged[0].ts - 1 : Date.now(), url: startUrl, navigation: true });
  }

  for (const step of merged) delete step.locatorKey;
  return { steps: merged, httpRecords, netIntents, navigations, startUrl };
}

function httpKey(record) {
  return `${record.cdpSessionId || ''}:${record.requestId || ''}:${record.request && record.request.url}`;
}

function summarizeHttp(record, actionId) {
  return {
    method: record.request.method,
    url: record.request.url,
    status: record.response ? record.response.status : null,
    statusText: record.response ? record.response.statusText : null,
    mimeType: record.response ? record.response.mimeType : null,
    resourceType: record.resourceType,
    actionId: actionId || null,
  };
}

function correlate(steps, httpRecords, netIntents) {
  const assignedHttp = new Set();
  const assignedIntents = new Set();
  const intents = netIntents.filter((r) => ['fetch-start', 'xhr-start', 'beacon'].includes(r.kind));

  const resolveUrl = (url, base) => {
    try { return new URL(url, base || 'http://localhost').href; } catch { return url; }
  };

  const findHttp = (url, ts) => {
    let best = null;
    let bestDelta = Infinity;
    for (const record of httpRecords) {
      if (assignedHttp.has(httpKey(record))) continue;
      if (!record.request || record.request.url !== url) continue;
      const delta = Math.abs((record.ts || 0) - ts);
      if (delta < bestDelta && delta < 4000) { best = record; bestDelta = delta; }
    }
    if (best) return best;
    // Fall back to path match for URLs with cache-busting query changes.
    let bestPath = null;
    let bestPathDelta = Infinity;
    let targetPath = '';
    try { targetPath = new URL(url).pathname; } catch { return null; }
    for (const record of httpRecords) {
      if (assignedHttp.has(httpKey(record))) continue;
      if (!record.request) continue;
      let pathname = '';
      try { pathname = new URL(record.request.url).pathname; } catch { continue; }
      if (pathname !== targetPath) continue;
      const delta = Math.abs((record.ts || 0) - ts);
      if (delta < bestPathDelta && delta < 4000) { bestPath = record; bestPathDelta = delta; }
    }
    return bestPath;
  };

  const isTriggerClick = (step) => {
    const element = step.element || {};
    const tag = String(element.tag || '').toLowerCase();
    const type = String(element.type || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select') return false;
    if (tag === 'input' && !['submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file'].includes(type)) return false;
    return true;
  };

  const hasIntents = intents.length > 0;
  const triggerTimes = steps
    .filter((step) => ['click', 'dblclick', 'press', 'submit', 'drop'].includes(step.type))
    .map((step) => step.ts)
    .sort((a, b) => a - b);
  const nextTriggerAfter = (ts) => {
    for (const trigger of triggerTimes) if (trigger > ts + 1) return trigger;
    return Infinity;
  };

  for (const step of steps) {
    if (!['click', 'dblclick', 'fill', 'select', 'check', 'uncheck', 'setInputFiles', 'press', 'submit', 'goto', 'drop'].includes(step.type)) continue;
    if ((step.type === 'click' || step.type === 'dblclick') && !isTriggerClick(step)) continue;

    const windowEnd = step.ts + (step.type === 'goto'
      ? 12000
      : (['fill', 'select', 'check', 'uncheck', 'setInputFiles'].includes(step.type) ? 1500 : 2500));
    // Do not steal requests that happen after the next user action.
    const cutoff = nextTriggerAfter(step.ts);
    const found = [];

    for (const intent of intents) {
      if (assignedIntents.has(intent.id)) continue;
      if (intent.ts < step.ts - 100 || intent.ts > windowEnd || intent.ts >= cutoff) continue;
      const absolute = resolveUrl(intent.requestUrl, intent.url || step.frameUrl);
      const record = findHttp(absolute, intent.ts);
      if (!record) continue;
      if (step.type === 'goto' && record.resourceType !== 'Document') continue;
      assignedIntents.add(intent.id);
      assignedHttp.add(httpKey(record));
      found.push({ ...summarizeHttp(record, step.actionId), intentId: intent.id, requestBody: truncate(intent.body || '', 500) });
      if (found.length >= 10) break;
    }

    if (!found.length) {
      // Fall back to a time window only for navigation and form submissions,
      // or when the page has no fetch/XHR intents at all. Otherwise a click on
      // a text input would steal the requests of the next real action.
      const allowFallback = step.type === 'goto'
        || step.type === 'submit'
        || (!hasIntents && ['click', 'dblclick', 'press', 'drop'].includes(step.type) && isTriggerClick(step));
      if (allowFallback) {
        for (const record of httpRecords) {
          if (assignedHttp.has(httpKey(record))) continue;
          if (!isEssential(record)) continue;
          if ((record.ts || 0) < step.ts - 100 || (record.ts || 0) > windowEnd || (record.ts || 0) > cutoff) continue;
          if (step.type === 'goto' && record.request.url !== step.url) continue;
          if (step.type === 'goto' && record.resourceType !== 'Document') continue;
          if (step.type !== 'goto' && step.type !== 'submit' && record.resourceType === 'Document') continue;
          assignedHttp.add(httpKey(record));
          found.push(summarizeHttp(record, step.actionId));
          if (found.length >= 6) break;
        }
      }
    }

    step.expect = dedupeExpect(found);
  }
}

function dedupeExpect(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = `${item.method} ${item.url} ${item.status}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function buildEndpoints(httpRecords) {
  const map = new Map();
  for (const record of httpRecords) {
    if (!record.request || !record.request.url) continue;
    let url;
    try { url = new URL(record.request.url); } catch { continue; }
    if (!/^https?:$/.test(url.protocol)) continue;
    const method = String(record.request.method || 'GET').toUpperCase();
    const normPath = normalizePath(url.pathname);
    const key = `${method} ${url.host} ${normPath}`;
    if (!map.has(key)) {
      map.set(key, {
        method,
        host: url.host,
        path: normPath,
        example: record.request.url,
        count: 0,
        essentialCount: 0,
        statuses: {},
        resourceTypes: {},
        contentTypes: {},
        queryKeys: new Set(),
        bodyKeys: new Set(),
        auth: false,
        authSchemes: new Set(),
        csrfHeaders: new Set(),
        requestCookieNames: new Set(),
        setCookieNames: new Set(),
        browserOnlyFlags: new Set(),
        initiators: new Set(),
        causedByActions: new Set(),
        firstTs: record.ts || null,
        lastTs: record.ts || null,
        requestSample: null,
        responseSample: null,
      });
    }
    const endpoint = map.get(key);
    endpoint.count++;
    if (isEssential(record)) endpoint.essentialCount++;
    const status = record.response ? String(record.response.status) : 'no-response';
    endpoint.statuses[status] = (endpoint.statuses[status] || 0) + 1;
    endpoint.resourceTypes[record.resourceType || 'unknown'] = (endpoint.resourceTypes[record.resourceType || 'unknown'] || 0) + 1;
    const contentType = record.response && (record.response.mimeType || header(record.response.headers, 'content-type'));
    if (contentType) {
      const base = String(contentType).split(';')[0];
      endpoint.contentTypes[base] = (endpoint.contentTypes[base] || 0) + 1;
    }
    for (const queryKey of url.searchParams.keys()) endpoint.queryKeys.add(queryKey);
    for (const bodyKey of keysDeep(parseJsonBody(record))) endpoint.bodyKeys.add(bodyKey);
    const requestHeaders = (record.requestExtraInfo && record.requestExtraInfo.headers) || record.request.headers || {};
    const authorization = header(requestHeaders, 'authorization');
    if (authorization) {
      endpoint.auth = true;
      endpoint.authSchemes.add(String(authorization).split(/\s+/)[0]);
    }
    const cookie = header(requestHeaders, 'cookie');
    if (cookie) {
      endpoint.auth = true;
      String(cookie).split(';').forEach((part) => {
        const name = part.split('=')[0].trim();
        if (name) {
          endpoint.requestCookieNames.add(name);
          if (BROWSER_ONLY_RE.test(name)) endpoint.browserOnlyFlags.add(name);
        }
      });
    }
    for (const name of headerNames(requestHeaders)) {
      if (/csrf|xsrf/i.test(name)) endpoint.csrfHeaders.add(name);
      if (BROWSER_ONLY_RE.test(name)) endpoint.browserOnlyFlags.add(name);
    }
    const responseHeaders = (record.responseExtraInfo && record.responseExtraInfo.headers) || (record.response && record.response.headers) || {};
    const setCookie = header(responseHeaders, 'set-cookie');
    if (setCookie) {
      String(setCookie).split(/,(?=[^;]+=[^;]+)/).forEach((part) => {
        const name = part.split('=')[0].trim();
        if (name) {
          endpoint.setCookieNames.add(name);
          if (BROWSER_ONLY_RE.test(name)) endpoint.browserOnlyFlags.add(name);
        }
      });
    }
    for (const name of headerNames(responseHeaders)) {
      if (BROWSER_ONLY_RE.test(name)) endpoint.browserOnlyFlags.add(name);
    }
    if (BROWSER_ONLY_RE.test(record.request.url)) endpoint.browserOnlyFlags.add('url-marker');
    if (record.initiator && record.initiator.type) endpoint.initiators.add(record.initiator.type);
    if (record.initiator && Array.isArray(record.initiator.stack && record.initiator.stack.callFrames)) {
      for (const frame of record.initiator.stack.callFrames.slice(0, 2)) {
        if (frame.url) endpoint.initiators.add(`${frame.functionName || '(anonymous)'}@${frame.url}:${frame.lineNumber}`);
      }
    }
    endpoint.firstTs = Math.min(endpoint.firstTs || record.ts || 0, record.ts || 0);
    endpoint.lastTs = Math.max(endpoint.lastTs || 0, record.ts || 0);
    if (!endpoint.requestSample) {
      endpoint.requestSample = {
        url: record.request.url,
        headers: redactHeaders(requestHeaders),
        body: truncate(record.postData || '', 800),
      };
    }
    if (!endpoint.responseSample && record.response) {
      endpoint.responseSample = {
        status: record.response.status,
        mimeType: record.response.mimeType,
        headers: redactHeaders(responseHeaders),
        body: truncate(decodeBody(record), 1200),
      };
    }
  }

  const endpoints = [...map.values()].map((endpoint) => ({
    ...endpoint,
    queryKeys: [...endpoint.queryKeys],
    bodyKeys: [...endpoint.bodyKeys],
    authSchemes: [...endpoint.authSchemes],
    csrfHeaders: [...endpoint.csrfHeaders],
    requestCookieNames: [...endpoint.requestCookieNames],
    setCookieNames: [...endpoint.setCookieNames],
    browserOnlyFlags: [...endpoint.browserOnlyFlags],
    initiators: [...endpoint.initiators],
    causedByActions: [...endpoint.causedByActions],
    essential: endpoint.essentialCount > 0,
  })).sort((a, b) => b.essentialCount - a.essentialCount || b.count - a.count);
  return endpoints;
}

function collectSecrets(rows, endpoints) {
  const secrets = new Map();
  const byValue = new Map();

  const add = (name, value, source) => {
    if (value === undefined || value === null) return null;
    const text = String(value);
    if (text.length < 4 || text.length > 20000) return null;
    if (byValue.has(text)) return byValue.get(text);
    let base = `B2S_${envName(name)}`;
    let env = base;
    let index = 2;
    while (secrets.has(env)) env = `${base}_${index++}`;
    const item = { env, value: text, source, masked: mask(text), length: text.length };
    secrets.set(env, item);
    byValue.set(text, env);
    return env;
  };

  for (const record of rows.filter((r) => r.type === 'http' && r.request)) {
    const requestHeaders = (record.requestExtraInfo && record.requestExtraInfo.headers) || record.request.headers || {};
    const authorization = header(requestHeaders, 'authorization');
    if (authorization) {
      add('AUTHORIZATION', authorization, 'request header Authorization');
      const parts = String(authorization).split(/\s+/);
      if (parts.length > 1) add('AUTH_TOKEN', parts.slice(1).join(' '), 'Authorization token');
    }
    const cookie = header(requestHeaders, 'cookie');
    if (cookie) {
      add('COOKIE_HEADER', cookie, 'request header Cookie');
      String(cookie).split(';').forEach((part) => {
        const eq = part.indexOf('=');
        if (eq > 0) add(`COOKIE_${part.slice(0, eq).trim()}`, part.slice(eq + 1).trim(), 'request cookie');
      });
    }
    for (const name of headerNames(requestHeaders)) {
      if (/csrf|xsrf|api[-_]?key|auth-token|access-token/i.test(name)) {
        add(name.replace(/[^A-Za-z0-9]+/g, '_'), requestHeaders[name], `request header ${name}`);
      }
    }
    const requestBody = parseJsonBody(record);
    if (requestBody && typeof requestBody === 'object') {
      for (const key of Object.keys(requestBody)) {
        if (SECRET_KEY_RE.test(key) && typeof requestBody[key] === 'string') {
          add(`BODY_${key}`, requestBody[key], `request body ${key}`);
        }
      }
    }
    const responseBody = parseBody(decodeBody(record));
    if (responseBody && typeof responseBody === 'object') {
      for (const key of Object.keys(responseBody)) {
        if (SECRET_KEY_RE.test(key) && typeof responseBody[key] === 'string') {
          add(`RESP_${key}`, responseBody[key], `response body ${key}`);
        }
      }
    }
  }

  for (const record of rows.filter((r) => r.type === 'cookies')) {
    for (const cookie of record.cookies || []) {
      if (cookie && cookie.name) add(`COOKIE_${cookie.name}`, cookie.value, 'cookie jar');
    }
  }

  for (const record of rows.filter((r) => r.type === 'storage')) {
    for (const store of ['localStorage', 'sessionStorage']) {
      const data = record[store];
      if (!data || typeof data !== 'object') continue;
      for (const key of Object.keys(data)) {
        if (SECRET_KEY_RE.test(key)) add(`${store === 'localStorage' ? 'LS' : 'SS'}_${key}`, data[key], `${store} ${key}`);
      }
    }
  }

  return { secrets, byValue, list: [...secrets.values()] };
}

function buildAuth(rows, endpoints, secrets) {
  const cookieMap = new Map();
  for (const record of rows.filter((r) => r.type === 'cookies')) {
    for (const cookie of record.cookies || []) {
      if (!cookie || !cookie.name) continue;
      if (!cookieMap.has(cookie.name)) {
        cookieMap.set(cookie.name, {
          name: cookie.name,
          domain: cookie.domain,
          path: cookie.path,
          httpOnly: !!cookie.httpOnly,
          secure: !!cookie.secure,
          sameSite: cookie.sameSite || null,
          expires: cookie.expires || null,
          valueMasked: mask(cookie.value),
          phases: new Set(),
        });
      }
      cookieMap.get(cookie.name).phases.add(record.phase);
    }
  }

  const localStorage = [];
  for (const record of rows.filter((r) => r.type === 'storage')) {
    for (const key of Object.keys(record.localStorage || {})) {
      localStorage.push({ key, origin: record.origin, masked: mask(record.localStorage[key]), length: String(record.localStorage[key] || '').length });
    }
  }

  const schemes = new Set();
  const authHeaders = new Set();
  const csrfHeaders = new Set();
  for (const endpoint of endpoints) {
    for (const scheme of endpoint.authSchemes) schemes.add(scheme);
    for (const name of endpoint.csrfHeaders) csrfHeaders.add(name);
    if (endpoint.auth) authHeaders.add('cookie/authorization');
  }

  return {
    schemes: [...schemes],
    authHeaders: [...authHeaders],
    csrfHeaders: [...csrfHeaders],
    cookies: [...cookieMap.values()].map((cookie) => ({ ...cookie, phases: [...cookie.phases] })),
    localStorage,
    secrets: secrets.list.map(({ env, source, masked, length }) => ({ env, source, masked, length })),
  };
}

function buildWebSockets(rows) {
  const map = new Map();
  for (const record of rows.filter((r) => r.type === 'websocket')) {
    const url = record.wsUrl || 'unknown';
    if (!map.has(url)) {
      map.set(url, {
        url,
        frames: 0,
        sent: 0,
        received: 0,
        handshakeStatus: null,
        firstTs: record.ts || null,
        lastTs: record.ts || null,
        requestId: record.requestId || null,
        initiator: record.initiator || null,
        samples: [],
      });
    }
    const item = map.get(url);
    item.firstTs = Math.min(item.firstTs || record.ts || 0, record.ts || 0);
    item.lastTs = Math.max(item.lastTs || 0, record.ts || 0);
    if (record.event === 'HandshakeResponseReceived' && record.response) item.handshakeStatus = record.response.status;
    const isFrame = record.event === 'FrameSent' || record.event === 'FrameReceived' || (record.direction && typeof record.payload === 'string');
    if (isFrame) {
      item.frames++;
      if (record.direction === 'sent') item.sent++;
      else item.received++;
      if (item.samples.length < 30 && typeof record.payload === 'string') {
        item.samples.push({
          direction: record.direction,
          opcode: record.opcode,
          ts: record.ts,
          payload: decodeWsPayload(record.payload),
        });
      }
    }
    if (!item.initiator && record.initiator) item.initiator = record.initiator;
  }
  return [...map.values()];
}

function decodeWsPayload(payload) {
  const text = String(payload || '');
  if (text.length > 4000) return truncate(text, 4000);
  try { return { json: JSON.parse(text) }; } catch { return { text }; }
}

function buildBundles(rows, outDir) {
  const bundleDir = ensureDir(path.join(outDir, 'bundles'));
  const index = [];
  let seq = 0;
  for (const record of rows.filter((r) => r.type === 'http' && r.request && r.response)) {
    let url;
    try { url = new URL(record.request.url); } catch { continue; }
    const pathname = url.pathname;
    const mime = String(record.response.mimeType || '');
    const isJs = /javascript|ecmascript/.test(mime) || /\.m?js($|\?)/.test(pathname);
    const isCss = /text\/css/.test(mime) || /\.css($|\?)/.test(pathname);
    if (!isJs && !isCss) continue;
    const text = decodeBody(record);
    if (!text || text.startsWith('[binary')) continue;
    const extension = isCss ? '.css' : '.js';
    const base = slug(pathname, 100);
    const file = `${String(++seq).padStart(3, '0')}-${base}${base.endsWith(extension) ? '' : extension}`;
    writeFile(path.join(bundleDir, file), text);
    const hosts = [...new Set(text.match(/https?:\/\/[A-Za-z0-9._-]+/g) || [])].slice(0, 80);
    const apiPaths = [...new Set(text.match(/["'`](\/(?:api|v\d|graphql|rest|rpc)\/[A-Za-z0-9_./-]+)/g) || [])]
      .map((s) => s.replace(/^["'`]/, ''))
      .slice(0, 150);
    const secretMarkers = [...new Set(text.match(/(api[_-]?key|secret|access[_-]?token|refresh[_-]?token|password|bearer)/gi) || [])]
      .map((s) => s.toLowerCase())
      .slice(0, 30);
    index.push({
      url: record.request.url,
      file,
      bytes: text.length,
      type: isCss ? 'css' : 'js',
      sourceMap: text.includes('sourceMappingURL='),
      hosts,
      apiPaths,
      secretMarkers,
    });
  }
  writeJson(path.join(bundleDir, 'index.json'), { generatedAt: nowIso(), bundles: index });
  return index;
}

function buildTimeline(steps, httpRecords, wsRecords) {
  const items = [];
  for (const step of steps) {
    items.push({
      ts: step.ts,
      type: 'action',
      action: step.type,
      locator: step.locator,
      element: step.element,
      value: step.secret ? null : step.value,
      secret: !!step.secret,
      resultUrl: step.resultUrl || null,
      expect: step.expect || [],
    });
  }
  for (const record of httpRecords) {
    items.push({
      ts: record.ts,
      type: 'http',
      method: record.request.method,
      url: record.request.url,
      status: record.response ? record.response.status : null,
      resourceType: record.resourceType,
      essential: isEssential(record),
    });
  }
  for (const record of wsRecords) {
    if (!record.payload) continue;
    items.push({
      ts: record.ts,
      type: 'websocket',
      wsUrl: record.wsUrl,
      direction: record.direction,
      opcode: record.opcode,
      payload: truncate(record.payload, 500),
    });
  }
  items.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return items;
}

function describeStep(step, secretValues) {
  const locator = step.locator || {};
  const label = (step.element && (step.element.accName || step.element.text))
    || locator.name
    || locator.value
    || (step.element && step.element.tag)
    || 'element';
  const caused = (step.expect || []).filter((item) => item.status && item.status >= 200)
    .map((item) => `${item.method} ${(() => { try { return new URL(item.url).pathname; } catch { return item.url; } })()} → ${item.status}`);
  const suffix = caused.length ? ` [${caused.join(', ')}]` : '';
  switch (step.type) {
    case 'goto': return `Opened ${step.url}`;
    case 'click': return `Clicked ${locator.role || (step.element && step.element.tag) || 'element'} "${label}"${step.button === 'right' ? ' (right button)' : ''}${suffix}`;
    case 'dblclick': return `Double-clicked "${label}"${suffix}`;
    case 'fill': {
      if (step.secret) return `Typed into "${label}" (${step.valueLength || 0} chars, hidden)${suffix}`;
      const value = secretValues.has(String(step.value)) ? mask(step.value) : truncate(step.value, 60);
      return `Typed "${value}" into "${label}"${suffix}`;
    }
    case 'select': return `Selected "${truncate(step.value, 40)}" in "${label}"${suffix}`;
    case 'check': return `Checked "${label}"${suffix}`;
    case 'uncheck': return `Unchecked "${label}"${suffix}`;
    case 'setInputFiles': return `Uploaded ${(step.files || []).map((f) => f.name).join(', ') || 'file'} to "${label}"${suffix}`;
    case 'press': {
      const mods = step.modifiers ? Object.entries(step.modifiers).filter(([, v]) => v).map(([k]) => k).join('+') : '';
      return `Pressed ${mods ? mods + '+' : ''}${step.key}${suffix}`;
    }
    case 'submit': return `Submitted form ${step.form && step.form.action ? step.form.action : label}${suffix}`;
    case 'scroll': return `Scrolled to y=${step.y}${suffix}`;
    case 'pointerdown': return `Pressed pointer on "${label}"${suffix}`;
    case 'dragstart': return `Started dragging "${label}"`;
    case 'drop': return `Dropped on "${label}"${suffix}`;
    default: return `${step.type} ${label}${suffix}`;
  }
}

function replayability(endpoints) {
  return endpoints.map((endpoint) => {
    let verdict = 'http-replayable';
    const reasons = [];
    if (endpoint.browserOnlyFlags.length) { verdict = 'browser-required'; reasons.push(`markers: ${endpoint.browserOnlyFlags.join(', ')}`); }
    if (endpoint.auth) reasons.push('needs captured auth/cookies');
    if (endpoint.csrfHeaders.length) reasons.push(`csrf: ${endpoint.csrfHeaders.join(', ')}`);
    if (endpoint.method !== 'GET' && !endpoint.essential) reasons.push('non-GET asset-like request');
    return {
      method: endpoint.method,
      host: endpoint.host,
      path: endpoint.path,
      verdict,
      reasons,
      statuses: endpoint.statuses,
      count: endpoint.count,
    };
  });
}

function analyze(options = {}) {
  const { file, dir, rows } = parseInput(options.input);
  const outDir = ensureDir(options.outDir || path.join(dir, 'analysis'));
  const includeSecrets = options.includeSecrets !== false;

  const sessionStart = rows.find((r) => r.type === 'session-start') || null;
  const sessionEnd = [...rows].reverse().find((r) => r.type === 'session-end') || null;
  const pageMeta = rows.filter((r) => r.type === 'page-meta');
  const storage = rows.filter((r) => r.type === 'storage');

  const { steps, httpRecords, netIntents, navigations, startUrl } = buildSteps(rows);
  correlate(steps, httpRecords, netIntents);
  const endpoints = buildEndpoints(httpRecords);
  const secrets = collectSecrets(rows, endpoints);
  const auth = buildAuth(rows, endpoints, secrets);
  const webSockets = buildWebSockets(rows);
  const bundles = buildBundles(rows, outDir);
  const antiBot = detectAntiBot(rows, endpoints, bundles);

  // Attach caused-by action ids to endpoints.
  const endpointByKey = new Map(endpoints.map((endpoint) => [`${endpoint.method} ${endpoint.host} ${endpoint.path}`, endpoint]));
  for (const step of steps) {
    for (const item of step.expect || []) {
      try {
        const url = new URL(item.url);
        const endpoint = endpointByKey.get(`${item.method} ${url.host} ${normalizePath(url.pathname)}`);
        if (endpoint && step.actionId) endpoint.causedByActions.push(step.actionId);
      } catch { /* ignore */ }
    }
  }

  // Password fields are not read by the page agent, but the password usually
  // appears in the captured login request body. Reuse that secret when the
  // length matches; otherwise leave an env placeholder for the user.
  const bodyPasswords = secrets.list.filter((secret) => /BODY_PASSWORD/i.test(secret.env));
  const usedBodyPasswords = new Set();
  let passwordIndex = 0;
  for (const step of steps) {
    if (step.type !== 'fill' || !step.secret) continue;
    const match = bodyPasswords.find((secret) => !usedBodyPasswords.has(secret.env)
      && (!step.valueLength || secret.length === step.valueLength));
    if (match) {
      step.secretRef = match.env;
      usedBodyPasswords.add(match.env);
      continue;
    }
    passwordIndex++;
    let env = passwordIndex === 1 ? 'B2S_PASSWORD' : `B2S_PASSWORD_${passwordIndex}`;
    while (secrets.secrets.has(env)) env += '_INPUT';
    step.secretRef = env;
  }

  const flow = {
    meta: {
      createdAt: nowIso(),
      startUrl,
      file,
      userAgent: (pageMeta[0] && pageMeta[0].userAgent) || null,
      viewport: (pageMeta[0] && pageMeta[0].viewport) || null,
      browser: sessionStart && sessionStart.browser ? sessionStart.browser : null,
      platform: sessionStart && sessionStart.platform ? sessionStart.platform : process.platform,
    },
    steps: steps.map((step) => ({
      type: step.type,
      ts: step.ts,
      url: step.url || null,
      locator: step.locator,
      element: step.element,
      frameUrl: step.frameUrl || null,
      frameSelector: step.frameSelector || null,
      isTop: step.isTop,
      value: step.secret ? null : step.value,
      secret: !!step.secret,
      secretRef: step.secretRef || null,
      suspiciousInput: step.secret ? false : looksLikeTestNoise(step.value, step.element),
      valueLength: step.valueLength || null,
      key: step.key || null,
      modifiers: step.modifiers || null,
      files: step.files || null,
      selected: step.selected || null,
      form: step.form || null,
      x: step.x,
      y: step.y,
      resultUrl: step.resultUrl || null,
      expect: step.expect || [],
    })),
    secrets: secrets.list.map(({ env, source, masked, length }) => ({ env, source, masked, length })),
  };

  const inventory = {
    generatedAt: nowIso(),
    source: file,
    session: {
      startedAt: sessionStart && sessionStart.capturedAt,
      endedAt: sessionEnd && sessionEnd.capturedAt,
      browser: sessionStart && sessionStart.browser,
      platform: sessionStart && sessionStart.platform,
      pages: pageMeta.map((page) => ({ url: page.url, viewport: page.viewport, userAgent: page.userAgent, timezone: page.timezone })),
    },
    stats: {
      http: httpRecords.length,
      actions: rows.filter((r) => r.type === 'action').length,
      steps: steps.length,
      websockets: webSockets.length,
      wsFrames: webSockets.reduce((sum, item) => sum + item.frames, 0),
      bundles: bundles.length,
      domSnapshots: rows.filter((r) => r.type === 'dom' && r.file).length,
      axSnapshots: rows.filter((r) => r.type === 'ax' && r.file).length,
      screenshots: rows.filter((r) => r.type === 'screenshot' && r.file).length,
      secrets: secrets.list.length,
    },
    endpoints,
    auth,
    replayability: replayability(endpoints),
    websockets: webSockets,
    bundles: bundles.map(({ file: bundleFile, url, bytes, type, sourceMap, apiPaths }) => ({ file: bundleFile, url, bytes, type, sourceMap, apiPaths })),
    antiBot,
  };

  writeJson(path.join(outDir, 'inventory.json'), inventory);
  writeJson(path.join(outDir, 'flow.json'), flow);
  writeJson(path.join(outDir, 'actions.json'), {
    generatedAt: nowIso(),
    startUrl,
    steps,
    counts: { rawActions: rows.filter((r) => r.type === 'action').length, netIntents: netIntents.length, navigations: navigations.length },
  });
  writeJson(path.join(outDir, 'websockets.json'), { generatedAt: nowIso(), websockets: webSockets });
  writeJson(path.join(outDir, 'timeline.json'), { generatedAt: nowIso(), items: buildTimeline(steps, httpRecords, rows.filter((r) => r.type === 'websocket')) });

  // A compact, chronological list of replay-relevant HTTP requests. Codegen
  // uses it instead of re-parsing the raw capture.
  const expectToAction = new Map();
  for (const step of steps) {
    for (const item of step.expect || []) {
      expectToAction.set(`${item.method} ${item.url}`, step.actionId || null);
    }
  }
  const requests = httpRecords.filter(isEssential).map((record) => {
    const requestHeaders = (record.requestExtraInfo && record.requestExtraInfo.headers) || record.request.headers || {};
    const responseHeaders = (record.responseExtraInfo && record.responseExtraInfo.headers) || (record.response && record.response.headers) || {};
    return {
      ts: record.ts || null,
      method: record.request.method,
      url: record.request.url,
      resourceType: record.resourceType,
      headers: includeSecrets ? requestHeaders : redactHeaders(requestHeaders),
      body: includeSecrets ? (record.postData || null) : null,
      status: record.response ? record.response.status : null,
      statusText: record.response ? record.response.statusText : null,
      mimeType: record.response ? record.response.mimeType : null,
      responseHeaders: includeSecrets ? responseHeaders : redactHeaders(responseHeaders),
      responseBody: includeSecrets ? truncate(decodeBody(record), 4000) : null,
      actionId: expectToAction.get(`${record.request.method} ${record.request.url}`) || null,
      browserOnlyFlags: [...new Set(headerNames(requestHeaders).filter((name) => BROWSER_ONLY_RE.test(name)))],
    };
  });
  const requestsJson = JSON.stringify({ generatedAt: nowIso(), startUrl, requests }, null, 2) + '\n';
  if (includeSecrets) writeFile(path.join(outDir, 'requests.json'), requestsJson, 0o600);
  else writeFile(path.join(outDir, 'requests.json'), requestsJson);

  // Playwright can start with the captured authenticated state.
  if (includeSecrets) {
    const cookieRecords = rows.filter((r) => r.type === 'cookies');
    const latestCookies = cookieRecords.length ? cookieRecords[cookieRecords.length - 1].cookies || [] : [];
    const origins = new Map();
    for (const record of storage) {
      if (!record.origin) continue;
      if (!origins.has(record.origin)) origins.set(record.origin, { origin: record.origin, localStorage: [] });
      const origin = origins.get(record.origin);
      for (const key of Object.keys(record.localStorage || {})) {
        origin.localStorage.push({ name: key, value: String(record.localStorage[key] ?? '') });
      }
    }
    const storageState = {
      cookies: latestCookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path || '/',
        expires: cookie.expires,
        httpOnly: !!cookie.httpOnly,
        secure: !!cookie.secure,
        sameSite: cookie.sameSite || 'Lax',
      })),
      origins: [...origins.values()],
    };
    writeFile(path.join(outDir, 'playwright-storage-state.json'), JSON.stringify(storageState, null, 2) + '\n', 0o600);
  }

  if (includeSecrets) {
    const lines = ['# browse2script captured credentials. Keep this file local.', '# chmod 600; never commit.'];
    for (const secret of secrets.list) {
      lines.push(`${secret.env}=${JSON.stringify(secret.value)}`);
    }
    const placeholderRefs = [...new Set(steps
      .filter((step) => step.type === 'fill' && step.secret && step.secretRef && step.secretRef.startsWith('B2S_PASSWORD'))
      .map((step) => step.secretRef))];
    if (placeholderRefs.length) {
      lines.push('# Password fields are not captured. Fill these in manually:');
      for (const ref of placeholderRefs) lines.push(`${ref}=`);
    }
    writeFile(path.join(outDir, 'secrets.env'), lines.join('\n') + '\n', 0o600);
  }

  const secretValues = new Set(secrets.list.map((item) => item.value));
  const report = buildReport({
    file, startUrl, steps, endpoints, auth, webSockets, bundles, storage,
    sessionStart, sessionEnd, pageMeta, httpRecords, rows, secrets, secretValues, includeSecrets,
  });
  writeFile(path.join(outDir, 'report.md'), report);
  const plan = buildPlan({
    startUrl, steps, endpoints, auth, webSockets, bundles, sessionStart, sessionEnd,
    pageMeta, rows, secrets, secretValues, inventory, includeSecrets,
  });
  writeFile(path.join(outDir, 'plan.md'), plan);

  return { outDir, inventory, flow, report, plan, counts: inventory.stats };
}

function urlPath(url) {
  try {
    const parsed = new URL(url);
    return parsed.pathname + (parsed.search || '');
  } catch {
    return url;
  }
}

function suggestedVariable(value) {
  const text = String(value ?? '');
  if (!text) return null;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return 'email';
  if (/^\+?[\d\s()-]{7,}$/.test(text)) return 'phone';
  if (text.length > 40) return 'value';
  return null;
}

function looksLikeTestNoise(value, element) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  if (text.length > 120) return true;
  if ((text.match(/@/g) || []).length > 1) return true;
  if (/(.)\1{4,}/.test(text)) return true;
  if (/^(asdf|qwer|zxcv|1234|aaa|xxx)$/i.test(text)) return true;
  const label = String((element && (element.accName || element.label || element.name)) || '');
  if (/email|e-mail|mail/i.test(label) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return true;
  if (/phone|tel/i.test(label) && !/^\+?[\d\s()-]{7,}$/.test(text)) return true;
  return false;
}

function planStepLine(step, secretValues) {
  const locator = step.locator || {};
  const label = (step.element && (step.element.accName || step.element.text))
    || locator.name
    || locator.value
    || (step.element && step.element.tag)
    || 'element';
  const role = locator.role || (step.element && step.element.tag) || 'element';
  const waits = (step.expect || []).map((item) => `${item.method} ${urlPath(item.url)} → ${item.status ?? '—'}`);
  const waitSuffix = waits.length ? `; wait for ${waits.join('; ')}` : '';
  switch (step.type) {
    case 'goto':
      return `Open ${step.url}${waitSuffix}`;
    case 'click':
      return `Click ${role} "${label}"${step.button === 'right' ? ' with the right mouse button' : ''}${waitSuffix}`;
    case 'dblclick':
      return `Double-click ${role} "${label}"${waitSuffix}`;
    case 'fill': {
      if (step.secret) return `Fill "${label}" with \`env:${step.secretRef || 'B2S_PASSWORD'}\` (secret, never hard-code it)${waitSuffix}`;
      const variable = suggestedVariable(step.value);
      const hint = variable ? ` (consider variable \`{{${variable}}}\`)` : '';
      return `Fill "${label}" with ${JSON.stringify(truncate(step.value, 120))}${hint}${waitSuffix}`;
    }
    case 'select':
      return `Select ${JSON.stringify(truncate(step.value, 80))} in "${label}"${waitSuffix}`;
    case 'check':
      return `Check "${label}"${waitSuffix}`;
    case 'uncheck':
      return `Uncheck "${label}"${waitSuffix}`;
    case 'setInputFiles':
      return `Upload ${(step.files || []).map((file) => `"${file.name}"`).join(', ') || '"a file"'} to "${label}" (use a real local path)${waitSuffix}`;
    case 'press': {
      const modifiers = step.modifiers ? Object.entries(step.modifiers).filter(([, value]) => value).map(([key]) => key) : [];
      return `Press ${[...modifiers, step.key || 'Enter'].join('+')}${waitSuffix}`;
    }
    case 'submit':
      return `Submit the form${waitSuffix}`;
    case 'scroll':
      return `Scroll to y=${step.y ?? 0}${waitSuffix}`;
    case 'pointerdown':
      return `Press the pointer at (${step.x ?? 0}, ${step.y ?? 0})${waitSuffix}`;
    case 'dragstart':
      return `Start dragging "${label}"`;
    case 'drop':
      return `Drop on "${label}" at (${step.x ?? 0}, ${step.y ?? 0})${waitSuffix}`;
    default:
      return `${step.type} ${label}${waitSuffix}`;
  }
}

function detectAntiBot(rows, endpoints, bundles) {
  const providers = [
    { name: 'Cloudflare', re: /cloudflare|cf[-_]?clearance|__cf_bm|cf-ray|cf_chl|turnstile/i },
    { name: 'DataDome', re: /datadome|dd_|x-datadome/i },
    { name: 'Akamai', re: /akamai|_abck|bm_sz|ak_bmsc/i },
    { name: 'Imperva/Incapsula', re: /incapsula|incap_ses|visid_incap|x-iinfo/i },
    { name: 'PerimeterX', re: /perimeterx|_px|pxhd/i },
    { name: 'CAPTCHA', re: /recaptcha|hcaptcha|turnstile|g-recaptcha/i },
  ];
  const found = new Map();
  const add = (provider, signal) => {
    if (!found.has(provider)) found.set(provider, new Set());
    found.get(provider).add(signal);
  };
  const scan = (text) => {
    const value = String(text || '');
    if (!value) return;
    for (const provider of providers) {
      if (provider.re.test(value)) add(provider.name, 'marker');
    }
  };

  for (const endpoint of endpoints) {
    for (const flag of endpoint.browserOnlyFlags || []) {
      for (const provider of providers) if (provider.re.test(flag)) add(provider.name, flag);
    }
  }
  for (const row of rows) {
    if (row.type === 'http' && row.request) {
      scan(row.request.url);
      scan(JSON.stringify(row.request.headers || {}));
      scan(JSON.stringify(row.responseExtraInfo && row.responseExtraInfo.headers || {}));
      scan(JSON.stringify(row.response && row.response.headers || {}));
      scan(String(row.response && row.response.body || '').slice(0, 5000));
    } else if (row.type === 'websocket') {
      scan(row.wsUrl);
    }
  }
  for (const bundle of bundles) {
    scan(bundle.url);
    for (const apiPath of bundle.apiPaths || []) scan(apiPath);
  }

  const list = [...found.entries()].map(([name, signals]) => ({ name, signals: [...signals] }));
  return {
    detected: list.length > 0,
    providers: list,
    notes: list.length
      ? 'Anti-bot markers detected. Do not promise a bypass; use the escalation ladder in references/anti-bot.md.'
      : 'No anti-bot markers detected in headers/URLs/bodies. The site may still challenge unknown traffic.',
  };
}

function antiBotAdvice(name) {
  switch (name) {
    case 'Cloudflare':
      return 'TLS impersonation may pass basic checks; managed challenge/Turnstile needs a browser or manual solve. cf_clearance is tied to IP + UA + session.';
    case 'DataDome':
      return 'IP score, device/browser fingerprint and behavior matter. Use a sticky residential/mobile proxy with matching geo, consistent headers, low rate, browser/hybrid for the challenge.';
    case 'Akamai':
    case 'Imperva/Incapsula':
    case 'PerimeterX':
      return 'Heavy browser fingerprinting/JS challenge. Browser automation or hybrid first; stealth HTTP is not reliable.';
    case 'CAPTCHA':
      return 'Manual solve is reliable; official test keys for development; an authorized provider only if the user accepts cost/terms. No guaranteed automatic bypass.';
    default:
      return 'Escalate from simple HTTP to stealth HTTP to browser/hybrid; test honestly.';
  }
}

function buildPlan(context) {
  const {
    startUrl, steps, endpoints, auth, webSockets, bundles, sessionStart, sessionEnd,
    pageMeta, rows, secrets, secretValues, inventory, includeSecrets,
  } = context;
  const md = [];
  const push = (line = '') => md.push(line);
  const recommendation = recommendApproaches(inventory);

  push('# Script plan — browse2script');
  push();
  push('> This file is for the human and the AI agent. Review the plan, write corrections at the bottom, then choose an implementation approach.');
  if (!Number(inventory.stats.actions || 0)) {
    push('>');
    push('> **No semantic actions were captured** (for example, a HAR import). Ask the user to describe the flow; do not invent steps.');
  }
  push();
  push('## What to build');
  push();
  push('- Goal: _fill in one sentence — what should the script do?_');
  push(`- Start URL: ${startUrl || '_not captured_'}`);
  if (sessionStart && sessionStart.browser) push(`- Browser: ${sessionStart.browser.Browser || 'Chromium'}`);
  if (sessionStart && sessionStart.capturedAt) push(`- Recorded: ${sessionStart.capturedAt} → ${sessionEnd ? sessionEnd.capturedAt : 'open'}`);
  if (pageMeta && pageMeta[0]) push(`- Viewport: ${JSON.stringify(pageMeta[0].viewport)}`);
  push(`- Captured: ${steps.length} script step(s), ${endpoints.length} endpoint(s), ${webSockets.length} WebSocket URL(s), ${bundles.length} bundle(s)`);
  push();

  push('## What the user did');
  push();
  if (!steps.length) {
    push('_No semantic actions were captured. Navigate after recording starts and repeat the flow._');
  } else {
    steps.forEach((step, index) => push(`${index + 1}. ${describeStep(step, secretValues)}`));
  }
  push();

  push('## Script plan (review this)');
  push();
  if (!steps.length) {
    push('_No steps. Add the intended flow manually or record again._');
  } else {
    steps.forEach((step, index) => {
      push(`${index + 1}. ${planStepLine(step, secretValues)}`);
      if (step.resultUrl) push(`   - The action navigates to ${step.resultUrl}`);
      if (step.element && step.frameSelector) push(`   - Inside frame: ${step.frameSelector}`);
    });
  }
  push();

  push('## Action → API map');
  push();
  const correlated = [];
  steps.forEach((step, index) => {
    for (const item of step.expect || []) {
      correlated.push({ index: index + 1, action: step.type, method: item.method, url: item.url, status: item.status });
    }
  });
  if (!correlated.length) {
    push('_No action→request correlation. The flow may be navigation-only, or the page loaded before recording started._');
  } else {
    push('| # | Action | Request | Status |');
    push('|---|---|---|---|');
    for (const row of correlated) push(`| ${row.index} | ${row.action} | ${row.method} \`${urlPath(row.url)}\` | ${row.status ?? '—'} |`);
  }
  push();

  push('## API and JS bundles');
  push();
  const essentialEndpoints = endpoints.filter((endpoint) => endpoint.essential);
  if (!essentialEndpoints.length) {
    push('_No essential HTTP endpoints captured._');
  } else {
    push('Essential endpoints:');
    for (const endpoint of essentialEndpoints) {
      push(`- **${endpoint.method} ${endpoint.host}${endpoint.path}** x${endpoint.count}; statuses ${JSON.stringify(endpoint.statuses)}${endpoint.auth ? '; auth' : ''}${endpoint.csrfHeaders.length ? `; csrf ${endpoint.csrfHeaders.join(', ')}` : ''}`);
    }
  }
  if (bundles.length) {
    push('');
    push('Extracted JS/CSS and API paths:');
    for (const bundle of bundles) {
      push(`- ${bundle.url} → \`bundles/${bundle.file}\`${bundle.sourceMap ? ' (sourcemap)' : ''}`);
      if (bundle.apiPaths && bundle.apiPaths.length) push(`  - paths: ${bundle.apiPaths.slice(0, 30).join(', ')}`);
      if (bundle.hosts && bundle.hosts.length) push(`  - hosts: ${bundle.hosts.slice(0, 10).join(', ')}`);
    }
  }
  push();

  push('## Anti-bot signals');
  push();
  const antiBot = inventory.antiBot || { detected: false, providers: [], notes: '' };
  if (antiBot.detected) {
    for (const provider of antiBot.providers) {
      push(`- **${provider.name}** — ${provider.signals.join(', ')}`);
      push(`  - ${antiBotAdvice(provider.name)}`);
    }
    push('');
    push('Only for sites the user owns or is authorized to automate. Technical access is not permission.');
    push(antiBot.notes);
    push('The script needs an escalation plan: TLS/header realism, sticky proxy/session, rate limits, manual CAPTCHA or an authorized provider, and a browser fallback. Never promise a bypass.');
  } else {
    push(antiBot.notes || 'No anti-bot markers detected.');
    push('Still test the script with low volume; unknown traffic may be challenged.');
  }
  push();

  push('## Implementation brief');
  push();
  const top = recommendation.recommended[0];
  push(`- Detection level: **${recommendation.detectionLevel}**.`);
  push(`- Recommended approach: **${top.label}** — ${top.reason}.`);
  push(`- Scaling priority: ${recommendation.scalingNote}`);
  if (recommendation.reasons.length) push(`- Why: ${recommendation.reasons.join('; ')}.`);
  push(`- The agent writes the script manually. There is no code generator; \`flow.json\`, \`requests.json\` and this plan are the source of truth.`);
  push(`- Browser-required endpoints: ${recommendation.browserRequiredCount}.`);
  push(`- WebSocket URLs: ${webSockets.length}.`);
  if (recommendation.hasSecrets) push('- Credentials are in `secrets.env`; do not hard-code them.');
  push();

  push('## Questions to confirm with the user');
  push();
  push('- Did you perform exactly these actions? Anything missing or extra?');
  push('- Are all listed endpoints in scope?');
  push('- Which values should become variables?');
  push('- Is login/2FA/captcha part of the flow, or should the script start from a saved session?');
  push('- Which implementation approach do you want?');
  push('');
  push('If the harness has an interactive question tool (for example OpenCode `question` or Claude Code `AskUserQuestion`), present these as select/multi-select options instead of a wall of text.');
  push();

  push('## Variables and secrets to confirm');
  push();
  const fills = steps.filter((step) => step.type === 'fill' && !step.secret && step.value);
  if (fills.length) {
    push('Captured input values (decide which ones should be variables):');
    for (const step of fills) {
      const variable = suggestedVariable(step.value);
      const noise = looksLikeTestNoise(step.value, step.element);
      push(`- ${step.element && (step.element.accName || step.element.label) || step.locator.value}: ${JSON.stringify(truncate(step.value, 120))}${variable ? ` → suggest \`{{${variable}}}\`` : ''}${noise ? ' ⚠ possible test input; confirm, do not remove automatically' : ''}`);
    }
    const suspicious = fills.filter((step) => looksLikeTestNoise(step.value, step.element));
    if (suspicious.length) {
      push('');
      push(`Possible test inputs: ${suspicious.length}. Ask the user whether they were intentional. Keep them in ` + '`flow.json`' + ' until the user decides; do not silently drop them.');
    }
  }
  const secretSteps = steps.filter((step) => step.secret);
  if (secretSteps.length) {
    push('Secret inputs:');
    for (const step of secretSteps) push(`- ${step.element && (step.element.accName || step.element.label) || step.locator.value}: \`env:${step.secretRef || 'B2S_PASSWORD'}\``);
  }
  const fileSteps = steps.filter((step) => step.type === 'setInputFiles');
  if (fileSteps.length) {
    push('File uploads:');
    for (const step of fileSteps) push(`- ${step.locator.value || step.element && step.element.tag}: ${(step.files || []).map((file) => file.name).join(', ') || 'file'} (replace with a real path)`);
  }
  if (auth && auth.secrets.length) {
    push(`Captured credentials: ${auth.secrets.length} (see \`secrets.env\`${includeSecrets ? '' : ', disabled'})`);
    for (const secret of auth.secrets) push(`- ${secret.env} ← ${secret.source} (${secret.masked})`);
  } else {
    push('No credentials were extracted. If the flow requires login, record it again without `--secrets 0`.');
  }
  push();

  push('## User corrections');
  push();
  push('Write corrections here, or tell the agent in chat. The agent will update `flow.json` and `plan.md`.');
  push();
  push('- [ ] Remove steps:');
  push('- [ ] Add steps:');
  push('- [ ] Replace values with variables:');
  push('- [ ] Start from an already logged-in session:');
  push('- [ ] Add waits, retries or timeouts:');
  push('- [ ] Change files, selectors or frame handling:');
  push('- [ ] Other:');
  push();

  push('## Choose an implementation approach');
  push();
  push(`Detection level: **${recommendation.detectionLevel}**.`);
  push(recommendation.scalingNote);
  push();
  push(recommendation.browserNeeded
    ? 'This capture contains actions, WebSockets or browser-only markers. A browser is required for faithful replay, but check whether the useful part is API-only and can be hybrid.'
    : 'This capture looks HTTP-only. Prefer HTTP for scaling; use a browser only if the site starts blocking or needs JavaScript.');
  if (recommendation.reasons.length) {
    for (const reason of recommendation.reasons) push(`- ${reason}`);
  }
  push();
  push('Recommended:');
  for (const item of recommendation.recommended) push(`- **${item.label}** — ${item.reason}`);
  push();
  push('All approaches:');
  for (const item of recommendation.all) {
    push(`- **${item.label}** (${item.kind}, ${item.language}) — ${item.bestFor}`);
    push(`  - requires: ${item.requires}`);
    push(`  - note: ${item.notes}`);
  }
  push();
  push('Ask the user which approach they want. Do not choose silently. If the harness has an interactive question tool, offer these as options.');
  push();

  push('## How to finish');
  push();
  push('1. User confirms the plan or writes corrections.');
  push('2. Agent updates `flow.json` and this plan if needed.');
  push('3. Agent writes the script manually in the chosen language/framework, using this plan, `flow.json`, `report.md` and `requests.json`.');
  push('4. Run the script and compare it with the captured report.');
  push('5. If it fails, check auth expiry, locators, waits, anti-bot markers and iframe handling.');
  push();
  push('There is no code generator. The source of truth is this plan plus `flow.json`, `report.md`, `requests.json` and the raw `session.jsonl`.');
  push();

  push('## Verification checklist');
  push();
  push('- [ ] The script opens the same start URL.');
  push('- [ ] Every planned action is present and in the right order.');
  push('- [ ] Expected requests return the same status codes (or the API changed intentionally).');
  push('- [ ] Secrets come from `secrets.env`, not from hard-coded strings.');
  push('- [ ] File uploads use real local paths.');
  push('- [ ] Login/2FA is either replayed or intentionally replaced with a saved session.');
  if (recommendation.browserRequiredCount) {
    push(`- [ ] ${recommendation.browserRequiredCount} endpoint(s) need a browser; do not replace them with plain HTTP.`);
  }
  push();

  push('## Known gaps');
  push();
  const noBody = rows.filter((row) => row.type === 'http' && row.response && !row.response.body && !row.response.bodyError).length;
  const bodyErrors = rows.filter((row) => row.type === 'http' && row.response && row.response.bodyError).length;
  const frameSteps = steps.filter((step) => step.isTop === false).length;
  const downloads = rows.filter((row) => row.type === 'download').length;
  const dialogs = rows.filter((row) => row.type === 'dialog').length;
  push(`- HTTP records without body: ${noBody}; body errors: ${bodyErrors}`);
  if (frameSteps) push(`- ${frameSteps} action(s) happened inside iframes; check ` + '`frameSelector` and use `page.frameLocator(...)` if needed.');
  if (downloads) push(`- ${downloads} download(s) were started; browser downloads are not reproduced by the HTTP targets.`);
  if (dialogs) push(`- ${dialogs} browser dialog(s) appeared; they are recorded but not auto-handled unless ` + '`--dismiss-dialogs` was used.');
  push('- Cached/streamed/cross-origin responses may have no body.');
  push('- The injected action agent can be detected by aggressive anti-bot scripts.');
  push('- Password input values are not read from the page; when the login request exposes the password it is stored as `B2S_BODY_PASSWORD`.');
  push();

  return md.join('\n');
}

function buildReport(context) {
  const {
    file, startUrl, steps, endpoints, auth, webSockets, bundles, storage,
    sessionStart, sessionEnd, pageMeta, httpRecords, rows, secrets, secretValues, includeSecrets,
  } = context;
  const md = [];
  const push = (line = '') => md.push(line);

  push('# browse2script report');
  push();
  push(`Source: \`${file}\``);
  if (sessionStart && sessionStart.capturedAt) push(`Captured: ${sessionStart.capturedAt} → ${sessionEnd ? sessionEnd.capturedAt : 'open'}`);
  if (sessionStart && sessionStart.browser) push(`Browser: ${sessionStart.browser.Browser || sessionStart.browser.browser || JSON.stringify(sessionStart.browser)}`);
  if (pageMeta[0]) push(`Viewport: ${JSON.stringify(pageMeta[0].viewport)} · UA: \`${truncate(pageMeta[0].userAgent, 120)}\``);
  push();

  push('## What the user did');
  push();
  if (!steps.length) {
    push('_No semantic actions were captured. The page may have loaded before the recorder attached, or actions happened in an unattached frame._');
  } else {
    steps.forEach((step, index) => push(`${index + 1}. ${describeStep(step, secretValues)}`));
  }
  push();

  push('## Requests caused by actions');
  push();
  const withExpect = steps.filter((step) => (step.expect || []).length);
  if (!withExpect.length) {
    push('_No action→request correlation. Check whether the page uses XHR/fetch or only document navigation._');
  } else {
    push('| # | Action | Method | URL | Status |');
    push('|---|---|---|---|---|');
    for (const step of withExpect) {
      const index = steps.indexOf(step) + 1;
      for (const item of step.expect) {
        push(`| ${index} | ${step.type} | ${item.method} | \`${truncate(item.url, 160)}\` | ${item.status ?? '—'} |`);
      }
    }
  }
  push();

  push('## API endpoints');
  push();
  if (!endpoints.length) {
    push('_No HTTP traffic captured._');
  } else {
    push('| Method | Host | Path | x | Statuses | Auth | CSRF | Replay |');
    push('|---|---|---|---|---|---|---|---|');
    for (const endpoint of endpoints) {
      const replay = endpoint.browserOnlyFlags.length ? 'browser-required' : (endpoint.auth ? 'session' : 'public');
      push(`| ${endpoint.method} | ${endpoint.host} | \`${endpoint.path}\` | ${endpoint.count} | ${JSON.stringify(endpoint.statuses)} | ${endpoint.auth ? 'yes' : 'no'} | ${endpoint.csrfHeaders.join(',') || '—'} | ${replay} |`);
    }
    push();
    push('### Endpoint details');
    for (const endpoint of endpoints.filter((item) => item.essential)) {
      push(`- **${endpoint.method} ${endpoint.host}${endpoint.path}** x${endpoint.count}`);
      push(`  - example: \`${truncate(endpoint.example, 220)}\``);
      push(`  - query keys: ${endpoint.queryKeys.join(', ') || '—'}`);
      push(`  - body keys: ${endpoint.bodyKeys.join(', ') || '—'}`);
      push(`  - content types: ${Object.keys(endpoint.contentTypes).join(', ') || '—'}`);
      push(`  - cookies: ${endpoint.requestCookieNames.join(', ') || '—'}${endpoint.setCookieNames.length ? `; sets: ${endpoint.setCookieNames.join(', ')}` : ''}`);
      if (endpoint.browserOnlyFlags.length) push(`  - browser-only markers: ${endpoint.browserOnlyFlags.join(', ')}`);
      if (endpoint.causedByActions.length) {
        const labels = [...new Set(endpoint.causedByActions)].map((actionId) => {
          const index = steps.findIndex((candidate) => candidate.actionId === actionId);
          return index >= 0 ? `#${index + 1}` : actionId;
        });
        push(`  - caused by steps: ${labels.join(', ')}`);
      }
    }
  }
  push();

  push('## WebSockets');
  push();
  if (!webSockets.length) {
    push('_No WebSocket traffic._');
  } else {
    for (const ws of webSockets) {
      push(`- \`${ws.url}\` frames=${ws.frames} sent=${ws.sent} received=${ws.received} handshake=${ws.handshakeStatus ?? '—'}`);
      for (const sample of ws.samples.slice(0, 6)) {
        push(`  - ${sample.direction} opcode=${sample.opcode}: \`${truncate(JSON.stringify(sample.payload), 240)}\``);
      }
    }
  }
  push();

  push('## Auth and session context');
  push();
  push(`- schemes: ${auth.schemes.join(', ') || 'none'}`);
  push(`- auth headers: ${auth.authHeaders.join(', ') || 'none'}`);
  push(`- csrf headers: ${auth.csrfHeaders.join(', ') || 'none'}`);
  if (auth.cookies.length) {
    push('- cookies:');
    for (const cookie of auth.cookies) {
      push(`  - ${cookie.name} domain=${cookie.domain} path=${cookie.path} httpOnly=${cookie.httpOnly} secure=${cookie.secure} sameSite=${cookie.sameSite || '—'} value=${cookie.valueMasked}`);
    }
  }
  if (auth.localStorage.length) {
    push('- localStorage:');
    for (const item of auth.localStorage) push(`  - ${item.key} (${item.length} chars) = ${item.masked}`);
  }
  if (auth.secrets.length) {
    push(`- extracted secrets: ${auth.secrets.length} (see \`secrets.env\`${includeSecrets ? '' : ', disabled'})`);
    for (const secret of auth.secrets) push(`  - ${secret.env} ← ${secret.source} (${secret.masked})`);
  }
  if (storage.length) {
    push(`- storage snapshots: ${storage.length} (URLs: ${[...new Set(storage.map((item) => item.origin || item.url))].slice(0, 10).join(', ')})`);
  }
  push();

  push('## Replayability');
  push();
  const browserRequired = endpoints.filter((endpoint) => endpoint.browserOnlyFlags.length);
  if (browserRequired.length) {
    push('Browser-required endpoints (anti-bot markers, signed requests, challenge cookies):');
    for (const endpoint of browserRequired) push(`- ${endpoint.method} ${endpoint.host}${endpoint.path} — ${endpoint.browserOnlyFlags.join(', ')}`);
  } else {
    push('No anti-bot markers were detected in headers or URLs.');
  }
  push();
  push('Use `plan.md` to choose an implementation approach. Browser automation is safest; HTTP-only can work for endpoints marked `http-replayable`, but TLS/JS challenges can still require a browser.');
  push();

  push('## Bundles');
  push();
  if (!bundles.length) {
    push('_No JS/CSS bodies captured. Cached, streamed or cross-origin resources may be missing._');
  } else {
    for (const bundle of bundles) {
      push(`- \`${bundle.url}\` → \`bundles/${bundle.file}\` ${bundle.bytes}B${bundle.sourceMap ? ' · sourcemap' : ''}${bundle.apiPaths.length ? ` · apis: ${bundle.apiPaths.slice(0, 12).join(', ')}` : ''}`);
    }
  }
  push();

  push('## Gaps and limits');
  push();
  const bodyErrors = httpRecords.filter((record) => record.response && record.response.bodyError).length;
  const noBody = httpRecords.filter((record) => record.response && !record.response.body && !record.response.bodyError).length;
  const isLikelyHttpTrigger = (step) => {
    if (step.type === 'submit') return true;
    if (!['click', 'dblclick'].includes(step.type)) return false;
    const element = step.element || {};
    const tag = String(element.tag || '').toLowerCase();
    const type = String(element.type || '').toLowerCase();
    if (webSockets.length && /websocket|\bws\b/i.test(`${element.accName || ''} ${element.text || ''}`)) return false;
    if (tag === 'a' || tag === 'button') return true;
    if (tag === 'input' && ['submit', 'button', 'image', 'reset'].includes(type)) return true;
    return element.role === 'button' || element.role === 'link';
  };
  const uncorrelatedSteps = steps.filter((step) => isLikelyHttpTrigger(step) && !(step.expect || []).length && !step.resultUrl);
  const frameActions = steps.filter((step) => step.isTop === false).length;
  const dialogs = rows.filter((row) => row.type === 'dialog').length;
  const downloads = rows.filter((row) => row.type === 'download').length;
  push(`- HTTP records without body: ${noBody}; body errors: ${bodyErrors}`);
  push(`- clicks/submits that look like HTTP triggers but have no correlated request: ${uncorrelatedSteps.length}`);
  if (uncorrelatedSteps.length) {
    push(`  - examples: ${uncorrelatedSteps.slice(0, 5).map((step) => describeStep(step, secretValues)).join('; ')}`);
    push('  - UI-only, navigation and WebSocket actions are excluded from this count.');
  }
  if (frameActions) push(`- actions inside iframes: ${frameActions}; generated Playwright may need a frame locator for these.`);
  push(`- dialogs: ${dialogs}; downloads: ${downloads}`);
  push(`- action capture starts when the recorder attaches; a page loaded before that can miss early actions.`);
  push(`- static bundle analysis proves strings, not reachability or authorization.`);
  push(`- password input values are not read from the page; when a login request exposes the password it is stored as \`B2S_BODY_PASSWORD\`, otherwise fill the placeholder in \`secrets.env\`.`);
  push();

  push('## Artifacts');
  push();
  push('- `report.md` — this file');
  push('- `plan.md` — implementation brief: user flow, action→API map, bundles, corrections, approaches');
  push('- `inventory.json` — endpoints, auth, replayability, stats');
  push('- `flow.json` — machine-readable replay spec');
  push('- `actions.json` — semantic steps with locators');
  push('- `timeline.json` — merged action/network timeline');
  push('- `websockets.json` — grouped frames and samples');
  push('- `bundles/` — extracted JS/CSS and `index.json`');
  const domCount = rows.filter((row) => row.type === 'dom' && row.file).length;
  const axCount = rows.filter((row) => row.type === 'ax' && row.file).length;
  if (domCount || axCount) push(`- DOM/AX snapshots: ${domCount} HTML + ${axCount} accessibility trees (in the run directory)`);
  const shotCount = rows.filter((row) => row.type === 'screenshot' && row.file).length;
  if (shotCount) push(`- Screenshots: ${shotCount} PNG (in the run directory)`);
  if (includeSecrets) push('- `secrets.env` — captured credentials, mode 0600, never commit');
  push();
  push('Next: read `plan.md`, confirm the actions with the user, and choose an implementation approach.');
  push();

  return md.join('\n');
}

module.exports = {
  analyze,
  isEssential,
  normalizePath,
  header,
  decodeBody,
  parseBody,
};
