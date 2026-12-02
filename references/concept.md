# Concept: backend-agnostic browser-to-script

Authorized automation and debugging only. Technical access is not permission.

The goal is not “use Chromium”. The goal is:

1. Get the user to a real browser session.
2. Capture what they actually did and what the site actually did.
3. Turn that into an implementation brief a human can review.
4. Confirm the actions and the approach with the user.
5. Write the script in their stack.

Chromium + CDP is the reference backend because it gives actions and network together. The workflow should still work when the backend changes.

## The pipeline

```text
goal + permission
  → browser session
  → capture (actions + network + bundles + context)
  → analysis (user flow, API map, auth, risks, replayability)
  → implementation brief (plan.md)
  → user confirmation via question tool / chat
  → approach choice
  → manual implementation
  → verification
```

At every step, the agent must say what is known, what is inferred and what is missing.

## Backends

### 1. Bundled Chromium recorder (reference)

What you get:

- actions with locators, values, DOM context;
- HTTP request/response bodies, headers, timing;
- WebSocket frames;
- cookies and storage;
- JS/CSS bundles.

Use when the user can run a separate Chromium window. This is the default.

### 2. Harness browser tool / Playwright MCP / browser-use

If the harness already has a browser tool, use it to drive the flow and capture network. Export or translate the network capture into a HAR/JSONL, then run the same analysis.

What may be missing:

- semantic action details;
- request→action correlation;
- some response bodies.

Ask the user to describe the actions if they are not captured.

### 3. Manual HAR

The user can export a HAR from Chrome DevTools (Network → Export HAR) or another tool. Analyze it:

```bash
node "$SKILL_DIR/scripts/browse2script.js" analyze --in ./flow.har
```

A HAR has requests, not clicks. The report will say actions were not captured. The agent must ask the user to describe the flow; do not invent steps.

### 4. Screen recording + notes

Last resort. Treat it as manual evidence. Extract the API calls from the network panel if possible; ask the user for the action sequence. Do not claim structured action capture.

## What to capture

- Actions: clicks, typing, selects, uploads, keys, scroll, SPA history.
- Network: requests, responses, bodies, headers, timing, redirects.
- WebSockets: handshake and frames.
- Bundles: JS/CSS, API paths, source maps.
- Context: cookies, storage, user agent, viewport, auth schemes, CSRF.
- Risks: anti-bot, captcha, 2FA, iframes, shadow DOM, downloads, dialogs. See `references/anti-bot.md`.

## What the agent produces

A brief, not a code dump:

- what the user did;
- action → API map;
- essential endpoints and auth;
- bundles and hidden API paths;
- implementation approach and why;
- risks and open questions;
- a verification plan.

Then the agent writes the script manually in the chosen stack.

## Scaling priority

HTTP scripts are cheaper to scale than browsers. Use this order:

1. **Low detection** → simple HTTP client.
2. **Medium detection** → stealth HTTP (browser-like TLS/headers, proxies, rate limits).
3. **High detection / actions / WebSockets** → browser automation.
4. **Browser login + bulk API** → hybrid.

Do not default to a browser just because it is the most faithful. Use it when the site or the action flow actually requires it.

## Principles

- Human in the loop: the user confirms actions and approach.
- No guessing: only captured or explicitly stated facts.
- No silent approach choice.
- No secrets in code.
- Local-first: captures contain credentials.
- Honest gaps: “not captured” is a valid answer.
