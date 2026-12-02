> Examples only. Adapt patterns to the chosen language/framework; the spec is `flow.json` and `requests.json`.

# Writing the script manually

This skill does not generate code. The agent writes the script manually from the capture. If the user wants a language or framework that is not listed here, use the same spec: `flow.json`, `report.md`, `requests.json` and `actions.json`.

Read these files:

- `analysis/flow.json` — ordered steps, locators, values, expected requests.
- `analysis/report.md` — auth, endpoints, WebSockets, replayability, gaps.
- `analysis/requests.json` — captured requests in order (headers, bodies, status).
- `analysis/actions.json` — full element details if a locator looks wrong.
- `analysis/plan.md` — the approved human plan.

Do not invent steps or endpoints. If something is missing, say so and ask the user to record again.

## Step mapping

### `goto`

Open the URL and wait for the document:

```js
await page.goto(step.url, { waitUntil: 'domcontentloaded' });
```

### `click` / `dblclick`

Use the narrowest stable locator:

| `locator.strategy` | Playwright |
|---|---|
| `testid` | `page.getByTestId(value)` |
| `role` | `page.getByRole(role, { name, exact: true })` |
| `id` | `page.locator('#id')` |
| `label` | `page.getByLabel(value, { exact: true })` |
| `placeholder` | `page.getByPlaceholder(value)` |
| `text` | `page.getByText(value, { exact: true })` |
| `css` | `page.locator(value)` |

If the step has `expect` entries, wait for the matching response around the click:

```js
await Promise.all([
  page.waitForResponse((response) =>
    response.url().includes('/api/login') &&
    response.request().method() === 'POST'),
  page.getByTestId('login').click(),
]);
```

### `fill`

```js
await locator.fill(value);
```

If `step.secret` is true, use `step.secretRef` from the environment:

```js
await locator.fill(process.env.B2S_BODY_PASSWORD ?? '');
```

Never put passwords, tokens or cookies in the source.

### `select`

```js
await locator.selectOption(value);
```

### `check` / `uncheck`

```js
await locator.check();
await locator.uncheck();
```

### `press`

```js
await locator.press('Enter');
await locator.press('Control+A');
```

### `setInputFiles`

```js
await locator.setInputFiles('./fixtures/avatar.png');
```

`flow.json` only contains file names and sizes, not contents. Ask the user for a real path.

### `scroll`

```js
await page.evaluate((y) => window.scrollTo(0, y), step.y);
```

For an element scroll, use `locator.scrollIntoViewIfNeeded()`.

### `submit`

```js
await locator.evaluate((form) => form.requestSubmit());
```

### `drop` / `dragstart`

Use `locator.dragTo(target)` when both locators are known. Otherwise report the step as unsupported and ask the user.

## HTTP-only scripts

Use `analysis/requests.json` in order. Preserve:

- method and URL
- headers except hop-by-hop (`host`, `content-length`, `connection`, `accept-encoding`, `transfer-encoding`)
- cookies or a session header
- JSON/form body

Map captured values that appear in `secrets.env` to environment variables. For CSRF tokens produced by a previous response, extract them explicitly and reuse them; do not guess.

If the report says `browser-required`, stop and tell the user an HTTP-only script is not reliable. Offer Playwright instead.

## Auth and session

- Prefer reusing `playwright-storage-state.json` when the flow does not include a login step.
- If the flow includes a password fill, replay the login or ask the user whether to start logged in.
- If a response returns `401`/`403`, the session expired. Record again; do not invent a token.
- Keep `secrets.env`, `requests.json` and `playwright-storage-state.json` local and mode 0600.

## Anti-bot and stealth in the script

This is implementation guidance for the script, not a guarantee. See `references/anti-bot.md` for the full escalation ladder.

- If `report.md` says `browser-required` or shows provider markers, do not ship a plain HTTP script and call it done.
- **Low detection:** plain HTTP is fine; add realistic headers, retry/backoff and rate limits.
- **Medium detection:** use browser-like TLS (`curl-cffi`, `tls-client`), consistent `User-Agent`/`sec-ch-ua`/`Accept-Language`, cookies, a sticky proxy and low concurrency.
- **High detection:** use a real browser. Persistent context or `storage_state`; realistic locale/timezone/viewport; manual login/CAPTCHA if needed.
- **Cloudflare:** TLS impersonation may pass basic checks. Managed challenge/Turnstile needs a browser or a manual solve. `cf_clearance` is bound to IP + UA + session; do not hard-code it.
- **DataDome:** IP score, device/browser fingerprint and behavior matter. Use a sticky residential/mobile proxy with matching geo, consistent headers, low request rate, and browser/hybrid for the challenge.
- **CAPTCHA:** pause and ask the user to solve it (most reliable), use official test keys in development, or a CAPTCHA provider only if the user is authorized and accepts the cost. Do not claim automatic solving.
- **Test:** log the first `403`/`429`, inspect challenge HTML and cookies, and escalate one level. Do not retry aggressively.
- **Never** promise “this bypasses Cloudflare/DataDome/captcha”. Report the tradeoff and the residual risk.

## Iframes and shadow DOM

`flow.json` includes `frameUrl`, `frameSelector` and `isTop`.

- For a same-origin iframe, wrap the locator: `page.frameLocator(frameSelector).getByRole(...)`.
- If `frameSelector` is null, the iframe is cross-origin or not identified; ask the user or inspect the DOM snapshot.
- Shadow DOM may need `page.locator('host >>> inner')` or direct DOM access. Verify before promising support.

## After writing

1. Run the script.
2. Compare status codes and URLs with `report.md` / `requests.json`.
3. Check that secrets came from the environment.
4. Report what was verified and what was not.
5. If a locator fails, inspect `actions.json` and DOM snapshots; update the script and the plan.
