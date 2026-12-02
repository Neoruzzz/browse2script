'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { createFixtureServer } = require('./fixture-server');
const platform = require('../scripts/lib/platform');
const { CDP } = require('../scripts/lib/cdp');
const { Capture } = require('../scripts/lib/capture');
const { analyze } = require('../scripts/lib/analyze');

const OUT = path.resolve(__dirname, '..', 'b2s-runs', 'smoke');

async function evalValue(cdp, sessionId, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, sessionId);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
  return result.result && result.result.value;
}

async function waitFor(cdp, sessionId, expression, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await evalValue(cdp, sessionId, expression);
      if (value) return value;
    } catch { /* context may be navigating */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for: ${expression}`);
}

async function clickSelector(cdp, sessionId, selector) {
  const point = await evalValue(cdp, sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  assert(point, `element not found: ${selector}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 }, sessionId);
  await new Promise((resolve) => setTimeout(resolve, 120));
}

async function insertText(cdp, sessionId, text) {
  await cdp.send('Input.insertText', { text }, sessionId);
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  const fixture = await createFixtureServer();
  const port = await platform.freePort(9222);
  const launched = platform.launchBrowser({ port, headless: true, url: 'about:blank' });
  let cdp;
  let capture;
  try {
    const version = await platform.waitForCdp(port);
    cdp = new CDP(version.webSocketDebuggerUrl);
    await cdp.connect();

    const sessions = new Map();
    cdp.on((message) => {
      if (message.method === 'Target.attachedToTarget' && message.params) {
        sessions.set(message.params.targetInfo.targetId, message.params.sessionId);
      }
    });

    capture = new Capture({
      cdp,
      outDir: OUT,
      browserInfo: version,
      screenshots: false,
      recordActions: true,
      instrumentNetwork: true,
      domSnapshots: true,
      stealth: true,
      maxBodyBytes: 2 * 1024 * 1024,
    });
    await capture.start();

    const targets = await cdp.send('Target.getTargets');
    const page = targets.targetInfos.find((target) => target.type === 'page');
    assert(page, 'no page target');
    const sessionId = sessions.get(page.targetId);
    assert(sessionId, 'no auto-attached session');

    await cdp.send('Page.navigate', { url: `${fixture.url}/` }, sessionId);
    await waitFor(cdp, sessionId, 'document.readyState === "complete"');
    await waitFor(cdp, sessionId, '!!document.querySelector("#email")');

    await clickSelector(cdp, sessionId, '#email');
    await insertText(cdp, sessionId, 'user@example.com');
    await clickSelector(cdp, sessionId, '#password');
    await insertText(cdp, sessionId, 'secret123');
    await evalValue(cdp, sessionId, `(() => {
      const select = document.querySelector('#plan');
      select.value = 'pro';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`);
    await clickSelector(cdp, sessionId, '#login-button');
    await waitFor(cdp, sessionId, 'document.querySelector("#out").textContent.includes("items")');
    await clickSelector(cdp, sessionId, '#load');
    await clickSelector(cdp, sessionId, '#ws');
    await new Promise((resolve) => setTimeout(resolve, 600));
    await clickSelector(cdp, sessionId, '#next');
    await waitFor(cdp, sessionId, 'location.pathname === "/next"');
    await new Promise((resolve) => setTimeout(resolve, 400));

    await capture.stop();
    capture = null;
    cdp.close();
    cdp = null;
    platform.stopBrowser(launched.child);
    await fixture.close();

    const analysis = analyze({ input: OUT, outDir: path.join(OUT, 'analysis'), includeSecrets: true });
    assert(analysis.counts.domSnapshots >= 1, 'DOM snapshot captured');
    assert(analysis.counts.axSnapshots >= 1, 'accessibility snapshot captured');
    const report = fs.readFileSync(path.join(OUT, 'analysis', 'report.md'), 'utf8');
    assert(report.includes('## What the user did'), 'report has actions section');
    assert(report.includes('/api/login'), 'report has login endpoint');
    assert(report.includes('WebSockets'), 'report has websocket section');
    const plan = fs.readFileSync(path.join(OUT, 'analysis', 'plan.md'), 'utf8');
    assert(plan.includes('## Script plan'), 'plan has script steps');
    assert(plan.includes('## User corrections'), 'plan has corrections section');
    assert(plan.includes('## Choose an implementation approach'), 'plan has approach chooser');

    const flow = JSON.parse(fs.readFileSync(path.join(OUT, 'analysis', 'flow.json'), 'utf8'));
    assert(flow.steps.some((step) => step.type === 'fill' && step.value === 'user@example.com'), 'email fill captured');
    assert(flow.steps.some((step) => step.type === 'fill' && step.secret), 'password fill captured as secret');
    assert(flow.steps.some((step) => step.type === 'click'), 'click captured');
    assert(flow.steps.some((step) => (step.type === 'goto' && String(step.url || '').endsWith('/next'))
      || String(step.resultUrl || '').endsWith('/next')), 'navigation captured');

    const ws = JSON.parse(fs.readFileSync(path.join(OUT, 'analysis', 'websockets.json'), 'utf8'));
    assert(ws.websockets.length >= 1, 'websocket captured');
    assert(ws.websockets[0].sent >= 1 && ws.websockets[0].received >= 1, 'websocket frames captured');

    console.log('PASS');
    console.log(`report: ${path.join(OUT, 'analysis', 'report.md')}`);
    console.log(`steps:  ${flow.steps.length}, endpoints: ${analysis.inventory.endpoints.length}, ws frames: ${analysis.counts.wsFrames}`);
  } finally {
    if (capture) await capture.stop().catch(() => {});
    if (cdp) cdp.close();
    platform.stopBrowser(launched.child);
    await fixture.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
