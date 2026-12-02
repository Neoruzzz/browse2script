'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

function wsFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const length = body.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, body]);
}

function parseWsFrames(buffer, onFrame) {
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let headerLength = 2;
    if (length === 126) {
      if (buffer.length - offset < 4) break;
      length = buffer.readUInt16BE(offset + 2);
      headerLength = 4;
    } else if (length === 127) {
      if (buffer.length - offset < 10) break;
      length = Number(buffer.readBigUInt64BE(offset + 2));
      headerLength = 10;
    }
    const maskLength = masked ? 4 : 0;
    if (buffer.length - offset < headerLength + maskLength + length) break;
    let mask = null;
    if (masked) mask = buffer.slice(offset + headerLength, offset + headerLength + 4);
    const payloadStart = offset + headerLength + maskLength;
    const payload = Buffer.from(buffer.slice(payloadStart, payloadStart + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    onFrame(opcode, payload);
    offset = payloadStart + length;
  }
  return buffer.slice(offset);
}

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Fixture</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <h1>Fixture app</h1>
  <form id="login" action="/api/login" method="post">
    <label for="email">Email</label>
    <input id="email" name="email" type="email" data-testid="email" placeholder="you@example.com" autocomplete="username">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" data-testid="password" autocomplete="current-password">
    <select id="plan" name="plan">
      <option value="free">Free</option>
      <option value="pro">Pro</option>
    </select>
    <input id="avatar" name="avatar" type="file">
    <button id="login-button" type="submit" data-testid="login">Log in</button>
  </form>
  <button id="load" type="button">Load items</button>
  <button id="ws" type="button">Open websocket</button>
  <a id="next" href="/next">Next page</a>
  <pre id="out"></pre>
  <script src="/app.js"></script>
</body>
</html>`;

const APP_JS = `document.getElementById('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = document.getElementById('email').value;
  const password = document.getElementById('password').value;
  const plan = document.getElementById('plan').value;
  const response = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': 'csrf_fixture' },
    body: JSON.stringify({ email, password, plan }),
  });
  const data = await response.json();
  document.getElementById('out').textContent = JSON.stringify(data);
  await loadItems();
});
async function loadItems() {
  const response = await fetch('/api/items');
  const data = await response.json();
  document.getElementById('out').textContent = JSON.stringify(data);
}
document.getElementById('load').addEventListener('click', loadItems);
document.getElementById('ws').addEventListener('click', () => {
  const ws = new WebSocket('ws://' + location.host + '/ws');
  ws.addEventListener('open', () => ws.send(JSON.stringify({ hello: 'world' })));
  ws.addEventListener('message', (event) => {
    document.getElementById('out').textContent = 'ws: ' + event.data;
  });
});
// Hidden API path for bundle analysis: /api/secret-report
`;

function createFixtureServer() {
  const upgraded = new Set();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'visitor=first; Path=/; SameSite=Lax' });
      response.end(HTML);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/next') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>Next</title><h1>Next page</h1><a id="back" href="/">Back</a>');
      return;
    }
    if (request.method === 'GET' && url.pathname === '/style.css') {
      response.writeHead(200, { 'content-type': 'text/css' });
      response.end('body { font-family: sans-serif; }');
      return;
    }
    if (request.method === 'GET' && url.pathname === '/app.js') {
      response.writeHead(200, { 'content-type': 'application/javascript' });
      response.end(APP_JS);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/login') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        let data = {};
        try { data = JSON.parse(body); } catch { /* ignore */ }
        const token = 'tok_' + crypto.randomBytes(8).toString('hex');
        response.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': `session=sess_${crypto.randomBytes(8).toString('hex')}; HttpOnly; Path=/; SameSite=Lax`,
        });
        response.end(JSON.stringify({ ok: true, token, user: { email: data.email || null }, plan: data.plan || null }));
      });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/items') {
      const cookie = request.headers.cookie || '';
      if (!/session=/.test(cookie)) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ items: [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }] }));
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  });

  server.on('upgrade', (request, socket) => {
    if (!request.url.startsWith('/ws')) {
      socket.destroy();
      return;
    }
    upgraded.add(socket);
    socket.on('close', () => upgraded.delete(socket));
    const key = request.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'));

    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      buffer = parseWsFrames(buffer, (opcode, payload) => {
        if (opcode === 0x8) { socket.end(wsFrame(0x8, Buffer.alloc(0))); return; }
        if (opcode === 0x9) { socket.write(wsFrame(0xA, payload)); return; }
        if (opcode === 0x1) {
          const text = payload.toString('utf8');
          socket.write(wsFrame(0x1, `echo:${text}`));
        }
      });
    });
    socket.on('error', () => {});
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => {
          for (const socket of upgraded) {
            try { socket.destroy(); } catch { /* ignore */ }
          }
          upgraded.clear();
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}

module.exports = { createFixtureServer };

if (require.main === module) {
  createFixtureServer().then((fixture) => {
    console.log(`fixture on ${fixture.url}`);
  });
}
