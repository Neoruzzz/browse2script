# Security

`browse2script` captures real browser sessions. Captures can contain cookies, authorization headers, CSRF tokens, personal data and full response bodies.

## Reporting a vulnerability

Do not open a public issue for security problems. Contact the maintainers privately and include:

- affected version/commit;
- reproduction steps;
- impact;
- whether credentials or personal data are involved.

Do not attach real captures, `secrets.env`, HAR files or cookies. Redact aggressively.

## Data handling

- `b2s-runs/` is git-ignored. The recorder also writes `.gitignore` into the run directory and `b2s-runs/`.
- `secrets.env`, `requests.json` and `playwright-storage-state.json` are written with mode 0600.
- Reports mask credential values.
- HAR imports and DOM snapshots can contain sensitive data; treat them as secrets.

## Authorized use

Use the skill only on sites you own or are explicitly authorized to automate. `references/anti-bot.md` is a compatibility and escalation guide, not a permission to bypass access controls. Do not use it to:

- access accounts or data without authorization;
- resolve CAPTCHAs on third-party sites without consent;
- evade bans or access controls;
- collect personal data in violation of applicable law or site terms.

## Supported versions

Security fixes target the current `main` branch and the latest tagged release.
