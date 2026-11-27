# Booking system for mariemauny.fr

## Goal

One site on Railway (landing page, online booking, contact page, admin, legal pages).
GitHub Pages goes away once production is live. Done means every box under
"Definition of done" is checked, with evidence.

Source of truth for the UI: `demo/index.html` (validated mockup, desktop and mobile).
Source of truth for the flows: this file.

## Constraints and decisions (all validated by the user)

- Stack: Node 24, minimal dependencies, Postgres (Railway). Tests with `node:test`, real Postgres, only Brevo is faked (at the HTTP boundary).
- All code, comments, tests, commit messages, docs in English. User-facing copy in French (French audience, same as the existing site).
- No em dashes. No coloured left bar on cards or callouts.
- Branches: `dev` deploys to the Railway dev environment (sleeps when idle). `main` deploys to production. **Never push to `main`.** The user cuts GitHub Pages and switches DNS (Gandi LiveDNS) himself when told "ready".
- `.env` is gitignored and holds secrets (BREVO_API_KEY). Never print or commit secret values.
- Bookable slots: recurring Friday and Saturday 09:30, 14:30, 17:30 (Europe/Paris wall clock). One-off extra days/times added by Marie (e.g. a Wednesday at 09:00). Marie can block/unblock any slot with a one-click switch.
- Services: femme 1h30 75 EUR, maman 1h30 75 EUR, enfant 1h 50 EUR, bebe 1h 60 EUR. Payment: cheque or cash on site, never online.
- Booking window: from 48 h ahead to 6 months ahead. Server clock is authoritative and re-checks on confirm.
- A booking is firm immediately ("confirmed"), no validation step by Marie.
- Marie cancels alone, no automatic cancellation mail. Clients move or cancel by replying to the confirmation mail (Reply-To = Marie).
- Time: recurring rules live in Europe/Paris wall-clock time and are converted to UTC instants when a concrete slot is created. Store instants in UTC. Display in Europe/Paris. Test across both DST changes.
- Mail: Brevo transactional API. Account: "Marie Mauny Accompagnante" (free plan, 300/day). Sender today: the one validated in the account. Final sender `contact@mariemauny.fr` after domain authentication (SPF, DKIM, DMARC) in Gandi LiveDNS.
- Mail failure never rolls back a booking. Record `mail_error`; the admin flags "mail not sent". No retry queue.
- Reminder: a job every 15 min sends the reminder 48 h before, once (`reminder_sent_at`). Never send it if the booking was created less than 48 h before the appointment (set `reminder_skipped`).
- Admin: single password (three words joined by dashes), only its hash is stored (env var), httpOnly session cookie, login rate limit.
- Contact form: goes through Brevo to Marie (replaces web3forms). Honeypot plus per-IP rate limit.
- Data: Postgres, consent text and timestamp stored per booking and message. Retention proposal: 3 years after last contact, deletion on request.
- Health route `/healthz` (checks the DB).
- Legal: generate `confidentialite` and `mentions-legales` pages from Marie's data (SIRET 130 932 726 00016, 1 Rue Jacqueline Auriol, 85530 La Bruffière, host Railway, mail processor Brevo). Link them in the footer and next to every consent checkbox.
- Existing site content in `index.html` stays; changes: top bar gets Instagram + "Réserver", the bottom contact form is replaced by the booking band, "Contact" becomes a page.

## Slot hold (anti double booking)

A hold is a temporary reservation of one slot while the visitor fills in the form.

- Table `holds(token, slot_start, service, expires_at)`. TTL 10 min. One hold per token.
- Created when the visitor picks a time. The browser keeps the token in `sessionStorage`, so a refresh gets the same hold back and the countdown continues.
- Held slots are hidden from everybody else.
- Released immediately on change of slot, date or service. Best-effort `sendBeacon` on page hide. The TTL is the real guarantee.
- Confirm is one transaction: valid hold OR slot still free, then insert the booking. A unique constraint on the slot start is the last line of defence.
- Idempotency key on confirm (double click, network retry).
- Cases to cover with tests: two visitors same slot; refresh keeps hold; abandoned hold expires and the slot returns; change of slot releases the old one; hold expired and slot still free (silent re-grab); hold expired and slot taken (clear message, form data kept); Marie blocks a held slot; two tabs same token; overlap (a 1h30 booking at 09:30 hides a one-off 10:00 slot the same day); 48 h and 6 month limits re-checked on confirm; hold flood (one per token, limit per IP).

## State

- Done:
  - [x] Mockup validated (`demo/`)
  - [x] Branch `dev` created, `.env` now gitignored
  - [x] Brevo MCP connected to the right account
- Now: [→] Phase 6: Railway dev environment
- Remaining:
  - [x] Phase 1: pure rules (slots from recurrence + extras, DST, 48 h / 6 months, overlap, reminder due selection) with `node:test`
  - [x] Phase 2: Postgres schema + API (availability, hold, confirm, contact, admin) with tests on a real test DB
  - [x] Phase 3: Brevo mails (3 booking mails + contact mail), HTML from the mockup mail screens, tests against a fake Brevo HTTP server
  - [x] Phase 4: reminder job (every 15 min, idempotent, skip rule)
  - [x] Phase 5: front pages from the mockup wired to the API (booking, contact, admin, legal pages, header Instagram + Réserver, landing band)
  - [ ] Phase 6: Railway dev environment (service + Postgres + variables), auto-deploy from `dev`, `/healthz` green
  - [ ] Phase 7: one end-to-end run on dev with Chrome (book, both mails, forced reminder, admin cancel); Brevo domain authenticated via Gandi
  - [ ] Phase 8: Railway production environment from `main` (not pushed), same checks, report "ready" to the user

## Definition of done

- [ ] `npm test` green, with the hold cases above covered
- [ ] DST tests pass for both changes (last Sunday of March and October)
- [ ] Dev deployment healthy (`/healthz`), booking made on the real dev URL
- [ ] Marie notification mail and client confirmation mail received (checked in Brevo logs and/or inbox)
- [ ] Reminder sent exactly once for a booking more than 48 h ahead, never for a booking created less than 48 h before
- [ ] Admin: password login, block/unblock in one click, add a one-off slot, cancel a booking, list of upcoming bookings
- [ ] Legal pages present and linked
- [ ] No secret in git (`git log -p` grep), `.env` ignored
- [ ] Production environment ready, DNS steps for the user written down, nothing pushed to `main`

## Open questions

- UNCONFIRMED: Gandi LiveDNS access (personal access token) for SPF/DKIM/DMARC records. Fallback: give the user the records to paste.
- UNCONFIRMED: Railway custom-domain validation when switching the apex from GitHub Pages (short window).
- UNCONFIRMED: Domain auto-renewal is disabled in Gandi (expires 2027-08-03). Tell the user.

## Working set

- Branch: `dev`
- Mockup: `demo/index.html`
- Local test DB: Postgres 17 on localhost (create `mariemauny_test`)
- Test command: `npm test`
- Local dev: `npm run dev`
