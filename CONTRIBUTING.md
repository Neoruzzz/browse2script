# Contributing

Thanks for taking a look. `browse2script` is intentionally dependency-free, so setup is short.

## Development

```bash
git clone <repo-url>
cd browse2script
node --version   # must be 22+
node scripts/browse2script.js doctor
npm test
```

There is no `npm install` step and no build step. The CLI and tests use Node's built-in `WebSocket`, `fetch` and `fs`.

If `doctor` does not find a browser:

```bash
node scripts/browse2script.js setup
# or
npx playwright install chromium
export B2S_CHROME="$HOME/.cache/ms-playwright/chromium-*/chrome-linux/chrome"
```

## Tests

```bash
npm test
```

- `test/smoke.js` — launches headless Chromium, performs real input through CDP, records HTTP/WebSocket/actions/DOM snapshots, analyzes and checks `plan.md`.
- `test/har-smoke.js` — HAR import, API inventory, bundles and anti-bot detection.
- `test/cli-smoke.js` — `record → analyze → approaches`, readiness/stop files and `.gitignore`.

If you change the analyzer, add or update a fixture assertion rather than relying on manual inspection.

## Style

- CommonJS, Node 22+, no runtime dependencies.
- Keep `SKILL.md` a compact agent protocol. Put examples and deep notes in `references/`.
- Do not add a code generator; the agent writes the script manually.
- Keep capture/analysis artifacts deterministic and append-only where possible.
- Prefer explicit failure modes over silent recovery.

## Pull requests

- Describe the user-visible behavior change.
- Include a test or a reproducible fixture.
- Do not include real credentials, cookies, private captures or HAR files with secrets.
- Keep commits focused.

## Security

Do not report vulnerabilities in public issues. See [`SECURITY.md`](SECURITY.md).

## License

By contributing, you agree that your contribution is licensed under the MIT License.
