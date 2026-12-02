# Install and environment guide

`browse2script` needs two things:

1. Node.js 22 or newer.
2. A Chromium-based browser: Google Chrome, Chromium, Microsoft Edge or Brave.

Firefox and Safari are not supported: the recorder uses the Chromium DevTools Protocol.

Set the skill directory first (the folder containing `SKILL.md`):

```bash
SKILL_DIR="/absolute/path/to/browse2script"
```

All commands below use `"$SKILL_DIR/scripts/browse2script.js"`. Do not run `node scripts/browse2script.js` from an unrelated project.

## Check what is already installed

```bash
node --version
node "$SKILL_DIR/scripts/browse2script.js" doctor
node "$SKILL_DIR/scripts/browse2script.js" setup
```

`setup` prints the current status plus OS-specific commands.

## Windows

### Node.js

```powershell
winget install OpenJS.NodeJS.LTS
```

Or download the LTS installer from <https://nodejs.org/>.

### Browser

Microsoft Edge is already installed on Windows 10/11. That is enough. Alternatives:

```powershell
winget install Google.Chrome
winget install Chromium.Chromium
winget install Brave.Brave
```

If the browser is in a non-standard directory:

```powershell
$env:B2S_CHROME = "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

## macOS

### Node.js

```bash
brew install node@22
```

Or download from <https://nodejs.org/>.

### Browser

```bash
brew install --cask google-chrome
# or
brew install --cask chromium
```

Edge or Brave already installed also works.

Override:

```bash
export B2S_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

## Linux

### Node.js

Use the distro package, `nvm`, `fnm`, or the NodeSource repository. Version 22+.

### Browser

```bash
# Debian / Ubuntu
sudo apt update && sudo apt install -y chromium

# Fedora
sudo dnf install -y chromium

# Arch
sudo pacman -S chromium

# openSUSE
sudo zypper install chromium

# Snap
sudo snap install chromium
```

Google Chrome from <https://www.google.com/chrome/> also works.

On a headless server, either use `--headless` or run inside a desktop session. If the process runs as root, the CLI adds `--no-sandbox` automatically.

## Fallback: Playwright-downloaded Chromium

If you do not want a system browser, Playwright can download one:

```bash
npx playwright install chromium
# Linux CI, including dependencies:
npx playwright install --with-deps chromium
```

Then point `B2S_CHROME` at the downloaded executable. The version directory changes; use the real expanded path.

Linux:

```bash
export B2S_CHROME="$HOME/.cache/ms-playwright/chromium-*/chrome-linux/chrome"
```

macOS:

```bash
export B2S_CHROME="$HOME/Library/Caches/ms-playwright/chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium"
```

Windows PowerShell:

```powershell
$env:B2S_CHROME = "$env:LOCALAPPDATA\ms-playwright\chromium-*\chrome-win\chrome.exe"
```

## Docker / CI

- Install Node 22+ and Chromium (or use `npx playwright install --with-deps chromium`).
- Run recording with `--headless`.
- Mount a writable output directory for `b2s-runs/`.
- The browser profile is created under the OS temp directory.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `No Chromium-based browser found` | Run `setup`, install Chrome/Chromium/Edge/Brave, or set `B2S_CHROME`. |
| `No DISPLAY/WAYLAND_DISPLAY` | Use `--headless`, or run in a desktop session. |
| `CDP did not start` | The port is busy; pass `--port 9333`. |
| Browser opens but no traffic | Start recording before navigating; use `--url` so the CLI navigates after the recorder attaches. |
| Login page rejects automation | Use headed mode, avoid `--skip-all-pauses`, and prefer a normal Chrome install. |
| Recording stops immediately | Check Node version, browser path, and whether the process has permission to write `--out`. |
| `EACCES` on Linux | Do not run as root unless necessary; fix ownership of the output directory. |
| Corporate proxy blocks the page | Configure the system browser/proxy first; the recorder follows the browser. |

## Security

- The recorder uses a fresh temporary profile, not the user's normal profile.
- Captures contain cookies and tokens. Keep `b2s-runs/` local and out of version control.
- `secrets.env`, `requests.json` and `playwright-storage-state.json` are written with mode 0600.
