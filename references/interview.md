> Examples only. Adapt wording, tool names and option counts to the user and the harness.

# Interview scripts

The user is a vibe coder, not a CDP/Playwright expert. Ask a few questions at a time. Do not ask for passwords or tokens. Speak the user's language.

## Phase 0 — Intake

Ask these in one short message, as a numbered list. Skip anything the user already answered.

1. “What site do you want to automate, and what should the script do from start to finish?”
2. “Is this your account/site, and are you allowed to automate it?”
3. “Does the flow need login, 2FA, captcha, or a file upload?”
4. “What OS are you on — Windows, macOS or Linux? Do you already have Chrome, Edge, Chromium or Brave?”
5. “Do you want a real-browser script, an HTTP-only script, or should I recommend after I see the flow?”
6. “Are passwords/tokens okay in the local capture? `secrets.env` stays on your machine, mode 0600, but it does contain credentials. If not, I can run analysis with `--secrets 0` and ask you for values at run time.”

If the user is vague (“make a bot for this site”), ask for one concrete happy-path scenario: what they open, what they click, what success looks like.

## Phase 1 — Environment

If `doctor` fails, show only the relevant section from `references/install.md`, then ask:

> “May I guide you through installing Chromium/Node, or do you want to install it yourself and tell me when it is ready?”

Do not run installers without consent.

## Phase 2 — Recording instructions

Say:

> “I’m starting a separate Chrome window with a clean profile. Use that window, not your normal browser.
> Do the whole flow from the beginning to the end, slowly. If there is login or 2FA, do it yourself in that window.
> Do not close the window. When you are done, write **done** here. I’ll stop the recorder and analyze it.”

Translate the trigger word (“done”) into the user’s language when you speak to them.

If the user asks how to stop manually:

> “If you prefer, press Ctrl+C in the recorder terminal. But normally you just tell me ‘done’ and I stop it.”

If the user makes a mistake:

> “Say ‘stop’ and we’ll discard this run and record again. Don’t try to fix it by clicking around after the mistake.”

## Phase 3 — Plan review

After analysis, present:

1. A 3–6 bullet summary of what was captured.
2. The numbered plan from `plan.md`.
3. A short list of what is uncertain or missing.

Then ask:

- “Are all steps correct? Anything to remove or add?”
- “Which values should become variables — email, name, amount, search query?”
- “Do you want the script to log in again, or start from the saved session?”
- “Are there file uploads? What real local paths should they use?”
- “Do you need waits, retries, or a different order?”
- “Is any captured data sensitive and should not be included?”

If `plan.md` flags possible test inputs, ask whether they were intentional. Keep them in the capture until the user decides; do not silently remove clicks or values.

If the user writes corrections in `plan.md`, read that file and apply the corrections to `flow.json` and `plan.md`. If they reply in chat, apply them yourself.

Example correction handling:

> User: “Remove the newsletter checkbox and make the email a variable.”
>
> Agent: removes the checkbox step from `flow.json`, replaces the email literal with `{{email}}`, updates `plan.md`, and shows only the changed lines.

Do not proceed until the user confirms the plan.

## Phase 4 — Implementation approach

Run `node "$SKILL_DIR/scripts/browse2script.js" approaches --in <analysis>` and explain:

> “There are three tiers:
> - **HTTP, simple** — cheapest to scale; works on low-detection APIs. May break if the site checks TLS or headers.
> - **HTTP, stealth** — browser-like TLS and headers for medium detection. Still much cheaper than a browser; not a captcha bypass.
> - **Browser automation** — for high detection, JavaScript challenges, actions and WebSockets. Most reliable, most expensive to scale.
>
> A hybrid uses a browser for login/challenge and HTTP for bulk API work.
>
> For this capture I recommend **<X>** because <reason>. Which one do you want?”

HTTP is the priority for scaling. Use a browser only when detection or the action flow requires it. Do not default to a browser just because it is more faithful.

If you mention `requests`, explain that it is a Python HTTP library, not a browser and not a stealth tool. Say it is suitable for simple/test APIs and can be blocked where a browser is required. The stealth HTTP tier uses a different client (for example curl-cffi) with browser-like TLS.

If the user says “whatever works”, recommend browser automation and say why. Do not silently pick HTTP-only.

**Stealth is part of the implementation, not a guarantee.** The skill can apply best-effort browser patches, stealth HTTP (TLS/headers/proxies/session), browser automation, hybrid token handoff, manual CAPTCHA, or an authorized CAPTCHA provider. It does not promise to defeat Cloudflare/DataDome/captcha/2FA. Explain the escalation ladder from `references/anti-bot.md` and test honestly.

Use the harness question tool if available (see `references/harness-tools.md`).

Then ask:

> “Which language/runtime should I use, and where should the script live?”

Inspect the current project first:

- Python project → propose Python.
- `package.json` → propose Node/TypeScript.
- `Cargo.toml` → propose Rust.
- Go module → propose Go.
- Nothing obvious → ask directly and suggest a small standalone folder.

Do not ask what you can infer from the repository.

## Phase 5 — Write the script

Before writing, confirm:

- Actions and scope approved.
- Implementation approach chosen.
- Language/runtime chosen.
- Destination path chosen.
- Secrets handling understood: they live in `secrets.env`, not in the script.

The agent writes the code manually. Use `references/writing-script.md` for the step and request mapping. Do not use a code generator; this skill does not ship one.

After writing, show the files and the install/run commands. Ask before installing packages.

## Phase 6 — Verification

Ask:

> “Do you want me to run the script now and compare it with the capture?”

If yes and the runtime is installed, run it. If not, give the install command and wait.

When something fails, ask for the exact error/status and check in this order:

1. Is the site reachable and the start URL the same?
2. Is the session still valid (401/403)?
3. Is the locator still present in `actions.json` / DOM snapshots?
4. Is the request order the same?
5. Did an anti-bot challenge appear?

Report the result plainly:

> “Verified: the flow reaches the dashboard and POST /api/login returns 200. Not verified: the file upload, because the real file path is missing.”

## Tone

- No jargon unless the user uses it first.
- Explain “browser replay” vs “HTTP replay” with a one-line analogy, not a lecture.
- Ask one decision at a time when the user seems unsure.
- Never blame the user for a failed replay; explain the technical reason.
