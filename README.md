<p align="center">
  <a href="README.ru.md">Русский</a> ·
  <strong>English</strong>
</p>

<h1 align="center">browse2script</h1>

<p align="center"><strong>Turn a real browser flow into a reviewable implementation brief.</strong></p>

<p align="center">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&amp;logoColor=white">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-brightgreen">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="Tests included" src="https://img.shields.io/badge/tests-included-brightgreen">
  <img alt="Status beta" src="https://img.shields.io/badge/status-beta-orange">
</p>

---

`browse2script` is a skill for AI agents. It brings a non-technical user to a clean browser, records what they actually do, captures the API calls and JavaScript bundles behind it, and turns the session into an implementation brief the user can review and correct.

No code generator. No npm install. No build step. The agent writes the final script in the user's stack.

## Why

Network panels show traffic. Screen recordings show pixels. Neither tells you **which click caused which request** or **what the script must repeat**.

`browse2script` records both layers and correlates them:

- clicks, typing, selects, uploads, key presses, scrolling, SPA history
- HTTP requests and responses: bodies, headers, auth, timing, redirects
- WebSocket handshakes and every frame
- cookies, localStorage/sessionStorage, console, exceptions, dialogs, downloads
- stable locators, roles, accessible names and DOM context for every action
- JS/CSS bundles and the API paths hidden inside them

The result is a **human-reviewable plan**, not a black-box recording.

## How it works

```text
intake & authorization
        │
        ▼
environment check ──► install browser / use harness browser / HAR
        │
        ▼
record the flow in a clean Chromium
        │
        ▼
analyze actions + HTTP + WebSockets + bundles + auth
        │
        ▼
plan.md ──► user confirms / corrects
        │
        ▼
choose approach + language + destination
        │
        ▼
agent writes the script ──► verify against the capture
```

The skill is backend-agnostic: Chromium + CDP is the reference recorder, but a harness browser tool or a HAR export can feed the same analysis.

## What you get

| Artifact | Purpose |
|---|---|
| `analysis/plan.md` | **Main review surface.** User flow, script steps, action→API map, API/bundles, anti-bot signals, variables, corrections, approaches, verification. |
| `analysis/report.md` | Endpoints, WebSockets, auth, replayability, gaps. |
| `analysis/flow.json` | Machine-readable replay spec. |
| `analysis/actions.json` | Semantic steps with locators and element details. |
| `analysis/requests.json` | Chronological replay requests (mode 0600). |
| `analysis/inventory.json` | Normalized endpoints and stats. |
| `analysis/timeline.json` | Merged action/network timeline. |
| `analysis/websockets.json` | Grouped WebSocket frames. |
| `analysis/bundles/` | Extracted JS/CSS and API paths. |
| `analysis/secrets.env` | Captured credentials (mode 0600, git-ignored). |

See [`examples/plan.md`](examples/plan.md) for a sanitized real plan.

## Requirements

- **Node.js 22+** — uses built-in `WebSocket`, `fetch` and `fs`.
- A Chromium-based browser for the bundled recorder:
  - Google Chrome
  - Chromium
  - Microsoft Edge
  - Brave
- Firefox and Safari are not supported by the bundled backend.

No `npm install`. No build step. No runtime dependencies.

## Install

### As an OpenCode skill

```bash
git clone https://github.com/Neoruzzz/browse2script ~/Projects/browse2script
ln -s ~/Projects/browse2script ~/.config/opencode/skills/browse2script
```

OpenCode discovers skills in `~/.config/opencode/skills/`. The folder must contain `SKILL.md`.

### As a Claude Code skill

```bash
git clone https://github.com/Neoruzzz/browse2script ~/.claude/skills/browse2script
```

Or symlink it the same way as above.

Windows: copy or clone the folder to `%USERPROFILE%\.claude\skills\browse2script` or `%USERPROFILE%\.config\opencode\skills\browse2script`; a symlink is optional.

### From source

```bash
git clone https://github.com/Neoruzzz/browse2script
cd browse2script
node scripts/browse2script.js doctor
```

When the skill is installed outside this repo, set `SKILL_DIR` to the folder containing `SKILL.md` and use the full CLI path:

```bash
SKILL_DIR="$HOME/.config/opencode/skills/browse2script"
node "$SKILL_DIR/scripts/browse2script.js" doctor
```

Windows PowerShell:

```powershell
$SkillDir = "$HOME\.claude\skills\browse2script"
node "$SkillDir\scripts\browse2script.js" doctor
```

### Browser

If `doctor` does not find a browser, run:

```bash
node scripts/browse2script.js setup
```

It prints OS-specific commands for Windows, macOS and Linux, plus a Playwright-downloaded Chromium fallback:

```bash
npx playwright install chromium
export B2S_CHROME="$HOME/.cache/ms-playwright/chromium-*/chrome-linux/chrome"
```

Use the real expanded path; the `*` is a placeholder.

## Quick start

```bash
# 1. check the environment
node scripts/browse2script.js doctor

# 2. start a clean recording (runs in the background in the agent's session)
node scripts/browse2script.js record --out ./b2s-runs/my-flow

# 3. the user performs the flow in the separate browser window
#    when finished, the agent creates:
#    ./b2s-runs/my-flow/stop

# 4. analyze
node scripts/browse2script.js analyze --in ./b2s-runs/my-flow

# 5. review plan.md with the user, apply corrections

# 6. choose an approach
node scripts/browse2script.js approaches --in ./b2s-runs/my-flow/analysis
```

The command examples above assume you are in this repository. For an installed skill, replace `node scripts/browse2script.js` with `node "$SKILL_DIR/scripts/browse2script.js"`.

`--out` stays relative to the user's project. The recorder writes `ready.json` when it is actually running and a `.gitignore` into the run directory.

## Implementation approaches

HTTP is much cheaper to scale than launching browsers. The skill chooses the cheapest tier that survives the site's detection, not the most faithful one by default.

| Detection / flow | Default approach |
|---|---|
| Low; no actions | Simple HTTP: `requests`, Node `fetch`, Rust `reqwest` |
| Medium; no JS challenge | Compatibility HTTP: browser-like TLS/headers, stable egress, rate limits (`curl-cffi`, `tls-client`) |
| High; JS challenge / anti-bot | Browser automation: Playwright or a real browser |
| Actions / WebSockets | Browser automation, or hybrid if only auth needs a browser |
| Auth/challenge + bulk API | Hybrid: browser obtains the session, HTTP scales |

## Anti-bot reality

Authorized automation and debugging only. There is no universal bypass. The skill explains the escalation ladder instead of promising magic:

- **Cloudflare** — browser-like TLS may reduce false positives on basic checks; managed challenge/Turnstile needs a browser or manual resolution; `cf_clearance` is tied to IP + UA + session.
- **DataDome** — IP score, device/browser fingerprint and behavior matter; stable egress, consistent headers and low rate help; browser/hybrid for challenges.
- **CAPTCHA** — manual resolution is reliable; official test keys for development; an authorized provider only if the user accepts cost and terms.
- **IP score** — datacenter IPs perform worse than residential/mobile; keep geo/session consistent and avoid aggressive rotation.

Read [`references/anti-bot.md`](references/anti-bot.md) for the authorized handling model and stop conditions.

## Agent workflow

The skill is a protocol, not a tutorial. `SKILL.md` defines invariants, phases and decision matrices; `references/` contains examples and deeper notes.

| Phase | What the agent does |
|---|---|
| Intake | Defines the flow, authorization, login/2FA/CAPTCHA, secrets policy. |
| Environment | Runs `doctor`/`setup`; or uses an existing browser/HAR. |
| Capture | Starts `record` async, waits for `ready.json`, instructs the user, stops on signal. |
| Analyze | Reads `plan.md`, `report.md`, `flow.json`; summarizes, does not dump JSON. |
| Confirm | Uses the harness question tool or chat; applies corrections to `flow.json` and `plan.md`. |
| Approach | Picks detection tier, language and destination. |
| Implement | Writes the script manually from the capture. |
| Verify | Runs it if possible and reports verified vs unverified. |

## CLI

| Command | Purpose |
|---|---|
| `doctor` | Check Node, WebSocket, fetch, temp dir and browser. |
| `setup` | Print OS-specific install and troubleshooting steps. |
| `record --out DIR` | Start a clean Chromium recording. Stop file defaults to `DIR/stop`; readiness is `DIR/ready.json`. |
| `analyze --in PATH` | Analyze a run directory, `session.jsonl` or a HAR file. |
| `approaches --in DIR` | Show detection level, scaling note and approach recommendations. |

Useful `record` flags: `--headless`, `--screenshots`, `--dom-snapshots`, `--port`, `--url`, `--duration`, `--stop-file`, `--actions 0`.

`analyze` writes `plan.md`, `report.md`, `flow.json`, `actions.json`, `inventory.json`, `timeline.json`, `requests.json`, `websockets.json`, bundles and secrets. Use `--secrets 0` to avoid writing credentials.

## Example plan

A short excerpt from [`examples/plan.md`](examples/plan.md):

```text
## Action → API map

| # | Action | Request | Status |
|---|---|---|---|
| 1 | goto   | GET /login                  | 200 |
| 4 | click  | POST /api/auth/login       | 200 |
| 5 | click  | GET /api/reports           | 200 |
| 6 | select | GET /api/reports?range=30d | 200 |
```

The plan also includes bundles/API paths, anti-bot signals, variables, user corrections, implementation approaches and a verification checklist.

## Architecture

```text
scripts/
  browse2script.js          CLI: doctor, setup, record, analyze, approaches
  lib/
    platform.js             OS/browser detection, free port, temp profile
    cdp.js                  minimal CDP client over Node's built-in WebSocket
    capture.js              network + WebSocket + action recorder
    page-agent.injected.js  in-page semantic action agent
    analyze.js              correlation, inventory, secrets, report, plan
    approaches.js           detection/scaling recommendations
    setup.js                cross-platform install guide
    har.js                  HAR import
    args.js, util.js        helpers
references/
  concept.md                backend-agnostic pipeline
  install.md                OS install, headless, Docker
  interview.md              example question scripts
  harness-tools.md          structured question patterns
  approaches.md             detection/scaling tradeoffs
  anti-bot.md               authorized handling and stop conditions
  writing-script.md         manual implementation guide
test/
  fixture-server.js         local app with API and WebSocket echo
  smoke.js                  end-to-end record/analyze/plan test
  har-smoke.js              HAR import test
  cli-smoke.js              CLI test
examples/
  plan.md                   sanitized real example
```

## Tests

```bash
npm test
```

The suite launches headless Chromium, performs real mouse/keyboard input through CDP, records HTTP/WebSocket/actions/DOM snapshots, analyzes the session, checks `plan.md`, imports a HAR, and exercises the CLI.

## Security and privacy

- `b2s-runs/` is git-ignored; the recorder also writes `.gitignore` into the run directory and `b2s-runs/`.
- Captures contain cookies, tokens and personal data. Keep them local.
- `secrets.env`, `requests.json` and `playwright-storage-state.json` are mode 0600.
- Reports mask credentials.
- Never commit `b2s-runs/`, `secrets.env` or exported HAR files with credentials.
- Only record sites you own or are authorized to automate.

See [`SECURITY.md`](SECURITY.md) for reporting and handling.

## Limitations

- Action capture starts when the recorder attaches; navigate after recording starts.
- Cached, streamed, canceled or cross-origin responses may have no body.
- Password input values are not read; when a login request exposes the password it is saved as `B2S_BODY_PASSWORD`.
- Iframe/shadow-DOM locators may need manual adjustment; frame info is captured.
- The injected page agent can be detected by aggressive anti-bot scripts.
- HTTP replay can fail because of TLS fingerprints, JavaScript challenges or short-lived tokens.
- HAR input has requests, not actions; the user must describe the actions.
- Bundle analysis is static: it finds strings, not authorization.
- This is not a guaranteed anti-bot bypass. Cloudflare/DataDome/CAPTCHA have limits; see `references/anti-bot.md`.

## Contributing

Issues, test scenarios and PRs are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md). Please do not attach real credentials or private captures to issues.

## License

[MIT](LICENSE) © browse2script contributors
