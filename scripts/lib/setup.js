'use strict';

const path = require('node:path');
const { IS_WIN, IS_MAC, IS_LINUX, doctor } = require('./platform');

function installGuide() {
  const lines = [];
  lines.push('browse2script setup');
  lines.push('==================');
  lines.push('');
  lines.push('Requirements:');
  lines.push('  1. Node.js 22 or newer.');
  lines.push('  2. Google Chrome, Chromium, Microsoft Edge or Brave.');
  lines.push('     Firefox and Safari are not supported: the skill uses the Chromium DevTools Protocol.');
  lines.push('');
  lines.push('This machine:');
  const report = doctor();
  lines.push(`  OS      : ${report.platform}`);
  lines.push(`  Node    : ${report.node}`);
  lines.push(`  Browser : ${report.browser || `not found (${report.browserError})`}`);
  lines.push(`  Temp    : ${report.tmp}`);
  lines.push('');

  if (IS_WIN) {
    lines.push('Windows install');
    lines.push('---------------');
    lines.push('Node.js (one of):');
    lines.push('  winget install OpenJS.NodeJS.LTS');
    lines.push('  or download from https://nodejs.org/');
    lines.push('');
    lines.push('Browser (one of):');
    lines.push('  Microsoft Edge is already installed on Windows 10/11 — no install needed.');
    lines.push('  winget install Google.Chrome');
    lines.push('  winget install Chromium.Chromium');
    lines.push('  winget install Brave.Brave');
    lines.push('');
    lines.push('If the browser is in a non-standard place, set the path for this terminal:');
    lines.push('  $env:B2S_CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"');
  } else if (IS_MAC) {
    lines.push('macOS install');
    lines.push('-------------');
    lines.push('Node.js:');
    lines.push('  brew install node@22        # or download from https://nodejs.org/');
    lines.push('');
    lines.push('Browser (one of):');
    lines.push('  brew install --cask google-chrome');
    lines.push('  brew install --cask chromium');
    lines.push('  Microsoft Edge or Brave already installed also works.');
    lines.push('');
    lines.push('Browser override:');
    lines.push('  export B2S_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"');
  } else {
    lines.push('Linux install');
    lines.push('-------------');
    lines.push('Node.js: use your distro package or nvm, version 22+.');
    lines.push('');
    lines.push('Browser (one of):');
    lines.push('  Debian/Ubuntu : sudo apt update && sudo apt install -y chromium');
    lines.push('  Fedora        : sudo dnf install -y chromium');
    lines.push('  Arch          : sudo pacman -S chromium');
    lines.push('  openSUSE      : sudo zypper install chromium');
    lines.push('  Snap          : sudo snap install chromium');
    lines.push('  Or install Google Chrome from https://www.google.com/chrome/');
    lines.push('');
    lines.push('Headless server / no desktop:');
    lines.push('  use --headless with the record command, or run inside a desktop session.');
    lines.push('  If the process runs as root, the CLI adds --no-sandbox automatically.');
  }

  lines.push('');
  lines.push('Fallback: install Chromium through Playwright');
  lines.push('---------------------------------------------');
  lines.push('If you do not want a system browser, Playwright can download one:');
  lines.push('  npx playwright install chromium');
  lines.push('  # Linux CI also: npx playwright install --with-deps chromium');
  lines.push('');
  lines.push('Then point the skill at the downloaded executable (the version folder changes):');
  if (IS_WIN) {
    lines.push('  $env:B2S_CHROME = "$env:LOCALAPPDATA\\ms-playwright\\chromium-*\\chrome-win\\chrome.exe"');
  } else if (IS_MAC) {
    lines.push('  export B2S_CHROME="$HOME/Library/Caches/ms-playwright/chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium"');
  } else {
    lines.push('  export B2S_CHROME="$HOME/.cache/ms-playwright/chromium-*/chrome-linux/chrome"');
  }
  lines.push('  # use the real expanded path; the * is a placeholder');
  lines.push('');
  lines.push('Verify');
  lines.push('------');
  lines.push(`  node "${path.join(__dirname, '..', 'browse2script.js')}" doctor`);
  lines.push('');
  lines.push('Troubleshooting');
  lines.push('---------------');
  lines.push('  "No Chromium-based browser found" -> run setup again, or set B2S_CHROME.');
  lines.push('  "No DISPLAY/WAYLAND_DISPLAY"      -> use --headless or run in a desktop session.');
  lines.push('  "CDP did not start"               -> the port may be busy; pass --port 9333.');
  lines.push('  Browser opens but no traffic      -> start recording first, then navigate.');
  lines.push('  Login page rejects automation     -> try without --headless and without --skip-all-pauses.');
  return lines.join('\n');
}

module.exports = { installGuide };
