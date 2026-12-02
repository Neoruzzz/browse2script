'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';

function exists(file) {
  try {
    return !!file && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function which(name) {
  const finder = IS_WIN ? 'where' : 'which';
  const result = spawnSync(finder, [name], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) return null;
  const first = String(result.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return first || null;
}

/**
 * Browser candidates per platform. Env override always wins:
 *   B2S_CHROME=/path/to/chrome
 */
function browserCandidates() {
  const candidates = [];
  const env = process.env.B2S_CHROME || process.env.CHROME_PATH;
  if (env) candidates.push(env);

  if (IS_WIN) {
    const roots = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ].filter(Boolean);
    for (const root of roots) {
      candidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Google', 'Chrome Beta', 'Application', 'chrome.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      );
    }
  } else if (IS_MAC) {
    const roots = ['/Applications', path.join(os.homedir(), 'Applications')];
    for (const root of roots) {
      candidates.push(
        path.join(root, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
        path.join(root, 'Google Chrome Beta.app', 'Contents', 'MacOS', 'Google Chrome Beta'),
        path.join(root, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(root, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'),
        path.join(root, 'Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser'),
      );
    }
  } else {
    candidates.push(
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome-beta',
      '/usr/bin/brave-browser',
      '/usr/bin/microsoft-edge',
      '/snap/bin/chromium',
      '/opt/google/chrome/chrome',
      '/opt/brave.com/brave/brave',
      path.join(os.homedir(), '.local', 'bin', 'chromium'),
    );
  }

  for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'brave-browser', 'microsoft-edge', 'chrome', 'msedge']) {
    candidates.push(name);
  }
  return candidates;
}

function findBrowser(explicit) {
  if (explicit) {
    if (exists(explicit)) return explicit;
    const found = which(explicit);
    if (found) return found;
    throw new Error(`Browser not found: ${explicit}`);
  }
  for (const candidate of browserCandidates()) {
    if (exists(candidate)) return candidate;
    if (!candidate.includes(path.sep) && !candidate.includes('/')) {
      const found = which(candidate);
      if (found) return found;
    }
  }
  throw new Error(
    'No Chromium-based browser found. Install Chrome/Chromium/Edge/Brave or set B2S_CHROME=/path/to/browser.',
  );
}

function freePort(preferred) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => {
      // Preferred port is busy: let the OS choose one.
      const fallback = net.createServer();
      fallback.unref();
      fallback.on('error', reject);
      fallback.listen(0, '127.0.0.1', () => {
        const port = fallback.address().port;
        fallback.close(() => resolve(port));
      });
    });
    server.listen(preferred || 0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function profileDir() {
  return path.join(os.tmpdir(), `browse2script-profile-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
}

function launchBrowser(options = {}) {
  const browser = findBrowser(options.browser);
  const port = options.port;
  const profile = options.profile || profileDir();
  const args = [
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profile}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-first-run-ui',
    '--disable-blink-features=AutomationControlled',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--window-size=1440,900',
  ];
  if (options.headless) args.push('--headless=new', '--disable-gpu', '--disable-dev-shm-usage');
  if (options.extraArgs) args.push(...options.extraArgs);
  const needsNoSandbox = (typeof process.getuid === 'function' && process.getuid() === 0)
    || process.env.CI
    || process.env.B2S_NO_SANDBOX === '1';
  if (needsNoSandbox && !args.includes('--no-sandbox')) args.push('--no-sandbox', '--disable-setuid-sandbox');
  args.push(options.url || 'about:blank');

  if (!options.headless && IS_LINUX && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error('No DISPLAY/WAYLAND_DISPLAY. Use --headless or start a desktop session.');
  }

  const child = spawn(browser, args, {
    detached: !IS_WIN,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { child, browser, port, profile };
}

function stopBrowser(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (IS_WIN) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      // The browser was spawned detached, so it leads its own process group.
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}

async function waitForCdp(port, timeoutMs = 20000) {
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  const started = Date.now();
  let lastError = '';
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(endpoint);
      if (response.ok) return await response.json();
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`CDP did not start on port ${port}: ${lastError}`);
}

function doctor() {
  const report = {
    platform: `${process.platform} ${process.arch}`,
    release: os.release(),
    node: process.version,
    webSocket: typeof WebSocket === 'function',
    fetch: typeof fetch === 'function',
    tmp: os.tmpdir(),
    browser: null,
    browserError: null,
  };
  try {
    report.browser = findBrowser();
  } catch (error) {
    report.browserError = error.message;
  }
  return report;
}

module.exports = {
  IS_WIN,
  IS_MAC,
  IS_LINUX,
  findBrowser,
  freePort,
  launchBrowser,
  stopBrowser,
  waitForCdp,
  doctor,
  profileDir,
};
