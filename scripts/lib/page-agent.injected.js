/* Injected page agent for browse2script.
 *
 * Runs in every frame before page scripts (Page.addScriptToEvaluateOnNewDocument)
 * and reports semantic user actions through the CDP binding `__b2sSend`.
 * It intentionally records *what the user did*, not raw mousemove noise.
 */
(function () {
  'use strict';
  if (window.__b2sInstalled) return;
  try {
    Object.defineProperty(window, '__b2sInstalled', { value: true, enumerable: false, configurable: false });
  } catch (e) {
    window.__b2sInstalled = true;
  }

  var MAX_TEXT = 200;
  var MAX_HTML = 2000;
  var MAX_VALUE = 500;
  var queue = [];
  var seq = 0;
  var lastScrollAt = 0;
  var lastInputAt = {};

  function now() {
    return Date.now();
  }

  function send(event) {
    event.ts = event.ts || now();
    event.url = location.href;
    event.top = isTop();
    event.frame = frameContext();
    var payload;
    try {
      payload = JSON.stringify(event);
    } catch (e) {
      return;
    }
    if (emit(payload)) return;
    queue.push(payload);
    if (queue.length > 1000) queue.shift();
  }

  function emit(payload) {
    try {
      if (typeof window.__b2sSend === 'function') {
        window.__b2sSend(payload);
        return true;
      }
    } catch (e) { /* binding may not exist yet */ }
    return false;
  }

  function flush() {
    if (!queue.length) return;
    if (typeof window.__b2sSend !== 'function') return;
    var pending = queue;
    queue = [];
    for (var i = 0; i < pending.length; i++) {
      if (!emit(pending[i])) {
        queue = pending.slice(i).concat(queue);
        return;
      }
    }
  }

  setInterval(flush, 400);
  window.addEventListener('pagehide', flush, true);
  window.addEventListener('beforeunload', flush, true);

  function isTop() {
    try { return window.top === window; } catch (e) { return false; }
  }

  function frameContext() {
    var top = isTop();
    var selector = null;
    try {
      if (!top && window.frameElement) selector = selectorFor(window.frameElement);
    } catch (e) { /* cross-origin frame */ }
    return { top: top, url: location.href, selector: selector };
  }

  function clean(value, max) {
    var s = value == null ? '' : String(value);
    s = s.replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) : s;
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, function (ch) { return '\\' + ch; });
  }

  function isUnique(selector) {
    try { return document.querySelectorAll(selector).length === 1; } catch (e) { return false; }
  }

  function cssPath(el) {
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && parts.length < 7) {
      if (node.id && isUnique('#' + cssEscape(node.id))) {
        parts.unshift('#' + cssEscape(node.id));
        break;
      }
      var part = node.nodeName.toLowerCase();
      var index = 1;
      var sibling = node;
      while ((sibling = sibling.previousElementSibling)) {
        if (sibling.nodeName === node.nodeName) index++;
      }
      part += ':nth-of-type(' + index + ')';
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id) {
      var idSelector = '#' + cssEscape(el.id);
      if (isUnique(idSelector)) return idSelector;
    }
    var testAttrs = ['data-testid', 'data-test', 'data-qa', 'data-cy', 'data-automation-id'];
    for (var i = 0; i < testAttrs.length; i++) {
      var tv = el.getAttribute(testAttrs[i]);
      if (tv) {
        var ts = '[' + testAttrs[i] + '="' + tv.replace(/"/g, '\\"') + '"]';
        if (isUnique(ts)) return ts;
      }
    }
    var nameAttr = el.getAttribute('name');
    if (nameAttr) {
      var ns = '[name="' + nameAttr.replace(/"/g, '\\"') + '"]';
      if (isUnique(ns)) return ns;
    }
    var aria = el.getAttribute('aria-label');
    if (aria) {
      var as = '[aria-label="' + aria.replace(/"/g, '\\"') + '"]';
      if (isUnique(as)) return as;
    }
    return cssPath(el);
  }

  function implicitRole(el) {
    var tag = el.nodeName.toLowerCase();
    var type = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return el.multiple ? 'listbox' : 'combobox';
    if (tag === 'option') return 'option';
    if (tag === 'img') return 'img';
    if (tag === 'nav') return 'navigation';
    if (tag === 'main') return 'main';
    if (tag === 'header') return 'banner';
    if (tag === 'footer') return 'contentinfo';
    if (tag === 'dialog') return 'dialog';
    if (tag === 'form') return 'form';
    if (tag === 'table') return 'table';
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'li') return 'listitem';
    if (tag === 'summary') return 'button';
    if (tag === 'progress') return 'progressbar';
    if (tag === 'output') return 'status';
    if (tag === 'fieldset') return 'group';
    if (tag === 'iframe') return 'iframe';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'input') {
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      if (type === 'email' || type === 'tel' || type === 'url' || type === 'text' || type === '' || type === 'password') return 'textbox';
    }
    return null;
  }

  function textOf(el) {
    var text = '';
    try { text = el.innerText || el.textContent || ''; } catch (e) { text = el.textContent || ''; }
    return clean(text, MAX_TEXT);
  }

  function labelOf(el) {
    if (el.id) {
      try {
        var explicit = document.querySelector('label[for="' + cssEscape(el.id) + '"]');
        if (explicit) return clean(explicit.innerText, MAX_TEXT);
      } catch (e) { /* ignore */ }
    }
    try {
      var wrapper = el.closest ? el.closest('label') : null;
      if (wrapper) return clean(wrapper.innerText, MAX_TEXT);
    } catch (e) { /* ignore */ }
    return null;
  }

  function accessibleName(el) {
    var aria = el.getAttribute('aria-label');
    if (aria) return clean(aria, MAX_TEXT);
    var labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      var parts = [];
      labelledBy.split(/\s+/).forEach(function (id) {
        var node = document.getElementById(id);
        if (node) parts.push(clean(node.innerText || node.textContent, MAX_TEXT));
      });
      if (parts.length) return clean(parts.join(' '), MAX_TEXT);
    }
    var alt = el.getAttribute('alt');
    if (alt) return clean(alt, MAX_TEXT);
    var title = el.getAttribute('title');
    if (title) return clean(title, MAX_TEXT);
    var label = labelOf(el);
    if (label) return label;
    var placeholder = el.getAttribute('placeholder');
    if (placeholder) return clean(placeholder, MAX_TEXT);
    if (el.nodeName === 'INPUT' || el.nodeName === 'TEXTAREA' || el.nodeName === 'SELECT') {
      var name = el.getAttribute('name');
      if (name) return clean(name, MAX_TEXT);
    }
    var text = textOf(el);
    return text || null;
  }

  function previewBody(body) {
    if (body == null) return null;
    if (typeof body === 'string') return clean(body, 2000);
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return clean(body.toString(), 2000);
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      var keys = [];
      try { body.forEach(function (v, k) { keys.push(k); }); } catch (e) { /* ignore */ }
      return '[FormData keys=' + keys.join(',') + ']';
    }
    if (typeof Blob !== 'undefined' && body instanceof Blob) return '[Blob type=' + body.type + ' size=' + body.size + ']';
    if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer) return '[ArrayBuffer bytes=' + body.byteLength + ']';
    return '[' + (body.constructor && body.constructor.name || typeof body) + ']';
  }

  function headersObject(headers) {
    if (!headers) return null;
    var out = {};
    try {
      if (typeof Headers !== 'undefined' && headers instanceof Headers) {
        headers.forEach(function (value, key) { out[key] = value; });
        return out;
      }
      if (Array.isArray(headers)) {
        headers.forEach(function (pair) { if (pair && pair.length >= 2) out[pair[0]] = pair[1]; });
        return out;
      }
      if (typeof headers === 'object') {
        Object.keys(headers).forEach(function (key) { out[key] = String(headers[key]); });
        return out;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function describe(el) {
    if (!el || el.nodeType !== 1) return null;
    var tag = el.nodeName.toLowerCase();
    var type = (el.getAttribute('type') || '').toLowerCase();
    var role = el.getAttribute('role') || implicitRole(el);
    var attrs = {};
    try {
      var count = 0;
      for (var i = 0; i < el.attributes.length && count < 24; i++) {
        var attr = el.attributes[i];
        attrs[attr.name] = clean(attr.value, 200);
        count++;
      }
    } catch (e) { /* ignore */ }
    var rect = { x: 0, y: 0, w: 0, h: 0 };
    var visible = false;
    try {
      var r = el.getBoundingClientRect();
      rect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      var style = window.getComputedStyle(el);
      visible = r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    } catch (e) { /* ignore */ }

    var value = null;
    var valueLength = 0;
    var secret = type === 'password';
    if (tag === 'select') {
      value = el.value;
      valueLength = String(el.value || '').length;
    } else if (tag === 'input' || tag === 'textarea') {
      valueLength = String(el.value == null ? '' : el.value).length;
      if (!secret) value = clean(el.value, MAX_VALUE);
    } else if (el.isContentEditable) {
      var editable = clean(el.innerText || el.textContent, MAX_VALUE);
      value = editable;
      valueLength = editable.length;
    }

    var selectedOptions = null;
    if (tag === 'select') {
      selectedOptions = [];
      try {
        for (var j = 0; j < el.selectedOptions.length; j++) {
          selectedOptions.push({ value: el.selectedOptions[j].value, text: clean(el.selectedOptions[j].text, 100) });
        }
      } catch (e) { /* ignore */ }
    }

    var files = null;
    if (tag === 'input' && type === 'file' && el.files) {
      files = [];
      for (var k = 0; k < el.files.length; k++) {
        files.push({ name: el.files[k].name, size: el.files[k].size, type: el.files[k].type });
      }
    }

    var form = null;
    try {
      if (el.form) form = { action: el.form.action, method: (el.form.method || 'get').toLowerCase(), id: el.form.id || null };
    } catch (e) { /* ignore */ }

    return {
      tag: tag,
      id: el.id || null,
      name: el.getAttribute('name'),
      type: type || null,
      role: role,
      accName: accessibleName(el),
      label: labelOf(el),
      placeholder: el.getAttribute('placeholder'),
      testId: el.getAttribute('data-testid') || el.getAttribute('data-test') || el.getAttribute('data-qa') || el.getAttribute('data-cy') || null,
      text: textOf(el),
      value: value,
      valueLength: valueLength,
      secret: secret,
      checked: typeof el.checked === 'boolean' ? el.checked : null,
      selectedOptions: selectedOptions,
      files: files,
      href: el.getAttribute('href'),
      rect: rect,
      visible: visible,
      disabled: !!el.disabled,
      readOnly: !!el.readOnly,
      attrs: attrs,
      selector: selectorFor(el),
      cssPath: cssPath(el),
      outerHTML: clean(el.outerHTML, MAX_HTML),
      form: form
    };
  }

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.nodeName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function onPointerDown(e) {
    send({ kind: 'pointerdown', x: e.clientX, y: e.clientY, button: e.button, pointerType: e.pointerType || null, element: describe(e.target) });
  }

  function onClick(e) {
    send({ kind: 'click', x: e.clientX, y: e.clientY, button: e.button, detail: e.detail, element: describe(e.target) });
  }

  function onDblClick(e) {
    send({ kind: 'dblclick', x: e.clientX, y: e.clientY, button: e.button, element: describe(e.target) });
  }

  function onContextMenu(e) {
    send({ kind: 'contextmenu', x: e.clientX, y: e.clientY, element: describe(e.target) });
  }

  function onKeyDown(e) {
    var editable = isEditable(e.target);
    var printable = e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (editable && printable) return; // `input` covers typed characters
    if (editable && (e.key === 'Backspace' || e.key === 'Delete')) return; // `input` covers edits
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
    send({
      kind: 'keydown',
      key: e.key,
      code: e.code,
      repeat: e.repeat,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      shift: e.shiftKey,
      meta: e.metaKey,
      element: describe(e.target)
    });
  }

  function onInput(e) {
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    var info = describe(el);
    if (!info) return;
    var selector = info.selector || info.cssPath || info.tag;
    lastInputAt[selector] = now();
    send({ kind: 'input', element: info });
  }

  function onChange(e) {
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    send({ kind: 'change', element: describe(el) });
  }

  function onSubmit(e) {
    var form = e.target;
    send({
      kind: 'submit',
      element: describe(form),
      form: {
        action: form && form.action,
        method: form && String(form.method || 'get').toLowerCase(),
        id: form && form.id
      }
    });
  }

  function onScroll(e) {
    var t = e.target;
    var isDoc = t === document || t === window || t === document.documentElement || t === document.body;
    var x = 0;
    var y = 0;
    if (isDoc) {
      x = window.scrollX || (document.scrollingElement && document.scrollingElement.scrollLeft) || 0;
      y = window.scrollY || (document.scrollingElement && document.scrollingElement.scrollTop) || 0;
    } else {
      x = t.scrollLeft || 0;
      y = t.scrollTop || 0;
    }
    var ts = now();
    if (ts - lastScrollAt < 250) return;
    lastScrollAt = ts;
    send({ kind: 'scroll', x: x, y: y, element: isDoc ? null : describe(t) });
  }

  function onDragStart(e) {
    send({ kind: 'dragstart', element: describe(e.target), dataTransfer: e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.types || []) : null });
  }

  function onDrop(e) {
    send({ kind: 'drop', x: e.clientX, y: e.clientY, element: describe(e.target), dataTransfer: e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.types || []) : null });
  }

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('dblclick', onDblClick, true);
  window.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('input', onInput, true);
  window.addEventListener('change', onChange, true);
  window.addEventListener('submit', onSubmit, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('dragstart', onDragStart, true);
  window.addEventListener('drop', onDrop, true);

  // SPA history changes are invisible to the network layer.
  try {
    ['pushState', 'replaceState'].forEach(function (method) {
      var original = history[method];
      if (typeof original !== 'function') return;
      history[method] = function (state, title, url) {
        var result = original.apply(this, arguments);
        var safeState = null;
        try { safeState = state == null ? null : JSON.parse(JSON.stringify(state)); } catch (e) { safeState = '[unserializable]'; }
        send({ kind: 'history', method: method, state: safeState, targetUrl: url ? String(url) : location.href });
        return result;
      };
    });
    window.addEventListener('popstate', function (e) {
      var safeState = null;
      try { safeState = e.state == null ? null : JSON.parse(JSON.stringify(e.state)); } catch (err) { safeState = '[unserializable]'; }
      send({ kind: 'history', method: 'popstate', state: safeState, targetUrl: location.href });
    }, true);
    window.addEventListener('hashchange', function () {
      send({ kind: 'history', method: 'hashchange', targetUrl: location.href });
    }, true);
  } catch (e) { /* history patching is best-effort */ }

  // Request intents let the analyzer connect an action to the HTTP request it
  // caused even when Chromium has no initiator stack. Bodies are not mutated.
  try {
    if (typeof window.fetch === 'function') {
      var originalFetch = window.fetch;
      window.fetch = function (input, init) {
        var id = 'f' + (++seq);
        var url = typeof input === 'string' ? input : (input && input.url) || String(input);
        var method = (init && init.method) || (input && input.method) || 'GET';
        send({ kind: 'fetch-start', id: id, method: String(method).toUpperCase(), requestUrl: url, body: previewBody(init && init.body), requestHeaders: headersObject(init && init.headers) });
        var started = now();
        var promise = originalFetch.apply(this, arguments);
        promise.then(function (response) {
          send({ kind: 'fetch-end', id: id, requestUrl: url, status: response.status, duration: now() - started });
        }, function (error) {
          send({ kind: 'fetch-error', id: id, requestUrl: url, error: clean(error && error.message || error, 300), duration: now() - started });
        });
        return promise;
      };
    }
  } catch (e) { /* ignore */ }

  try {
    if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
      var originalOpen = XMLHttpRequest.prototype.open;
      var originalSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, url) {
        this.__b2sXhr = { method: String(method || 'GET').toUpperCase(), requestUrl: String(url || '') };
        return originalOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function (body) {
        var info = this.__b2sXhr || {};
        var id = 'x' + (++seq);
        info.id = id;
        info.started = now();
        info.body = previewBody(body);
        send({ kind: 'xhr-start', id: id, method: info.method, requestUrl: info.requestUrl, body: info.body });
        this.addEventListener('loadend', function () {
          send({ kind: 'xhr-end', id: id, requestUrl: info.requestUrl, status: this.status, duration: now() - info.started });
        });
        return originalSend.apply(this, arguments);
      };
    }
  } catch (e) { /* ignore */ }

  try {
    if (typeof navigator.sendBeacon === 'function') {
      var originalBeacon = navigator.sendBeacon;
      navigator.sendBeacon = function (url, data) {
        send({ kind: 'beacon', requestUrl: String(url || ''), body: previewBody(data) });
        return originalBeacon.apply(this, arguments);
      };
    }
  } catch (e) { /* ignore */ }
})();
