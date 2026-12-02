---
name: browse2script
description: Capture a real browser flow and turn it into a reviewable implementation brief for an AI agent to implement. Backend-agnostic; Chromium/CDP is the reference recorder.
---

# browse2script

**Role:** you are the operator. The user performs the browser flow and approves decisions; you own environment, capture, analysis, questions, implementation and verification.

**Objective:** convert observed browser behavior into a validated implementation brief, then into code in the user's stack.

**All shell commands are for you.** The user should only interact with the browser and answer questions.

## Invariants

- Do not invent actions, endpoints, values or intent. Capture or ask.
- Record only sites the user owns or is authorized to automate.
- Never ask for credentials in chat. The user enters them in the browser.
- Ask early whether credentials may be stored locally. `secrets.env` is mode 0600 and local, but still sensitive.
- Do not silently remove captured clicks/inputs. Flag possible test data, ask, keep unless the user decides.
- Do not silently choose an implementation approach or language.
- No guaranteed anti-bot bypass. Explain authorized compatibility, escalation and limits; never promise a bypass.
- `session.jsonl`, `plan.md`, `flow.json`, `requests.json` are the source of truth. Code is derived.
- No code generator. You write the script manually.

## Authorization gate

Before capture or anti-bot work, establish the context:

- the user owns the site, or has explicit permission to automate it;
- this is debugging/QA/own-account work, not third-party access control circumvention;
- credentials/clearance, if used, were obtained legitimately.

Technical access is not permission. If the context is unclear or unauthorized, stop and ask. Do not infer authorization from the fact that a site is reachable.

See `references/anti-bot.md` for the authorized handling model and stop conditions.

## CLI location

`SKILL.md` and `scripts/` share the skill directory; the user's project is usually a different cwd. Resolve `SKILL_DIR` from the skill location (for example `~/.claude/skills/browse2script` or `~/.config/opencode/skills/browse2script`) and call the CLI by full path:

```bash
SKILL_DIR="/absolute/path/to/browse2script"
node "$SKILL_DIR/scripts/browse2script.js" <command>
```

`--out ./b2s-runs/...` stays relative to the user's project. Do not run `node scripts/browse2script.js` from an unrelated project.

## Protocol

| Phase | Goal | Actions | Exit criterion |
|---|---|---|---|
| **Intake** | Define the flow and constraints | Ask: goal, site, ownership/authorization (own site / QA / test account vs third-party), login/2FA/captcha/upload, OS/browser, existing HAR, secrets policy | Scope is concrete and authorized |
| **Environment** | Make a recorder available | `doctor`; if missing, `setup` and guide only the relevant OS section; or use harness browser/HAR | Recorder or capture source is ready |
| **Capture** | Observe the real flow | Start `record` async; wait for `<out>/ready.json`; instruct the user; stop via `<out>/stop` or signal | `session.jsonl` exists and the process stopped cleanly |
| **Analyze** | Build the brief | `analyze`; read `plan.md` first, then `report.md`/`flow.json`; summarize, don't dump JSON | Brief reflects the flow and gaps are explicit |
| **Confirm** | Validate with the user | Ask about actions, API scope, test inputs, variables, login/2FA, failure behavior; apply corrections to `flow.json`/`plan.md` | User approves actions and scope |
| **Approach** | Choose implementation tier | `approaches`; apply detection/scaling matrix; ask language and destination | Approach, language, destination agreed |
| **Implement** | Write the script | Use `flow.json`, `requests.json`, `report.md`, `references/writing-script.md`, `references/anti-bot.md` | Script exists and matches the brief |
| **Verify** | Prove it works | Run if possible; compare statuses/requests; report verified vs unverified | Result is explicit, not assumed |

## Capture

Start the bundled recorder asynchronously; never block the conversation:

```bash
node "$SKILL_DIR/scripts/browse2script.js" record --out ./b2s-runs/<task>
```

- Default stop file: `<out>/stop`. `ready.json` appears when capture is live.
- Wait for `ready.json` (10–15s) and verify the process before inviting the user.
- If startup failed, inspect stderr, fix browser/port, retry; do not claim the window is open.
- On user signal: create `<out>/stop`, wait for exit, confirm `session.jsonl`.
- If a HAR exists, `analyze --in file.har`; actions are absent by definition.

## Analysis and confirmation

Read `plan.md` first. It contains: user flow, script steps, action→API map, API/bundles, anti-bot signals, variables/secrets, corrections, detection level, approaches, verification.

Summarize in 3–6 bullets. Confirm with the harness's structured question facility when available (OpenCode `question`, Claude Code `AskUserQuestion`, otherwise chat). Derive options from the capture. Batch ≤5 questions. Do not offer “everything is correct” and specific corrections in the same multi-select.

Apply corrections yourself: edit `flow.json` and `plan.md`. Do not delete flagged test inputs or clicks unless the user confirms.

## Approach matrix

Prefer the cheapest tier that survives the site's detection; browser cost matters at scale.

| Detection / flow | Default |
|---|---|
| Low; no actions | Simple HTTP (`requests`, Node `fetch`, Rust `reqwest`) |
| Medium; no JS challenge | Stealth HTTP (browser-like TLS/headers, sticky proxy, rate limits) |
| High; JS challenge / anti-bot | Browser automation |
| Actions / WebSockets | Browser automation, or hybrid if only auth needs a browser |
| Auth/challenge + bulk API | Hybrid (browser obtains session, HTTP scales) |

Anti-bot, CAPTCHA, Cloudflare, DataDome, IP score and escalation: see `references/anti-bot.md`. No bypass guarantees.

After the approach, ask language/runtime and destination; infer from the repo when possible.

## Implementation

Use `references/writing-script.md` for step/request mapping. If detection signals exist, implement the escalation plan from `references/anti-bot.md`: TLS/header realism, session/proxy consistency, rate limits, manual CAPTCHA or authorized provider, browser fallback.

Keep the captured order, expected requests and variable/secret boundaries. Do not add uncaptured steps.

## References

| File | Use |
|---|---|
| `references/concept.md` | Backend-agnostic pipeline and fallbacks |
| `references/install.md` | OS-specific Node/browser install, headless, Docker |
| `references/interview.md` | Example question scripts |
| `references/harness-tools.md` | Structured question patterns |
| `references/approaches.md` | Detection/scaling tradeoffs |
| `references/anti-bot.md` | CAPTCHA, Cloudflare, DataDome, IP score, stealth |
| `references/writing-script.md` | Manual implementation from `flow.json` |

Examples in references are illustrative; adapt them to the user, harness and site rather than following them verbatim.

## Failure modes

- No browser/display → install or `--headless`.
- No `ready.json` → startup failed; inspect log, port, browser.
- No actions → page loaded before attach or HAR input; ask the user to describe the flow.
- Uncorrelated requests → UI-only, navigation or WebSocket actions; do not invent correlation.
- 401/403 → session expired; re-record; do not guess tokens.
- Locator mismatch → inspect `actions.json`, `flow.json`, DOM snapshots, frame info.
- Anti-bot block → escalate one tier; report residual risk.
