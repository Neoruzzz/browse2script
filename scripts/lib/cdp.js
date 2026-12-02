'use strict';

/**
 * Minimal Chrome DevTools Protocol client.
 *
 * Uses the global WebSocket available in Node >= 22, so the skill has zero npm
 * dependencies. Every message is JSON; events are dispatched with their
 * sessionId (flattened auto-attach mode).
 */
class CDP {
  constructor(wsUrl, options = {}) {
    this.wsUrl = wsUrl;
    this.timeout = options.timeout || 20000;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws = null;
    this.closed = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        reject(new Error(`CDP connect timeout: ${this.wsUrl}`));
        try { ws.close(); } catch { /* ignore */ }
      }, this.timeout);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      });
      ws.addEventListener('error', (event) => {
        clearTimeout(timer);
        reject(new Error(`CDP websocket error: ${event.message || 'unknown'}`));
      });
      ws.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
        } catch {
          return;
        }
        if (message.id) {
          const waiter = this.pending.get(message.id);
          if (!waiter) return;
          this.pending.delete(message.id);
          clearTimeout(waiter.timer);
          if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
          else waiter.resolve(message.result || {});
          return;
        }
        for (const listener of this.listeners) {
          try { listener(message); } catch { /* a listener must not break the socket */ }
        }
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const waiter of this.pending.values()) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error(`CDP closed while waiting for ${waiter.method}`));
        }
        this.pending.clear();
      });
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(method, params = {}, sessionId) {
    if (!this.ws || this.closed) return Promise.reject(new Error(`CDP is closed (${method})`));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, this.timeout);
      this.pending.set(id, { resolve, reject, method, timer });
      const message = { id, method, params };
      if (sessionId) message.sessionId = sessionId;
      try {
        this.ws.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

module.exports = { CDP };
