#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, bool, num } = require('./lib/args');
const platform = require('./lib/platform');
const { CDP } = require('./lib/cdp');
const { Capture } = require('./lib/capture');
const { analyze } = require('./lib/analyze');
const { installGuide } = require('./lib/setup');
const { APPROACHES, recommendApproaches } = require('./lib/approaches');
const { ensureDir, stamp, writeJson, nowIso } = require('./lib/util');

const HELP = `
browse2script — capture a real browser session for an AI agent to understand and replay.

The primary output is a capture plus a human-reviewable implementation plan.

Usage:
  browse2script doctor
  browse2script setup
  browse2script record [options]
  browse2script analyze --in <run-dir|session.jsonl|file.har> [options]
  browse2script approaches [--in <analysis-dir>]
  browse2script stacks [--in <analysis-dir>]   (alias for approaches)

record options:
  --out DIR              output directory (default: ./b2s-runs/<timestamp>)
  --port N               CDP port (default: a free port, prefers 9222)
  --browser PATH         Chromium-based browser (default: auto-detect, or B2S_CHROME)
  --profile DIR          browser profile directory (default: temp dir)
  --url URL              open this URL after recording starts
  --headless             run without a window (for CI/smoke tests)
  --screenshots          save a PNG on interesting actions
  --dom-snapshots        save full DOM HTML + accessibility tree per navigation
  --actions 0|1          capture semantic DOM actions (default: 1)
  --instrument 0|1       wrap fetch/XHR/beacon for action correlation (default: 1)
  --skip-all-pauses 0|1  make anti-debug 'debugger' loops no-ops (default: 0)
  --stealth 0|1          patch navigator.webdriver/chrome (default: 1)
  --dismiss-dialogs      auto-dismiss alert/confirm dialogs
  --duration SECONDS     stop automatically (useful for tests)
  --stop-file PATH       stop when this file appears (default: <out>/stop)
  --gitignore 0|1        write a .gitignore into the run directory (default: 1)
  --max-body-bytes N     per-response body limit (default: 5242880)

analyze options:
  --in PATH              run directory, session.jsonl, or exported HAR file
  --out DIR              output directory (default: <run>/analysis)
  --secrets 0|1          write secrets.env and storage state (default: 1)
`;

function ensureRunGitIgnore(outDir) {
  const resolved = path.resolve(outDir);
  if (resolved === path.resolve(process.cwd())) return; // never ignore the project root
  const content = '*\n!.gitignore\n';
  const writeIfMissing = (file) => {
    try {
      if (!fs.existsSync(file)) fs.writeFileSync(file, content);
    } catch { /* ignore */ }
  };
  writeIfMissing(path.join(resolved, '.gitignore'));
  const parent = path.dirname(resolved);
  if (path.basename(parent) === 'b2s-runs') writeIfMissing(path.join(parent, '.gitignore'));
}

async function cmdDoctor() {
  const report = platform.doctor();
  console.log(`platform : ${report.platform} (${report.release})`);
  console.log(`node     : ${report.node}`);
  console.log(`websocket: ${report.webSocket ? 'yes' : 'NO (need Node >= 22)'}`);
  console.log(`fetch    : ${report.fetch ? 'yes' : 'NO (need Node >= 18)'}`);
  console.log(`tmp      : ${report.tmp}`);
  console.log(`browser  : ${report.browser || `NOT FOUND — ${report.browserError}`}`);
  if (!report.webSocket || !report.browser) {
    console.log('');
    console.log('Run: node "' + path.join(__dirname, 'browse2script.js') + '" setup');
    process.exitCode = 1;
  }
}

function cmdSetup() {
  console.log(installGuide());
}

function cmdApproaches(args) {
  let recommendation = null;
  if (args.in) {
    const analysisDir = resolveAnalysisInput(args.in);
    try {
      const inventory = JSON.parse(fs.readFileSync(path.join(analysisDir, 'inventory.json'), 'utf8'));
      recommendation = recommendApproaches(inventory);
    } catch {
      console.error(`[browse2script] could not read inventory.json in ${analysisDir}`);
    }
  }
  console.log('Implementation approaches (the agent writes the script; there is no code generator):');
  for (const item of APPROACHES) {
    console.log('');
    console.log(`${item.alias}  —  ${item.label}`);
    console.log(`  kind    : ${item.kind}`);
    console.log(`  language: ${item.language}`);
    console.log(`  requires: ${item.requires}`);
    console.log(`  best    : ${item.bestFor}`);
    console.log(`  note    : ${item.notes}`);
  }
  if (recommendation) {
    console.log('');
    console.log(`Detection level: ${recommendation.detectionLevel}`);
    console.log(`Scaling: ${recommendation.scalingNote}`);
    console.log('Recommended for this capture:');
    for (const item of recommendation.recommended) console.log(`- ${item.label} — ${item.reason}`);
    if (recommendation.reasons.length) {
      console.log('');
      console.log('Why:');
      for (const reason of recommendation.reasons) console.log(`- ${reason}`);
    }
  }
}

async function findPageSession(cdp, sessions, timeoutMs = 6000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const targets = await cdp.send('Target.getTargets').catch(() => null);
    const page = targets && targets.targetInfos.find((target) => target.type === 'page');
    if (page && sessions.has(page.targetId)) return sessions.get(page.targetId);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

async function cmdRecord(args) {
  const outDir = ensureDir(path.resolve(args.out || path.join('b2s-runs', stamp())));
  const preferredPort = num(args.port, 0) || 9222;
  const port = await platform.freePort(preferredPort);
  const duration = num(args.duration, 0);
  const startedAt = nowIso();
  const stopFile = path.resolve(args['stop-file'] || path.join(outDir, 'stop'));
  const readyFile = path.join(outDir, 'ready.json');
  if (bool(args.gitignore, true)) ensureRunGitIgnore(outDir);

  console.log(`[browse2script] output: ${outDir}`);
  console.log(`[browse2script] port:   ${port}`);
  console.log(`[browse2script] stop:   ${stopFile}`);

  const launched = platform.launchBrowser({
    browser: args.browser,
    port,
    profile: args.profile,
    headless: bool(args.headless, false),
    url: 'about:blank',
    extraArgs: args['extra-arg'] ? String(args['extra-arg']).split(',').filter(Boolean) : undefined,
  });
  console.log(`[browse2script] browser: ${launched.browser}`);
  console.log(`[browse2script] profile: ${launched.profile}`);
  writeJson(path.join(outDir, 'run.json'), {
    status: 'recording',
    startedAt,
    port,
    browser: launched.browser,
    profile: launched.profile,
    headless: bool(args.headless, false),
    stopFile,
    readyFile,
  });

  let cdp = null;
  let capture = null;
  let stopping = false;
  let stopPoll = null;

  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    if (stopPoll) clearInterval(stopPoll);
    console.log('[browse2script] stopping capture…');
    try { await capture?.stop(); } catch (error) { console.error(`[browse2script] stop: ${error.message}`); }
    try { cdp?.close(); } catch { /* ignore */ }
    platform.stopBrowser(launched.child);
    writeJson(path.join(outDir, 'run.json'), {
      startedAt,
      endedAt: nowIso(),
      port,
      browser: launched.browser,
      profile: launched.profile,
      headless: bool(args.headless, false),
      screenshots: bool(args.screenshots, false),
      domSnapshots: bool(args['dom-snapshots'], false),
      url: args.url || null,
      stopFile,
      readyFile,
      status: 'stopped',
    });
    const cli = path.join(__dirname, 'browse2script.js');
    try {
      const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
      writeJson(readyFile, { ...ready, status: 'stopped', endedAt: nowIso() });
    } catch { /* ready file may be absent if startup failed */ }
    try { fs.rmSync(stopFile, { force: true }); } catch { /* ignore */ }
    console.log(`[browse2script] capture: ${path.join(outDir, 'session.jsonl')}`);
    console.log(`[browse2script] next:    node "${cli}" analyze --in "${outDir}"`);
    process.exit(code);
  };

  process.on('SIGINT', () => { stop(0); });
  process.on('SIGTERM', () => { stop(0); });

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
      outDir,
      browserInfo: version,
      screenshots: bool(args.screenshots, false),
      recordActions: bool(args.actions, true),
      instrumentNetwork: bool(args.instrument, true),
      domSnapshots: bool(args['dom-snapshots'], false),
      skipAllPauses: bool(args['skip-all-pauses'], false),
      stealth: bool(args.stealth, true),
      dismissDialogs: bool(args['dismiss-dialogs'], false),
      maxBodyBytes: num(args['max-body-bytes'], 5 * 1024 * 1024),
    });
    await capture.start();
    if (args.url) {
      const sessionId = await findPageSession(cdp, sessions);
      if (sessionId) {
        await cdp.send('Page.navigate', { url: String(args.url) }, sessionId).catch((error) => {
          console.error(`[browse2script] navigate: ${error.message}`);
        });
      } else {
        console.error('[browse2script] could not find a page target for --url');
      }
    }
    // Remove a stale stop file from a previous run.
    try { fs.rmSync(stopFile, { force: true }); } catch { /* ignore */ }
    stopPoll = setInterval(() => {
      if (fs.existsSync(stopFile)) {
        clearInterval(stopPoll);
        stopPoll = null;
        stop(0);
      }
    }, 400);
    writeJson(readyFile, {
      status: 'recording',
      pid: process.pid,
      port,
      browser: launched.browser,
      stopFile,
      sessionFile: path.join(outDir, 'session.jsonl'),
      url: args.url || null,
      startedAt,
    });
    console.log(`[browse2script] ready:    ${readyFile}`);
    console.log('[browse2script] recording. Interact with the browser; Ctrl+C or create the stop file to end the session.');
    if (duration > 0) {
      console.log(`[browse2script] auto-stop in ${duration}s`);
      setTimeout(() => stop(0), duration * 1000);
    }
  } catch (error) {
    console.error(`[browse2script] ${error.stack || error.message}`);
    await stop(1);
  }
}

function resolveAnalysisInput(input) {
  const resolved = path.resolve(input);
  if (fs.existsSync(path.join(resolved, 'flow.json'))) return resolved;
  if (fs.existsSync(path.join(resolved, 'analysis', 'flow.json'))) return path.join(resolved, 'analysis');
  return resolved;
}

function cmdAnalyze(args) {
  const input = args.in || args._[0];
  if (!input) throw new Error('analyze needs --in <run-dir|session.jsonl>');
  const resolved = path.resolve(input);
  const outDir = args.out || (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
    ? path.join(resolved, 'analysis')
    : path.join(path.dirname(resolved), 'analysis'));
  const result = analyze({
    input: resolved,
    outDir,
    includeSecrets: bool(args.secrets, true),
  });
  console.log(`[browse2script] http=${result.counts.http} actions=${result.counts.actions} steps=${result.counts.steps} endpoints=${result.inventory.endpoints.length} ws=${result.counts.websockets} bundles=${result.counts.bundles}`);
  console.log(`[browse2script] report:  ${path.join(result.outDir, 'report.md')}`);
  console.log(`[browse2script] plan:    ${path.join(result.outDir, 'plan.md')}`);
  console.log(`[browse2script] flow:    ${path.join(result.outDir, 'flow.json')}`);
  console.log(`[browse2script] next:    node "${path.join(__dirname, 'browse2script.js')}" approaches --in "${result.outDir}"`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  switch (command) {
    case 'doctor': return cmdDoctor(args);
    case 'setup': return cmdSetup(args);
    case 'record': return cmdRecord(args);
    case 'analyze': return cmdAnalyze(args);
    case 'approaches':
    case 'stacks': return cmdApproaches(args);
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      console.log(HELP.trim());
      return;
    case 'version':
    case '--version':
      console.log(require('../package.json').version);
      return;
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(HELP.trim());
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[browse2script] ${error.stack || error.message}`);
  process.exitCode = 1;
});
