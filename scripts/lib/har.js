'use strict';

/**
 * Convert a HAR 1.2 export into the internal capture row shape.
 *
 * HAR gives requests and responses, not semantic actions. The analyzer will
 * report that actions were not captured; the agent must ask the user to
 * describe the flow.
 */
function headerObject(headers) {
  const out = {};
  if (!Array.isArray(headers)) return out;
  for (const header of headers) {
    if (!header || !header.name) continue;
    out[header.name] = String(header.value ?? '');
  }
  return out;
}

function cookiesHeader(cookies) {
  if (!Array.isArray(cookies) || !cookies.length) return null;
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

function guessResourceType(entry, mimeType, url) {
  const typeMap = {
    document: 'Document',
    xhr: 'XHR',
    fetch: 'Fetch',
    script: 'Script',
    stylesheet: 'Stylesheet',
    image: 'Image',
    font: 'Font',
    websocket: 'WebSocket',
    media: 'Media',
    manifest: 'Manifest',
    other: 'Other',
  };
  if (entry && entry._resourceType) {
    const raw = String(entry._resourceType).toLowerCase();
    if (typeMap[raw]) return typeMap[raw];
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
  const mime = String(mimeType || '').toLowerCase();
  const path = String(url || '');
  if (/html/.test(mime)) return 'Document';
  if (/json|graphql/.test(mime)) return 'XHR';
  if (/javascript|ecmascript/.test(mime) || /\.m?js(\?|$)/.test(path)) return 'Script';
  if (/css/.test(mime) || /\.css(\?|$)/.test(path)) return 'Stylesheet';
  if (/image/.test(mime)) return 'Image';
  if (/font/.test(mime)) return 'Font';
  if (entry && entry._webSocket) return 'WebSocket';
  return 'Other';
}

function parseHar(input) {
  let har = input;
  if (typeof har === 'string') har = JSON.parse(har);
  const entries = har && har.log && Array.isArray(har.log.entries) ? har.log.entries : [];
  const rows = [];
  const startedAt = entries.length ? entries[0].startedDateTime : new Date().toISOString();

  rows.push({
    type: 'session-start',
    capturedAt: startedAt,
    browser: { Browser: 'HAR import' },
    platform: process.platform,
    options: { recordActions: false, source: 'har' },
  });

  let index = 0;
  for (const entry of entries) {
    index++;
    const request = entry.request || {};
    const response = entry.response || {};
    const requestHeaders = headerObject(request.headers);
    if (!requestHeaders.Cookie && !requestHeaders.cookie) {
      const cookie = cookiesHeader(request.cookies);
      if (cookie) requestHeaders.Cookie = cookie;
    }
    const responseHeaders = headerObject(response.headers);
    if (!responseHeaders['Set-Cookie'] && !responseHeaders['set-cookie']) {
      const setCookie = cookiesHeader(response.cookies);
      if (setCookie) responseHeaders['Set-Cookie'] = setCookie;
    }

    const ts = Date.parse(entry.startedDateTime) || Date.now();
    const mimeType = response.content && response.content.mimeType;
    const resourceType = guessResourceType(entry, mimeType, request.url);
    const body = response.content && typeof response.content.text === 'string'
      ? response.content.text
      : undefined;
    const bodyEncoding = response.content && response.content.encoding === 'base64' ? 'base64' : 'utf8';
    const postData = request.postData && request.postData.text;

    rows.push({
      type: 'http',
      cdpSessionId: 'har',
      requestId: `har-${index}`,
      ts,
      wallTime: ts / 1000,
      timestamp: ts / 1000,
      resourceType,
      request: {
        method: request.method || 'GET',
        url: request.url || '',
        headers: requestHeaders,
        postData,
        hasPostData: !!postData,
      },
      postData,
      documentURL: request.url,
      initiator: entry._initiator || null,
      requestExtraInfo: { headers: requestHeaders },
      response: {
        url: request.url,
        status: response.status || 0,
        statusText: response.statusText || '',
        headers: responseHeaders,
        mimeType: mimeType || '',
        protocol: response.httpVersion || '',
        remoteIPAddress: entry.serverIPAddress || null,
        remotePort: null,
        fromDiskCache: !!entry._fromCache,
        fromServiceWorker: false,
        fromPrefetchCache: false,
        encodedDataLength: response.bodySize,
        securityDetails: null,
        hasExtraInfo: true,
        body,
        bodyEncoding,
      },
      responseExtraInfo: { headers: responseHeaders, statusCode: response.status },
    });
  }

  rows.push({
    type: 'session-end',
    capturedAt: new Date().toISOString(),
    actions: 0,
    http: entries.length,
  });
  return rows;
}

function isHar(value) {
  return !!(value && typeof value === 'object' && value.log && Array.isArray(value.log.entries));
}

module.exports = { parseHar, isHar };
