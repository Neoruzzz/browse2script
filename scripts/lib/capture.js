'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ensureDir, truncate, nowIso, slug } = require('./util');

const PAGE_AGENT = fs.readFileSync(path.join(__dirname, 'page-agent.injected.js'), 'utf8');
const BINDING = '__b2sSend';

function epochMs(value) {
  if (!value) return Date.now();
  return value > 1e12 ? value : value * 1000;
}

const ASSET_TYPES = new Set([
  'Image', 'Stylesheet', 'Script', 'Font', 'Media', 'Manifest', 'Other', 'Prefetch', 'SignedExchange', 'Ping',
]);

/**
 * Capture owns one CDP connection and writes a single append-only JSONL file.
 * Record types:
 *   session-start / session-end / page-meta / cookies / storage
 *   http / websocket / navigation / action / netintent / console / exception
 *   dialog / download / screenshot
 */
class Capture {
  constructor(options) {
    this.cdp = options.cdp;
    this.outDir = ensureDir(options.outDir);
    this.file = path.join(this.outDir, 'session.jsonl');
    this.out = fs.createWriteStream(this.file, { flags: 'a' });
    this.options = {
      screenshots: !!options.screenshots,
      recordActions: options.recordActions !== false,
      instrumentNetwork: options.instrumentNetwork !== false,
      skipAllPauses: !!options.skipAllPauses,
      stealth: options.stealth !== false,
      dismissDialogs: !!options.dismissDialogs,
      domSnapshots: !!options.domSnapshots,
      maxBodyBytes: options.maxBodyBytes || 5 * 1024 * 1024,
      log: options.log || console,
    };
    this.browserInfo = options.browserInfo || null;
    this.sessions = new Map();
    this.attached = new Set();
    this.records = new Map();
    this.extraRequests = new Map();
    this.extraResponses = new Map();
    this.written = new Set();
    this.webSockets = new Map();
    this.actionSeq = 0;
    this.screenshotSeq = 0;
    this.shotBusy = false;
    this.lastShotAt = 0;
    this.stopping = false;
    this.startedAt = nowIso();
    this.pageMetaWritten = new Set();
    this.domSeq = 0;
    this.domScheduled = new Set();
    this.unsubscribe = this.cdp.on((message) => this.handleEvent(message));
  }

  write(record) {
    if (this.stopping && record.type !== 'session-end') return;
    this.out.write(JSON.stringify({ capturedAt: nowIso(), ...record }) + '\n');
  }

  key(sessionId, requestId) {
    return `${sessionId || 'browser'}:${requestId}`;
  }

  async start() {
    this.write({
      type: 'session-start',
      browser: this.browserInfo,
      platform: process.platform,
      node: process.version,
      options: {
        screenshots: this.options.screenshots,
        recordActions: this.options.recordActions,
        instrumentNetwork: this.options.instrumentNetwork,
        skipAllPauses: this.options.skipAllPauses,
      },
    });
    await this.cdp.send('Target.setDiscoverTargets', { discover: true });
    await this.cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    await this.snapshotCookies('start').catch(() => {});
  }

  async attach(sessionId, targetInfo) {
    const targetId = targetInfo && targetInfo.targetId;
    if (targetId && this.attached.has(targetId)) {
      // A second session for the same page produces duplicate records and a
      // second debugger presence that anti-bot code can spot.
      this.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      return;
    }
    if (targetId) this.attached.add(targetId);
    this.sessions.set(sessionId, targetInfo || {});

    await this.cdp.send('Network.enable', {
      maxTotalBufferSize: 100 * 1024 * 1024,
      maxResourceBufferSize: 20 * 1024 * 1024,
      maxPostDataSize: 10 * 1024 * 1024,
    }, sessionId).catch((error) => this.log(`Network.enable ${sessionId}: ${error.message}`));

    const type = targetInfo && targetInfo.type;
    if (type === 'page' || type === 'iframe') {
      await this.cdp.send('Page.enable', {}, sessionId).catch(() => {});
    }
    if (this.options.domSnapshots && type === 'page') {
      await this.cdp.send('Accessibility.enable', {}, sessionId).catch(() => {});
    }

    if (this.options.skipAllPauses && (type === 'page' || type === 'iframe')) {
      try {
        await this.cdp.send('Debugger.enable', {}, sessionId);
        await this.cdp.send('Debugger.setSkipAllPauses', { skip: true }, sessionId);
      } catch (error) {
        this.log(`anti-debug setup ${sessionId}: ${error.message}`);
      }
    }

    if (this.options.recordActions && (type === 'page' || type === 'iframe')) {
      try {
        // Runtime.enable is required for bindingCalled events in all Chromium
        // versions; addBinding alone is not enough on older builds.
        await this.cdp.send('Runtime.enable', {}, sessionId);
        await this.cdp.send('Runtime.addBinding', { name: BINDING }, sessionId);
        if (type === 'page' || type === 'iframe') {
          await this.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_AGENT }, sessionId);
        }
        // Existing documents (about:blank, already-open tabs) need the agent now.
        await this.cdp.send('Runtime.evaluate', {
          expression: PAGE_AGENT,
          awaitPromise: false,
          includeCommandLineAPI: false,
          silent: true,
        }, sessionId).catch(() => {});
      } catch (error) {
        this.log(`action capture setup ${sessionId}: ${error.message}`);
      }
    }

    if (this.options.stealth && type === 'page') {
      await this.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `Object.defineProperty(navigator,'webdriver',{get:()=>false,configurable:true});if(!window.chrome)window.chrome={runtime:{}};`,
      }, sessionId).catch(() => {});
    }

    if (type === 'page') {
      this.capturePageMeta(sessionId).catch(() => {});
    }
  }

  async capturePageMeta(sessionId) {
    if (this.pageMetaWritten.has(sessionId)) return;
    this.pageMetaWritten.add(sessionId);
    const result = await this.cdp.send('Runtime.evaluate', {
      expression: `(() => {
        try {
          const m = {
            userAgent: navigator.userAgent,
            language: navigator.language,
            languages: Array.from(navigator.languages || []),
            platform: navigator.platform,
            timezone: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone,
            screen: { width: screen.width, height: screen.height, dpr: devicePixelRatio },
            viewport: { width: innerWidth, height: innerHeight },
            url: location.href
          };
          return m;
        } catch (e) { return { error: String(e) }; }
      })()`,
      returnByValue: true,
      awaitPromise: false,
    }, sessionId).catch(() => null);
    if (result && result.result && result.result.value) {
      this.write({ type: 'page-meta', sessionId, ...result.result.value });
    }
  }

  scheduleDomSnapshot(sessionId, url) {
    if (!this.options.domSnapshots || !url || url === 'about:blank') return;
    const key = `${sessionId}:${url}`;
    if (this.domScheduled.has(key)) return;
    this.domScheduled.add(key);
    setTimeout(() => {
      this.domScheduled.delete(key);
      this.captureDomSnapshot(sessionId, url).catch((error) => this.log(`dom snapshot: ${error.message}`));
    }, 700);
  }

  async captureDomSnapshot(sessionId, url) {
    const seq = ++this.domSeq;
    const base = `${String(seq).padStart(4, '0')}-${slug(url, 80)}`;
    const domDir = ensureDir(path.join(this.outDir, 'dom'));
    const axDir = ensureDir(path.join(this.outDir, 'ax'));
    try {
      const result = await this.cdp.send('Runtime.evaluate', {
        expression: 'document.documentElement ? document.documentElement.outerHTML : ""',
        returnByValue: true,
      }, sessionId);
      const html = result && result.result && result.result.value;
      if (html) {
        const text = html.length > 2 * 1024 * 1024 ? html.slice(0, 2 * 1024 * 1024) : html;
        const file = `dom/${base}.html`;
        fs.writeFileSync(path.join(domDir, `${base}.html`), text);
        this.write({ type: 'dom', url, file, bytes: text.length, truncated: text.length < html.length, ts: Date.now() });
      }
    } catch (error) {
      this.write({ type: 'dom', url, error: error.message, ts: Date.now() });
    }
    try {
      const tree = await this.cdp.send('Accessibility.getFullAXTree', {}, sessionId);
      if (tree && Array.isArray(tree.nodes)) {
        const file = `ax/${base}.json`;
        fs.writeFileSync(path.join(axDir, `${base}.json`), JSON.stringify(tree.nodes, null, 2));
        this.write({ type: 'ax', url, file, nodes: tree.nodes.length, ts: Date.now() });
      }
    } catch (error) {
      this.write({ type: 'ax', url, error: error.message, ts: Date.now() });
    }
  }

  async snapshotCookies(phase) {
    const result = await this.cdp.send('Network.getAllCookies');
    if (result && Array.isArray(result.cookies)) {
      this.write({ type: 'cookies', phase, cookies: result.cookies });
    }
  }

  async snapshotStorage() {
    const expressions = `(() => {
      const out = { url: location.href, origin: location.origin, localStorage: {}, sessionStorage: {}, cookie: document.cookie };
      try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out.localStorage[k] = localStorage.getItem(k); } } catch (e) { out.localStorageError = String(e); }
      try { for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); out.sessionStorage[k] = sessionStorage.getItem(k); } } catch (e) { out.sessionStorageError = String(e); }
      return out;
    })()`;
    for (const [sessionId, info] of this.sessions) {
      if (!info || info.type !== 'page') continue;
      try {
        const result = await this.cdp.send('Runtime.evaluate', {
          expression: expressions,
          returnByValue: true,
          awaitPromise: false,
        }, sessionId);
        const value = result && result.result && result.result.value;
        if (value) {
          for (const store of ['localStorage', 'sessionStorage']) {
            if (value[store] && typeof value[store] === 'object') {
              for (const key of Object.keys(value[store])) {
                value[store][key] = truncate(value[store][key], 1000);
              }
            }
          }
          this.write({ type: 'storage', sessionId, ...value });
        }
      } catch (error) {
        this.write({ type: 'storage', sessionId, error: error.message });
      }
    }
  }

  log(message) {
    this.options.log.error(`[capture] ${message}`);
  }

  handleEvent(message) {
    const { method, params = {}, sessionId } = message;
    if (method === 'Target.attachedToTarget') {
      this.attach(params.sessionId, params.targetInfo).catch((error) => this.log(error.message));
      return;
    }
    if (method === 'Target.detachedFromTarget') {
      this.sessions.delete(params.sessionId);
      if (params.targetId) this.attached.delete(params.targetId);
      return;
    }
    if (!sessionId || !this.sessions.has(sessionId)) return;

    switch (method) {
      case 'Debugger.paused':
        this.cdp.send('Debugger.resume', {}, sessionId).catch(() => {});
        return;
      case 'Runtime.bindingCalled':
        this.onBinding(params, sessionId);
        return;
      case 'Runtime.consoleAPICalled':
        this.onConsole(params, sessionId);
        return;
      case 'Runtime.exceptionThrown':
        this.onException(params, sessionId);
        return;
      case 'Network.requestWillBeSent':
        this.onRequest(params, sessionId);
        return;
      case 'Network.requestWillBeSentExtraInfo':
        this.onRequestExtra(params, sessionId);
        return;
      case 'Network.responseReceived':
        this.onResponse(params, sessionId);
        return;
      case 'Network.responseReceivedExtraInfo':
        this.onResponseExtra(params, sessionId);
        return;
      case 'Network.loadingFinished':
        this.onFinished(params, sessionId);
        return;
      case 'Network.loadingFailed':
        this.onFailed(params, sessionId);
        return;
      case 'Network.webSocketCreated':
        this.onWebSocketCreated(params, sessionId);
        return;
      case 'Network.webSocketWillSendHandshakeRequest':
      case 'Network.webSocketHandshakeResponseReceived':
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived':
      case 'Network.webSocketFrameError':
      case 'Network.webSocketClosed':
        this.onWebSocketEvent(method, params, sessionId);
        return;
      case 'Page.frameNavigated':
        this.onNavigated(params, sessionId);
        return;
      case 'Page.navigatedWithinDocument':
        this.write({
          type: 'navigation',
          kind: 'same-document',
          sessionId,
          frameId: params.frameId,
          url: params.url,
          ts: Date.now(),
        });
        return;
      case 'Page.javascriptDialogOpening':
        this.write({
          type: 'dialog',
          sessionId,
          url: params.url,
          message: params.message,
          dialogType: params.type,
          defaultPrompt: params.defaultPrompt,
          ts: Date.now(),
        });
        if (this.options.dismissDialogs) {
          this.cdp.send('Page.handleJavaScriptDialog', { accept: false }, sessionId).catch(() => {});
        }
        return;
      case 'Page.downloadWillBegin':
        this.write({
          type: 'download',
          sessionId,
          url: params.url,
          suggestedFilename: params.suggestedFilename,
          guid: params.guid,
          ts: Date.now(),
        });
        return;
      case 'Page.downloadProgress':
        if (params.state === 'completed' || params.state === 'canceled') {
          this.write({ type: 'download', sessionId, guid: params.guid, state: params.state, receivedBytes: params.receivedBytes, totalBytes: params.totalBytes, ts: Date.now() });
        }
        return;
      default:
    }
  }

  onBinding(params, sessionId) {
    if (params.name !== BINDING) return;
    let payload;
    try { payload = JSON.parse(params.payload); } catch { return; }
    const items = Array.isArray(payload && payload.batch) ? payload.batch : [payload];
    for (const item of items) this.onAction(item, sessionId);
  }

  onAction(action, sessionId) {
    if (!action || !action.kind) return;
    const id = 'a' + (++this.actionSeq);
    const info = this.sessions.get(sessionId) || {};
    const record = {
      type: 'action',
      id,
      sessionId,
      targetId: info.targetId,
      targetType: info.type,
      ...action,
      ts: action.ts || Date.now(),
    };
    if (action.kind === 'fetch-start' || action.kind === 'fetch-end' || action.kind === 'fetch-error'
      || action.kind === 'xhr-start' || action.kind === 'xhr-end' || action.kind === 'beacon') {
      record.type = 'netintent';
    }
    this.write(record);
    if (this.options.screenshots && record.type === 'action') {
      const interesting = new Set(['click', 'dblclick', 'change', 'submit', 'keydown']);
      if (interesting.has(action.kind)) this.queueScreenshot(record, sessionId);
    }
  }

  queueScreenshot(action, sessionId) {
    if (this.shotBusy) return;
    const now = Date.now();
    if (now - this.lastShotAt < 250) return;
    this.shotBusy = true;
    this.lastShotAt = now;
    const seq = ++this.screenshotSeq;
    const file = `screenshots/${String(seq).padStart(4, '0')}-${action.kind}.png`;
    this.cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId)
      .then((result) => {
        if (!result || !result.data) return;
        fs.writeFileSync(path.join(this.outDir, file), Buffer.from(result.data, 'base64'));
        this.write({ type: 'screenshot', actionId: action.id, file, ts: Date.now() });
      })
      .catch(() => {})
      .finally(() => { this.shotBusy = false; });
  }

  onConsole(params, sessionId) {
    const args = (params.args || []).map((arg) => {
      if (arg.value !== undefined) return truncate(typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value), 500);
      if (arg.description) return truncate(arg.description, 500);
      return arg.type;
    });
    this.write({ type: 'console', sessionId, level: params.type, args, ts: epochMs(params.timestamp) });
  }

  onException(params, sessionId) {
    const details = params.exceptionDetails || {};
    this.write({
      type: 'exception',
      sessionId,
      text: details.text,
      url: details.url,
      lineNumber: details.lineNumber,
      columnNumber: details.columnNumber,
      description: details.exception && details.exception.description ? truncate(details.exception.description, 1000) : null,
      ts: epochMs(details.timestamp),
    });
  }

  onRequest(params, sessionId) {
    const k = this.key(sessionId, params.requestId);
    if (params.redirectResponse) {
      const previous = this.records.get(k);
      if (previous) {
        previous.response = { ...params.redirectResponse, redirect: true };
        this.flushRequest(sessionId, params.requestId, { message: 'redirected' }).catch(() => {});
      }
    }
    const record = {
      session: this.sessions.get(sessionId),
      cdpSessionId: sessionId,
      requestId: params.requestId,
      loaderId: params.loaderId,
      documentURL: params.documentURL,
      timestamp: params.timestamp,
      wallTime: params.wallTime,
      ts: params.wallTime ? params.wallTime * 1000 : Date.now(),
      resourceType: params.type,
      request: params.request,
      postData: params.request && params.request.postData,
      postDataEntries: params.request && params.request.postDataEntries,
      postDataOmitted: params.request && params.request.hasPostData && !params.request.postData,
      initiator: params.initiator,
      redirectHasExtraInfo: params.redirectHasExtraInfo,
    };
    if (this.extraRequests.has(k)) {
      record.requestExtraInfo = this.extraRequests.get(k);
      this.extraRequests.delete(k);
    }
    this.records.set(k, record);
  }

  onRequestExtra(params, sessionId) {
    const k = this.key(sessionId, params.requestId);
    const extra = {
      headers: params.headers,
      associatedCookies: params.associatedCookies,
      connectTiming: params.connectTiming,
      clientSecurityState: params.clientSecurityState,
    };
    if (params.headersText) extra.headersText = params.headersText;
    const record = this.records.get(k);
    if (record) record.requestExtraInfo = extra;
    else this.extraRequests.set(k, extra);
  }

  onResponse(params, sessionId) {
    const k = this.key(sessionId, params.requestId);
    const record = this.records.get(k);
    if (!record) return;
    record.response = {
      url: params.response.url,
      status: params.response.status,
      statusText: params.response.statusText,
      headers: params.response.headers,
      mimeType: params.response.mimeType,
      protocol: params.response.protocol,
      remoteIPAddress: params.response.remoteIPAddress,
      remotePort: params.response.remotePort,
      fromDiskCache: params.response.fromDiskCache,
      fromServiceWorker: params.response.fromServiceWorker,
      fromPrefetchCache: params.response.fromPrefetchCache,
      encodedDataLength: params.response.encodedDataLength,
      securityDetails: params.response.securityDetails,
      hasExtraInfo: params.response.hasExtraInfo,
    };
    record.responseTimestamp = params.timestamp;
    if (this.extraResponses.has(k)) {
      record.responseExtraInfo = this.extraResponses.get(k);
      this.extraResponses.delete(k);
    }
  }

  onResponseExtra(params, sessionId) {
    const k = this.key(sessionId, params.requestId);
    const extra = {
      headers: params.headers,
      headersText: params.headersText,
      statusCode: params.statusCode,
      blockedCookies: params.blockedCookies,
      resourceIPAddressSpace: params.resourceIPAddressSpace,
    };
    const record = this.records.get(k);
    if (record) {
      record.responseExtraInfo = extra;
      if (record.response) record.response.hasExtraInfo = true;
    } else {
      this.extraResponses.set(k, extra);
    }
  }

  onFinished(params, sessionId) {
    const record = this.records.get(this.key(sessionId, params.requestId));
    if (record) record.encodedDataLength = params.encodedDataLength;
    this.flushRequest(sessionId, params.requestId).catch((error) => this.log(error.message));
  }

  onFailed(params, sessionId) {
    this.flushRequest(sessionId, params.requestId, {
      errorText: params.errorText,
      canceled: params.canceled,
      blockedReason: params.blockedReason,
      corsErrorStatus: params.corsErrorStatus,
    }).catch((error) => this.log(error.message));
  }

  async flushRequest(sessionId, requestId, failure) {
    const k = this.key(sessionId, requestId);
    const record = this.records.get(k);
    if (!record || record.flushed) return;
    record.flushed = true;
    const targetId = record.session && record.session.targetId ? record.session.targetId : '';
    const dedup = `${targetId}:${requestId}:${record.request && record.request.url ? record.request.url : ''}`;
    if (this.written.has(dedup)) {
      this.records.delete(k);
      return;
    }
    this.written.add(dedup);
    if (failure) record.loadingFailure = failure;
    if (!failure && record.response) {
      try {
        const result = await this.cdp.send('Network.getResponseBody', { requestId }, sessionId);
        const encoded = result.base64Encoded ? Buffer.from(result.body, 'base64') : Buffer.from(result.body || '', 'utf8');
        record.response.bodyBytes = encoded.length;
        if (encoded.length <= this.options.maxBodyBytes) {
          record.response.body = result.base64Encoded ? encoded.toString('base64') : result.body;
          record.response.bodyEncoding = result.base64Encoded ? 'base64' : 'utf8';
        } else {
          record.response.bodyOmitted = `exceeds ${this.options.maxBodyBytes} byte limit`;
        }
      } catch (error) {
        record.response.bodyError = error.message;
      }
    }
    this.write({ type: 'http', ...record });
    this.records.delete(k);
  }

  onWebSocketCreated(params, sessionId) {
    this.webSockets.set(params.requestId, { url: params.url, initiator: params.initiator, sessionId });
    this.write({
      type: 'websocket',
      event: 'created',
      wsUrl: params.url,
      requestId: params.requestId,
      initiator: params.initiator,
      sessionId,
      ts: Date.now(),
    });
  }

  onWebSocketEvent(method, params, sessionId) {
    const info = this.webSockets.get(params.requestId) || {};
    const event = method.replace('Network.webSocket', '');
    const record = {
      type: 'websocket',
      event,
      wsUrl: info.url,
      requestId: params.requestId,
      sessionId,
      ts: epochMs(params.timestamp),
    };
    if (method === 'Network.webSocketWillSendHandshakeRequest') {
      record.request = params.request;
    } else if (method === 'Network.webSocketHandshakeResponseReceived') {
      record.response = params.response;
    } else if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
      record.direction = method.includes('FrameSent') ? 'sent' : 'received';
      record.opcode = params.response && params.response.opcode;
      record.mask = params.response && params.response.mask;
      record.payload = params.response && params.response.payloadData;
    } else if (method === 'Network.webSocketFrameError') {
      record.errorMessage = params.errorMessage;
    }
    this.write(record);
    if (method === 'Network.webSocketClosed') this.webSockets.delete(params.requestId);
  }

  onNavigated(params, sessionId) {
    const frame = params.frame || {};
    this.write({
      type: 'navigation',
      kind: 'frame',
      sessionId,
      frameId: frame.id,
      parentId: frame.parentId || null,
      url: frame.url,
      loaderId: frame.loaderId,
      securityOrigin: frame.securityOrigin,
      mimeType: frame.mimeType,
      unreachableUrl: frame.unreachableUrl || null,
      ts: Date.now(),
    });
    if (!frame.parentId) {
      this.capturePageMeta(sessionId).catch(() => {});
      this.scheduleDomSnapshot(sessionId, frame.url);
    }
  }

  async stop() {
    if (this.stopping) return;
    await this.snapshotStorage().catch(() => {});
    await this.snapshotCookies('end').catch(() => {});
    this.write({
      type: 'session-end',
      startedAt: this.startedAt,
      endedAt: nowIso(),
      actions: this.actionSeq,
      http: this.written.size,
    });
    this.stopping = true;
    this.unsubscribe();
    await new Promise((resolve) => this.out.end(resolve));
  }
}

module.exports = { Capture, ASSET_TYPES, PAGE_AGENT };
