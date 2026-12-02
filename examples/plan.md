# Script plan — browse2script

> Example output (sanitized). A real capture includes the actual local paths and masked credentials.

## What to build

- Goal: _fill in one sentence — what should the script do?_
- Start URL: https://app.example.com/login
- Browser: Chrome/140
- Captured: 9 script step(s), 6 endpoint(s), 0 WebSocket URL(s), 3 bundle(s)

## What the user did

1. Opened https://app.example.com/login
2. Typed "ada@example.com" into "Email"
3. Typed into "Password" (12 chars, hidden)
4. Clicked button "Sign in"
5. Clicked link "Reports"
6. Selected "Last 30 days" in "Period"
7. Clicked button "Export CSV"
8. Clicked button "Download"
9. Closed the page

## Script plan (review this)

1. Open https://app.example.com/login; wait for GET /login → 200
2. Fill "Email" with "ada@example.com" (consider variable `{{email}}`)
3. Fill "Password" with `env:B2S_BODY_PASSWORD` (secret, never hard-code it)
4. Click button "Sign in"; wait for POST /api/auth/login → 200
5. Click link "Reports"; wait for GET /api/reports → 200
6. Select "Last 30 days" in "Period"; wait for GET /api/reports?range=30d → 200
7. Click button "Export CSV"; wait for POST /api/reports/export → 202
8. Click button "Download"; wait for GET /api/reports/export/42/download → 200
   - The action downloads a file; the browser target is not reproducible by an HTTP-only script without saving the stream.
9. Close the page.

## Action → API map

| # | Action | Request | Status |
|---|---|---|---|
| 1 | goto | GET `/login` | 200 |
| 4 | click | POST `/api/auth/login` | 200 |
| 5 | click | GET `/api/reports` | 200 |
| 6 | select | GET `/api/reports?range=30d` | 200 |
| 7 | click | POST `/api/reports/export` | 202 |
| 8 | click | GET `/api/reports/export/42/download` | 200 |

## API and JS bundles

Essential endpoints:

- **POST app.example.com/api/auth/login** x1; statuses `{"200":1}`; auth; csrf `x-csrf-token`
- **GET app.example.com/api/reports** x2; statuses `{"200":2}`; auth
- **POST app.example.com/api/reports/export** x1; statuses `{"202":1}`; auth
- **GET app.example.com/api/reports/export/{id}/download** x1; statuses `{"200":1}`; auth

Extracted JS/CSS and API paths:

- `https://app.example.com/assets/app.4f2a.js` → `bundles/003-app.4f2a.js`
  - paths: `/api/auth/login`, `/api/reports`, `/api/reports/export`
  - hosts: `https://app.example.com`
- `https://app.example.com/assets/vendor.91c2.js` → `bundles/002-vendor.91c2.js`

## Implementation brief

- Recommended approach: **Browser automation — JavaScript** — faithful replay of the recorded actions.
- Why: the capture contains user actions, a login form, a file download and a CSRF header.
- The agent writes the script manually. There is no code generator; `flow.json`, `requests.json` and this plan are the source of truth.
- Browser-required endpoints: 0.
- WebSocket URLs: 0.
- Credentials are in `secrets.env`; do not hard-code them.

## Questions to confirm with the user

- Did you perform exactly these actions? Anything missing or extra?
- Are all listed endpoints in scope?
- Which values should become variables?
- Is login/2FA/captcha part of the flow, or should the script start from a saved session?
- Which implementation approach do you want?
- Where should the downloaded CSV go?

## Variables and secrets to confirm

Captured input values:

- Email: `"ada@example.com"` → suggest `{{email}}`
- Period: `"Last 30 days"`

Secret inputs:

- Password: `env:B2S_BODY_PASSWORD`

Captured credentials: 4 (see `secrets.env`)

- `B2S_COOKIE_HEADER` ← request header Cookie (ses***9f)
- `B2S_COOKIE_SESSION` ← request cookie (ses***9f)
- `B2S_X_CSRF_TOKEN` ← request header x-csrf-token (csrf***7a)
- `B2S_BODY_PASSWORD` ← request body password (***)

## User corrections

Write corrections here, or tell the agent in chat. The agent will update `flow.json` and `plan.md`.

- [ ] Remove steps:
- [ ] Add steps:
- [ ] Replace values with variables:
- [ ] Start from an already logged-in session:
- [ ] Add waits, retries or timeouts:
- [ ] Change files, selectors or frame handling:
- [ ] Other:

## Choose an implementation approach

This capture contains actions and a file download. Browser automation is the safe default.

Recommended:

- **Browser automation — JavaScript** — faithful replay of the recorded actions.
- **Browser automation — Python** — same fidelity, Python project.

All approaches:

- **Browser automation — JavaScript** (browser, JavaScript/TypeScript) — safe default.
  - requires: Playwright or another browser automation harness
  - note: slower, but closest to what the user did
- **HTTP only — Python** (http, Python) — clean APIs only.
  - requires: an HTTP client with browser-like TLS
  - note: no page JavaScript; the download must be handled separately
- **Hybrid — browser login + HTTP API** (hybrid, any) — browser for login, HTTP for reports.
  - requires: browser tool + HTTP client
  - note: token handoff and CSRF wiring

Ask the user which approach they want. Do not choose silently.

## How to finish

1. User confirms the plan or writes corrections.
2. Agent updates `flow.json` and this plan if needed.
3. Agent writes the script manually in the chosen language/framework.
4. Run the script and compare it with the captured report.
5. If it fails, check auth expiry, locators, waits, anti-bot markers and file downloads.

## Verification checklist

- [ ] The script opens the same start URL.
- [ ] Every planned action is present and in the right order.
- [ ] Expected requests return the same status codes.
- [ ] Secrets come from `secrets.env`, not from hard-coded strings.
- [ ] The CSV download is saved to a real path.
- [ ] Login/2FA is either replayed or intentionally replaced with a saved session.

## Known gaps

- The download is a browser download, not a plain HTTP response body; the HTTP-only approach needs a separate stream/download step.
- Password input values are not read; the login request exposes the password as `B2S_BODY_PASSWORD`.
- The injected action agent can be detected by aggressive anti-bot scripts.
