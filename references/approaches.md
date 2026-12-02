# Implementation approaches

> Scope: authorized automation and debugging. The agent writes the script manually from `plan.md`, `flow.json`, `requests.json` and `report.md`. This file explains tradeoffs so the agent can ask the user an informed question.

## Decision tree

1. Does the capture contain clicks/typing, WebSockets, or `browser-required` endpoints?
   - Yes → browser automation (or hybrid if only login needs a browser).
   - No → prefer HTTP, then choose simple vs stealth HTTP by detection level.
2. Does the project already use Python?
   - Browser → browser automation in Python.
   - HTTP → Python HTTP client (stealth TLS for medium detection).
3. Does the project use Rust?
   - HTTP → Rust HTTP client.
   - Browser → browser automation, or a separate browser service.
4. Does the project use Node/TypeScript?
   - Browser → browser automation in JS.
   - HTTP → Node HTTP client.
5. Is the user unsure?
   - Recommend the cheapest option that matches detection: simple HTTP → stealth HTTP → browser.

## Scaling priority (important)

HTTP scripts are much cheaper to scale than launching browsers: no browser process, no page render, lower CPU/RAM, easier parallelism. Do not default to Playwright just because it is the most faithful. Choose by detection level:

| Detection level | Preferred approach | What it means |
|---|---|---|
| **Low** | Simple HTTP (`requests`, Node `fetch`, Rust `reqwest`) | Public or tolerant APIs, no anti-bot, stable tokens. Cheapest. |
| **Medium** | Stealth HTTP (browser-like TLS: curl-cffi, tls-client, realistic headers, proxies, rate limiting) | Some fingerprint/header checks, but no hard JS challenge. Still much cheaper than a browser. |
| **High** | Browser automation (Playwright / real browser) | Cloudflare/DataDome/Akamai, captcha, JS challenges, signed requests, or actions/WebSockets that must be reproduced. |
| **Actions/WS** | Browser automation or hybrid | HTTP cannot replay clicks; hybrid only helps with API work after a browser login. |

Important:

- HTTP is **not stealthy by default**. `requests` is just a Python library that sends HTTP requests. A plain `requests` script is the “low” tier.
- “Stealth HTTP” means TLS impersonation, realistic headers, cookies, proxies and rate limits. It still does not execute JavaScript or solve CAPTCHAs; for those, use a browser, a manual solve, or an authorized CAPTCHA provider. See `references/anti-bot.md`.
- Browser automation is the “high” tier: most reliable, most expensive to scale.
- Hybrid is for “browser for login/challenge, HTTP for bulk API work”. It does not reproduce the UI.


## Comparison

| Approach | Kind | Good for | Main limitation |
|---|---|---|---|
| Browser automation (JS) | browser | High detection, JS apps, WebSockets, login, anti-bot | Needs a browser; expensive to scale |
| Browser automation (Python) | browser | High detection in a Python project | Needs a browser; expensive to scale |
| HTTP only — Python (browser-like TLS) | HTTP | Medium detection; clean APIs; browser fingerprint | No JavaScript; not a captcha bypass |
| HTTP only — Rust (plain reqwest) | HTTP | Low detection; Rust services/CLIs | TLS fingerprint differs; no JavaScript |
| HTTP only — Node (plain fetch) | HTTP | Low detection; Node services | TLS fingerprint differs; no JavaScript |
| Hybrid | both | Browser for login/challenge, HTTP for bulk API work | More moving parts; token handoff; no UI replay |

## How to present it

Use the harness question tool when available. Present the tiers, not a library shopping list:

> “How should I implement this?”
>
> - **HTTP, simple** (low detection) — cheapest to scale; may break if the site checks TLS/headers.
> - **HTTP, stealth** (medium detection) — browser-like TLS and headers; still much cheaper than a browser; not a captcha bypass.
> - **Browser automation** (high detection / actions / JavaScript) — most reliable, most expensive to scale.
> - **Hybrid** — browser for login/challenge, HTTP for bulk API work.
> - **Not sure** — I’ll recommend based on the capture.

If you mention `requests`, explain that it is a Python HTTP library, not a browser and not a stealth tool.

## Browser automation

Use when:

- the capture has actions, not just API calls;
- the site uses JavaScript to build requests;
- there are WebSockets;
- there are anti-bot markers;
- login/2FA/captcha is part of the flow.

The agent writes the script with the browser tool available in the project (Playwright, Puppeteer, Selenium, a browser MCP, etc.). Do not assume Playwright specifically; ask what the project uses.

## HTTP only

Use when:

- the report says `http-replayable`;
- there are no browser-only markers;
- the user only needs the API calls;
- tokens/cookies can be obtained reliably.

Two tiers:

- **Simple HTTP** (low detection): plain `requests`, Node `fetch`, Rust `reqwest`. Cheapest to scale.
- **Stealth HTTP** (medium detection): browser-like TLS and headers, for example curl-cffi or tls-client, plus realistic cookies, proxy and rate limiting. Still not a browser and not a captcha bypass.

The agent writes the HTTP calls from `requests.json`, preserving order, headers, cookies, JSON/form bodies and CSRF wiring. Never hard-code secrets.

## Hybrid

Use when login or a challenge needs a browser but the useful work is API calls. The agent:

1. Opens a browser and performs login.
2. Extracts cookies/tokens from the browser context.
3. Passes them to the HTTP client.
4. Reuses or refreshes them as needed.

Explain that this is more fragile than pure browser automation and more complex than pure HTTP.

## If the user wants a stack not listed

Write the script from the same spec. The capture is language-agnostic. Use `references/writing-script.md` for the step and request mapping.

## After choosing the approach

Ask for the language/runtime and the destination file/folder. Inspect the current project first: `package.json`, `pyproject.toml`/`requirements.txt`, `Cargo.toml`, or `go.mod` usually make the choice obvious. Do not ask what the repository already answers.
