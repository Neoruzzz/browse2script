# Detection, compatibility and escalation

> Scope: authorized automation and debugging only. This document describes how
> bot-protection signals work, what options exist for sites the user owns or is
> permitted to automate, and when to stop. It is not a guide to circumventing
> access controls, stealing credentials, or resolving CAPTCHAs without consent.

## Terms

- **Handling / compatibility** — making an authorized client behave consistently with the browser session it is allowed to use. “Compatibility HTTP” is the same tier often called “stealth HTTP”.
- **Escalation** — moving from simple HTTP to compatibility HTTP to a real browser when the site requires it.
- **Resolution** — asking the user to complete a human challenge, or using an authorized provider when the site and user allow it.

“Bypass” is not a guarantee this skill can make. The useful question is: which signals does the site check, which authorized option fits, and when do we stop?

## Signal model

Bot protection is multi-layered. A client may pass one layer and fail another.

| Layer | Typical signals | What it means |
|---|---|---|
| TLS | JA3/JA4, cipher order, ALPN, HTTP/2 settings | The client fingerprint differs from a browser |
| Headers | order, casing, `User-Agent`, `sec-ch-ua`, `Accept-Language`, `Referer` | The request does not look like the captured browser |
| IP reputation | datacenter vs residential/mobile, ASN, geo, history, rate | The source looks like infrastructure or is overused |
| Session | `cf_clearance`, `__cf_bm`, `datadome`, `_abck`, `bm_sz`, `incap_ses`, `_px` | Clearance/cookies are missing, expired or bound to another IP/UA |
| Browser fingerprint | canvas, WebGL, fonts, timezone, locale, screen, WebRTC | The browser environment is inconsistent or synthetic |
| Behavior | timing, mouse/keys, navigation order, request bursts | Traffic is too regular, too fast or out of order |
| JS challenge | Cloudflare managed challenge/Turnstile, Akamai, PerimeterX, Imperva | A script must run and produce a token |
| CAPTCHA | reCAPTCHA, hCaptcha, Turnstile, image puzzles | A human verification step is required |

A plain HTTP client covers TLS/headers/IP/session partially and cannot execute JS or human challenges. A browser covers more, but is still detectable and expensive.

## Escalation matrix

Use the cheapest option that works; escalate only when the site proves it needs it.

| Level | Default option | Limitations |
|---|---|---|
| Low | Simple HTTP (`requests`, Node `fetch`, Rust `reqwest`) | No JS, no browser fingerprint |
| Medium | Compatibility HTTP: browser-like TLS (`curl-cffi`, `tls-client`), realistic headers, cookies, stable egress, rate limits | No JS challenge or CAPTCHA resolution |
| High | Browser automation (Playwright / real browser), persistent profile, manual login/challenge | Expensive to scale; still detectable |
| Auth/challenge + bulk API | Hybrid: browser obtains cookies/tokens/clearance; HTTP does bulk work with the same IP/UA/session | Token handoff, expiry, IP/UA binding |
| CAPTCHA | Manual resolution, official test keys, or an authorized provider | No guaranteed automatic resolution |

Do not jump to a browser if HTTP works. Do not claim HTTP when the response is a JS challenge.

## Cloudflare

- **TLS/header checks:** compatibility HTTP with browser-like TLS and headers may reduce false positives on basic checks.
- **Managed challenge / Turnstile:** requires JS execution or human verification. Use a browser or ask the user to complete it.
- **`cf_clearance`:** bound to IP + User-Agent + session. Reuse only within the same session; expect expiry.
- **Option:** try compatibility HTTP; if the response is a challenge page, escalate to browser or hybrid. Reuse browser cookies in HTTP only with the same egress and UA.

Stop condition: repeated challenge pages after escalation. Report the block; do not loop.

## DataDome

DataDome scores IP reputation, device/browser fingerprint, headers, cookies and behavior.

Authorized options:

- consistent `User-Agent`, locale, timezone and `sec-ch-ua`;
- stable egress with matching geography; prefer sticky sessions;
- low request rate/concurrency; retries with backoff;
- browser automation for login/challenge, then hybrid for API work;
- preserve the session cookies and clearance state.

Aggressive IP rotation, random UA per request or hammering usually worsens the score. If 403 persists, stop and report.

## Akamai, Imperva, PerimeterX

- **Akamai:** `_abck`, `bm_sz`, `ak_bmsc`; sensor data and behavior matter. Browser is usually required.
- **Imperva/Incapsula:** `incap_ses`, `visid_incap`, `x-iinfo`; JS challenge and IP reputation.
- **PerimeterX:** `_px`, `pxhd`; heavy browser fingerprinting.

For these, start with browser or hybrid. Compatibility HTTP is a gamble; do not claim success without testing.

## CAPTCHA

There is no guaranteed automatic resolution that this skill should promise.

| Option | When to use | Cost/limit |
|---|---|---|
| Manual resolution | Always acceptable for an authorized flow | Blocks automation; most reliable |
| Official test keys | Development only | Not production |
| Authorized provider | User authorized it, site terms allow it, user accepts cost | Slow, paid, can fail |
| Avoid the challenge | Use an authenticated session, official API, or a flow that does not trigger it | Requires a different flow |
| Accessibility alternative | Where the site offers it | Not always available |

Do not auto-resolve CAPTCHAs on third-party sites without authorization. Do not present resolution as guaranteed.

## IP score and egress

For DataDome-like systems, IP score is often decisive.

- Datacenter IPs are usually scored worse than residential/mobile.
- Keep egress geo/ASN consistent with the account and `Accept-Language`/timezone.
- Prefer sticky sessions; changing IP mid-session breaks cookies/clearance.
- Warm up slowly; respect rate limits; use concurrency limits and backoff.
- Aggressive rotation usually raises the score instead of helping.
- A proxy changes one signal; it is not a bypass.

## Implementation patterns

### Compatibility HTTP (`curl-cffi`, `tls-client`)

- Browser-like TLS impersonation and header order/casing.
- Consistent `User-Agent`, `sec-ch-ua`, `Accept-Language`, `Referer`.
- Session cookies, stable egress, rate limits, backoff on 403/429.
- Does not execute JS, does not resolve CAPTCHA.

### Browser automation (Playwright)

- Persistent context or `storage_state`; avoid a new fingerprint every run.
- Realistic `userAgent`, `locale`, `timezoneId`, viewport, device scale.
- Prefer headed mode for challenged sites.
- Manual login/CAPTCHA when needed.
- Human-like pacing; avoid robotic bursts.
- Best-effort patches only; no guarantee.

### Hybrid

1. Browser logs in or completes the challenge.
2. Export cookies, clearance, tokens and UA.
3. HTTP client uses the same egress and UA.
4. Refresh on expiry.

If IP/UA differ, clearance usually fails.

## Verification

- Compare browser vs HTTP responses: status, headers, challenge HTML, cookies.
- Log the first blocked response; do not retry blindly.
- Classify the block: TLS, IP, cookie, JS challenge, CAPTCHA.
- Test low volume and one session before scaling.
- Escalate one level and explain the tradeoff.

## Stop conditions

Stop and ask the user when:

- the site is not owned/authorized for automation;
- the request is to bypass access controls or CAPTCHA without authorization;
- credentials/clearance are missing and cannot be obtained legitimately;
- repeated 403/challenge after escalation;
- the provider/terms forbid the requested automation.

## What to tell the user

> “This site uses Cloudflare/DataDome/CAPTCHA. A plain HTTP script is not guaranteed. Authorized options are compatibility HTTP with a stable session, a real browser, or a hybrid. CAPTCHA can be resolved manually or through an authorized provider. There is no universal bypass.”

Never promise a bypass. Never hide the cost, fragility or authorization requirement.
