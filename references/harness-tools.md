> Examples only. Adapt wording, tool names and option counts to the user and the harness.

# Using harness question tools

The agent should not dump a plan and hope the user reads it. It should ask targeted questions with options derived from the capture.

## Tool names

Use whatever the harness provides:

- OpenCode: the `question` tool.
- Claude Code: `AskUserQuestion`.
- Other harnesses: an “ask user”, “confirm”, or human-in-the-loop tool.
- If none exists, ask in chat with a short numbered list.

Do not use a question tool for things you can read from the capture. Use it for decisions and confirmation.

## Good question patterns

### Confirm the actions

Multi-select. Options are the captured steps.

> “These are the actions I captured. Which ones did you actually do?”
>
> - [x] Opened `/dashboard`
> - [x] Filled “Email”
> - [x] Clicked “Log in”
> - [ ] Clicked “Load items”
> - [ ] Opened WebSocket

If an action is missing, ask them to describe it and record again.

### Confirm the API scope

Multi-select. Options are essential endpoints from `report.md` / `inventory.json`.

> “Which API calls are in scope for the script?”
>
> - [x] POST `/api/login`
> - [x] GET `/api/items`
> - [ ] GET `/analytics`
> - [ ] POST `/api/logout`

### Choose the approach

Single-select.

> “How should I implement this?”
>
> - HTTP, simple (low detection) — cheapest to scale; may break if the site checks TLS/headers.
> - HTTP, stealth (medium detection) — browser-like TLS/headers; still much cheaper than a browser; not a captcha bypass.
> - Browser automation (high detection / actions / JavaScript) — most reliable, most expensive to scale.
> - Hybrid — browser for login/challenge, HTTP for bulk API work.
> - Not sure — I’ll recommend based on the capture.

### Confirm login/2FA

Single-select.

> “How should the script handle login?”
>
> - Replay the login form.
> - Start from a saved session.
> - Login is not part of this flow.
> - I need to tell you about 2FA/captcha.

### Confirm sensitive data / secrets policy

Single-select.

> “Passwords and tokens will be captured into a local `secrets.env` (mode 0600, git-ignored). Is that okay?”
>
> - Yes, keep them local so the script can replay the login.
> - No, run analysis without storing secrets (`--secrets 0`); I’ll provide values at run time.
> - This flow has no credentials.

### Choose language and destination

Ask only if the project does not make it obvious.

> “Which language/runtime should I use?”
>
> - Python
> - Node/TypeScript
> - Rust
> - Go
> - Other

> “Where should I save it?”
>
> - `./scripts/<name>` (recommended for a small script)
> - Inside the existing project (tell me the folder)
> - A new standalone folder

### Choose variables

Multi-select. Options are captured input values.

> “Which captured values should be variables?”
>
> - Email (`user@example.com`)
> - Search query (`shoes`)
> - Amount (`100`)
> - Keep as constants

### Confirm sensitive data

Multi-select.

> “Any captured data that must not be included?”
>
> - Cookies/tokens (always excluded from source, loaded from env)
> - Email
> - Address
> - Payment data
> - None

## Rules

- Batch 3–5 questions, not ten.
- Every option must come from the capture or the user’s words.
- Do not offer an option the agent cannot implement.
- If the user picks “not sure”, recommend and explain.
- Do not mix “everything is correct” with specific correction options in a multi-select. Use a single-select confirmation first, then a separate multi-select for changes.
- After the answer, restate the decision in one line and proceed.
- If the harness has no question tool, ask the same questions in chat and wait.

## Example flow

1. Analyze.
2. Show a 4-bullet summary.
3. Ask the action-confirmation multi-select.
4. Ask the API-scope multi-select.
5. Ask the approach single-select.
6. Ask the login single-select.
7. Apply corrections, restate the plan, write the script.

Do not ask about the implementation approach or language before the actions are confirmed.
