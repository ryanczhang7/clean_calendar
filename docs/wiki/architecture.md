# Architecture — Clean Calendar

_Written 2026-10-12 by `/plan-product`; v2 plan added 2026-12-03 (section "v2", at the end: where it and an earlier section disagree, the v2 section is the plan and the earlier text is what is deployed until the named story lands). Altitude: true for months. Anything
that changes per story belongs in the story. Versions are in `stack.md`._

## Components

```
┌────────────────────────── Android Chrome / desktop browser ──────────────────────────┐
│  PWA (React, Vite)                                                                   │
│   ├─ ui/        calendar views, event sheet, kinds, capture + confirm, settings      │
│   ├─ domain/    pure TS: recurrence, occurrence expansion, colour, validation        │
│   ├─ data/      repositories over supabase-js (events, kinds, overrides, reminders)  │
│   ├─ sync/      Dexie cache + outbox + realtime subscription + reconcile             │
│   └─ sw.ts      service worker: precache, share-target POST handler, push display   │
└───────────┬───────────────────────────────┬───────────────────────────┬─────────────┘
            │ PostgREST + Realtime (JWT)     │ functions/v1/capture (JWT) │ Web Push
┌───────────▼───────────────────────────────▼───────────────────────────│─────────────┐
│  Supabase (free tier)                                                  │             │
│   Postgres + RLS ─ pg_cron ─ pg_net ──► edge fn send-reminders ──► push service ────┘
│   Auth (Google)                           edge fn capture ───────► Gemini API
└──────────────────────────────────────────────────────────────────────────────────────┘
```

| Component | Responsibility | Lives in |
|---|---|---|
| **ui** | Screens and components. Reads through `sync`, never supabase-js directly. | `src/calendar`, `src/events`, `src/kinds`, `src/capture`, `src/reminders`, `src/app` |
| **domain** | Pure functions with no I/O: recurrence expansion, month/week grid maths, colour contrast, proposal validation. The code the unit tests love. Part of it is shared with the functions. | `src/domain`, `shared/` |
| **data** | Typed repositories over supabase-js: `kinds`, `events`, `eventOverrides`, `reminders`, `pushSubscriptions`, `captureJobs`. One module per table. | `src/data` |
| **sync** | The local store (Dexie/IndexedDB) that the UI reads from; the outbox of pending mutations; the Realtime subscription that applies remote changes; the reconcile rule. | `src/sync` |
| **service worker** | Precache the app shell; receive the share-target `POST`, stash the payload in IndexedDB and open `/capture`; show push notifications and route the click. | `src/sw.ts` |
| **capture** function | Accepts `{text?}` or `{image: base64, mime}` with the user's JWT, calls Gemini with a fixed prompt and a JSON response schema, validates the reply with the shared zod schema, records a `capture_jobs` row, returns the proposal. Holds the only Gemini key. | `supabase/functions/capture` |
| **send-reminders** function | Invoked every minute by `pg_cron`; selects reminders due in the window, sends a web push per subscription, marks `sent_at`, prunes dead subscriptions (410). | `supabase/functions/send-reminders` |
| **Postgres** | Source of truth. RLS limits every table to the one allowed account. | `supabase/migrations` |

## Data model (outline)

All tables carry `id uuid pk default gen_random_uuid()`, `created_at`,
`updated_at timestamptz` (trigger-maintained) and are covered by the same RLS
predicate: `auth.jwt() ->> 'email' = (select owner_email from app_config)`.
There is no `owner_id` column — single user by construction; adding one later
is a migration, not a redesign.

| Table | Columns (outline) | Notes |
|---|---|---|
| `app_config` | `owner_email text` (one row) | The allowed account. Set by migration/seed; never written by the client. |
| `kinds` | `name text`, `color_light text`, `color_dark text`, `sort_order int`, `is_default bool`, `deleted_at` | A kind is a named colour pair. Soft-delete so events keep a kind; deleted kinds render with the neutral chip. Eleven defaults seeded on first sign-in by the client (`kinds` empty ⇒ insert defaults). |
| `events` | `title text`, `kind_id uuid fk`, `starts_at timestamptz`, `ends_at timestamptz`, `all_day bool`, `location text`, `notes text`, `recurrence jsonb null`, `origin text` (`manual`\|`capture`), `capture_job_id uuid null`, `deleted_at` | For a recurring event the row is the **series**: `starts_at/ends_at` are the first occurrence; `recurrence = {freq: 'daily'\|'weekly'\|'yearly', until: date \| null, tz: string}`, where `tz` is the IANA zone of the device that saved the series so the server expands in the same wall time (PO decision 2026-10-12, CAL-023). All-day events store local-midnight in UTC and `all_day = true`, with `ends_at` exclusive (midnight after the last day); the client treats the date part as authoritative. |
| `event_overrides` | `event_id fk`, `occurrence_date date`, `cancelled bool`, plus nullable copies of every editable column | "Edit one occurrence": an override row keyed by the occurrence's original date. Cancelled = that occurrence deleted. Editing the series clears nothing; overrides win where they exist. |
| `reminders` | `event_id fk`, `minutes_before int`, `sent_at timestamptz null`, `occurrence_date date null`, `deleted_at` | For a non-recurring event one row, `occurrence_date null`; "None" soft-deletes it, and setting a reminder again restores the same row (the unique key `(event_id, occurrence_date)` still holds a deleted one; CAL-026). For a series the scheduler materialises a row per upcoming occurrence (see Reminders). `fire_at = starts_at - minutes_before`; an all-day event's "at time" is stored as `-540` (09:00 on the day). |
| `push_subscriptions` | `endpoint text unique`, `p256dh text`, `auth text`, `user_agent text`, `last_seen_at` | One per installed device. |
| `capture_jobs` | `input_kind text` (`text`\|`image`), `input_hash text`, `model text`, `proposal jsonb`, `confidence jsonb`, `status text` (`proposed`\|`confirmed`\|`discarded`), `error text`, `latency_ms int` | Audit trail of every Gemini call; the input itself is **not** stored (privacy + size), only its hash. |

**Colour** is a property of the kind, never of the event. The chip colour is
`kinds.color_light` or `color_dark` by the active theme. Events whose kind was
deleted render in `--chip-neutral`.

## How the pieces talk

- **Browser → Postgres:** supabase-js over PostgREST with the user's JWT. The
  UI never calls it directly; `data/` does, and only `sync/` calls `data/`.
- **Browser → capture:** `supabase.functions.invoke('capture', {body})`, JWT
  attached by the client; the function verifies the JWT (`verify_jwt = true`)
  and additionally checks the e-mail against `app_config`.
- **Postgres → send-reminders:** a `pg_cron` job every minute runs
  `net.http_post(url := <functions url>/send-reminders, headers := {Authorization: Bearer <service role>})`,
  URL and key read from Vault. The function uses the service role to read
  across RLS; it is not callable by the browser (checks for the service-role
  claim).
- **Postgres → purge-screenshots:** a `pg_cron` job daily at 09:17 UTC, by the
  same `security definer` pattern (CAL-178). The URL is read from the Vault
  entry `purge_screenshots_url` and the key from `send_reminders_key`, which
  both jobs read.
- **send-reminders → device:** Web Push protocol with VAPID. The payload is
  `{eventId, title, startsAt, allDay, location}`; the service worker formats
  the body ("09:30 · 12 High Street", or "All day") and the
  `/day/{date}?event={id}` URL in the **device's** zone (the server has none;
  CAL-028 PO decision 1), shows the notification and opens the URL on click.
- **Postgres → browser (sync):** Realtime `postgres_changes` on `events`,
  `event_overrides`, `kinds`, `reminders`; each change is applied to the Dexie
  cache, which the UI observes through `useLiveQuery`.

## Where state lives

| State | Authority | Cached where | Notes |
|---|---|---|---|
| Events, kinds, overrides, reminders | Postgres | Dexie (`cache` tables), full copy — one user, a few thousand rows | The UI renders **only** from Dexie, online or offline. "Online" means the outbox drains and Realtime is connected. |
| Pending edits | Dexie `outbox` | — | Every create/update/delete is written to the cache optimistically **and** appended to the outbox as `{op, table, id, patch, client_ts}`. The outbox drains in order while online; a failed op (4xx) is surfaced in the UI with retry/discard, a 5xx/offline op waits. |
| Session | Supabase Auth (localStorage refresh token) | — | Offline open works while the refresh token is valid; the cache is readable regardless. |
| Theme, last view, onboarding-done | `localStorage` (theme, view), Postgres `kinds` presence (onboarding) | — | Onboarding is "done" when the walkthrough has been dismissed once; stored as a row in `app_config`-adjacent `user_prefs` later if needed; v1 uses `localStorage` plus "kinds exist". |
| Push subscription | Postgres | Browser's `PushManager` | Re-registered on every app start; endpoint changes are upserts. |
| Capture inbox (shared payload) | its own small IndexedDB database (`src/pwa/inbox.ts`), not the cache | — | The service worker writes it from the share-target POST; `/capture` reads and clears it. Kept apart so the worker never imports the cache schema (CAL-022). |

**Build order of the sync seam.** The UI reads through hooks in `src/sync/`
(`useKinds`, `useEventsInRange`, later `useOverrides`, `useOccurrences`) and
writes through action modules (`kindActions`, `eventActions`, …). EPIC-02 and
EPIC-03 introduce these hooks and actions **online**, straight over the
repositories; EPIC-04 (CAL-014, CAL-015) moves them onto the Dexie cache and
the outbox **behind the same signatures**, so no view changes. The rule "the
UI renders only from Dexie" is therefore true from CAL-014 on, not before.

**Conflict rule (sync).** Last writer wins **per row**, decided by the server:
each outbox op carries the row's `updated_at` the client last saw; the update
is `… where id = ? and updated_at = ?`. If zero rows match, the server copy is
newer: the client re-fetches the row, replaces its cache copy, drops the op and
shows a one-line "edited elsewhere; your change to *title* was not applied"
toast with a redo. Deletes always win over edits. This is the whole rule:
one user on two devices rarely edits the same event concurrently, so the
merge case is a notification, not a UI.

**Recurrence.** Expansion happens in the client (`shared/recurrence.ts`) over
the visible range: for each series, generate occurrence dates for
`freq/until`, drop cancelled overrides, apply field overrides. The same module
runs in `send-reminders` under Deno to decide which upcoming occurrences need
a `reminders` row. One implementation, two runtimes, one test suite under
Vitest plus a smoke test under Deno asserting the same fixture results.
Occurrences keep their wall-clock time in the series' `tz` across DST; a yearly
series on 29 February occurs only in leap years. An occurrence keeps the
series' length on the wall clock of `recurrence.tz`, so a one-day event is one
day in every year: a 28 February birthday ends at the midnight after 28
February, also in a leap year (CAL-078). When an occurrence's start does not
exist on the clock (a spring-forward gap), a timed occurrence moves whole by
the gap and keeps its elapsed length (the series' wall-clock length, so a
row stored across a fall-back hour is still as long as CAL-078 makes it);
an all-day one still ends at local midnight (CAL-079).
An all-day series whose stored start and end are both the first instant of a
local date in its `recurrence.tz` is read as whole calendar days (any other
all-day row keeps the wall-clock rule above): each later occurrence runs
from the first instant of its local date to the first instant of the date
after its last day, for as many dates as the stored row covers, so a row
stored beside a clock change at midnight (Havana, 8 March 2026) does not hand
a 25-hour or 23-hour day to the rest of the series (CAL-083).

**Reminders.** The scheduler runs every minute. It (1) materialises reminder
rows for occurrences of recurring events falling in the next 48 h that do not
yet have one, (2) selects rows with `fire_at = occurrence start − minutes_before`
in `[now − 5 min, now]` and `sent_at is null` (or `sent_at < fire_at − 5 min`,
which re-arms a reminder whose event moved later), skipping soft-deleted
reminders and soft-deleted or recurring-template events, (3) pushes, (4) marks
`sent_at` whatever the push outcomes, pruning a subscription the push service
answered 404/410 for. Idempotent: a crash between (3) and (4) resends once,
which is the lesser evil. The cron job calls a `security definer` function
that reads the function URL and the service-role JWT from Vault and does
nothing when either entry is missing, so the local stack's job is harmless.
Brief open question acknowledged: a closed laptop browser cannot receive push;
the phone is the reliable device.

**Capture.** `/capture` receives text, an image, or a shared payload from the
inbox. It POSTs to the function, gets `{proposal, confidence, missing}`,
renders the confirm screen with every field editable, highlights `missing`
fields and low-confidence ones, and on confirm writes the event through the
normal `sync` path with `origin = 'capture'` and the `capture_job_id`. Kind
assignment: the model is given the user's kind names and returns one of them
(or `null`); the client maps the name back to the id. Nothing is saved until
the user confirms.

**Share target.** The manifest declares `share_target` with `method: POST`,
`enctype: multipart/form-data`, `action: /share`, `params: {text, title, url,
files: [{name: 'image', accept: ['image/*']}]}`. The service worker intercepts
`POST /share`, stores the fields (title, text and url joined by blank lines)
and the file's bytes, MIME type and name in the Dexie `inbox` (its own
database, `src/pwa/inbox.ts`; at most one entry), and responds with a 303 to
`/capture?from=share`, which takes the entry - read and cleared in one
transaction - and prefills the capture screen (CAL-022).

## Deployment shape

- **Static PWA** on Cloudflare Pages, built from `main` by a GitHub Action
  (`pnpm build`), one production origin. Preview builds per PR are fine but not
  installable share targets (origin differs), so manual device testing uses
  production or `pnpm dev` with `--host` over the LAN.
- **Supabase**: one hosted project. Schema is applied with `supabase db push`
  from the same workflow on `main`; functions deployed with `supabase functions
  deploy`. Secrets (`GEMINI_API_KEY`, VAPID keys, Google OAuth client) set once
  in the dashboard, never in the repo. Local development uses `supabase start`
  with the same migrations and `seed.sql`.
- **Environments**: local (Docker), production. No staging — one user.
- **Observability**: `capture_jobs` is the log for captures; Supabase function
  logs for the rest. No third-party service.

## Response headers

- **Where:** the `/*` rule of `public/_headers` (CAL-106) sends a
  `Content-Security-Policy`, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: strict-origin-when-cross-origin` on every response;
  `src/deploy/hostingFiles.test.ts` pins the exact values.
- **Changing what the app loads changes the policy, in the same story:** a new
  external origin, an inline script or style, a web font, a `blob:` image or
  worker (supabase-js `realtime.worker`, for one) is refused in production
  until the policy names it. The browser suite catches it locally (below).
- **The browser suite runs under the same file** (CAL-107):
  `pagesHeadersPreview` in `src/deploy/pagesHeaders.ts`, a `vite preview`-only
  plugin, sends `dist/_headers` the way Pages does, the file's headers
  replacing the server's for the same name. The one difference from
  production is `connect-src`, which also gets the loopback origins in
  `PREVIEW_CSP_EXTRA_CONNECT_SRC` (`http`/`ws` on `127.0.0.1` or `localhost`
  only; anything else, a missing `dist/_headers`, or a policy with no
  `connect-src` stops the preview from starting). Every spec takes `test`
  from `e2e/fixtures/csp.ts` (`src/deploy/e2eImports.test.ts` enforces it),
  which fails a test on any `securitypolicyviolation` it did not take.
  Limits: the check flushes only pages still open when the test ends, so a
  violation on a page the test closed, or on a document still loading after
  a last-statement navigation, is not counted; and the service worker is not
  covered, since violations are read from documents.
- **Supabase origin is a wildcard** (`https://*.supabase.co`,
  `wss://*.supabase.co`): `_headers` is static, and naming the project would
  commit its ref, against `deployment.md`'s "names, never values". The cost:
  injected script could still reach some other Supabase project.
- **zod runs jitless:** `shared/captureSchema.ts` sets
  `z.config({ jitless: true })` before its first schema, so zod never calls
  `new Function` (refused under `script-src 'self'`). It is the only client
  module that imports zod; a new one must import it first, or set the same
  config, or the eval probe comes back as a policy violation on every load.
- **No `Strict-Transport-Security`** from this file: `.dev` is HSTS-preloaded.
  A custom domain would need it.

## Decisions

| Decision | Chosen | Alternatives, and why they lost |
|---|---|---|
| Backend | Supabase (brief's decision) | Firebase: push + functions are fine but Firestore makes the recurrence/overrides query model awkward and RLS-equivalent rules are less testable. Self-hosted: not $0, and the owner wanted simple. |
| Single-account enforcement | RLS on `auth.jwt() ->> 'email'` vs `app_config.owner_email` | Supabase "before sign-up" hook: not on the free tier's hook set at planning time; a client-side check alone is not security. The RLS form is one predicate, testable in the `db` project. |
| Gemini model | `gemini-3.8-flash`, REST, JSON schema (CAL-048: 2.5 Flash retired, changelog 2026-09-18, hosted captures `upstream 404` on 2026-10-31; endpoint and request shape kept) | Pro: ~10x cost for an easy task. `-latest` aliases: move under you, which is why the retirement was a deliberate pin change. SDK: one more dep to track in Deno for a single POST. |
| Gemini key | Function secret, browser never sees it (brief's decision) | — |
| Offline store | Dexie (IndexedDB) | TanStack Query persister: a cache, not a store; offline edits need an outbox anyway. localStorage: too small for images in the inbox. |
| Sync | Full-copy cache + outbox + Realtime, server LWW | CRDT/op-log: a one-user product does not need it. Polling: Realtime is free and "within seconds" is a success criterion. |
| Recurrence (v1; widened in v2, see "v2 decisions") | Own expander for daily/weekly/yearly + until, stored as JSON (brief's decision) | `rrule` library: brings RRULE semantics v1 explicitly excludes; moving to it in v2 means replacing one module behind the same `expand()` signature. |
| Overrides | `event_overrides` keyed by occurrence date | Splitting the series on edit (Google's model): more rows to keep consistent, and "edit the series" becomes a merge problem. |
| Reminders | Server-side `pg_cron` + edge function + Web Push (brief's requirement) | Client-side `setTimeout`/Notification Triggers API: not available on Android Chrome stable; does not fire with the app closed. |
| Rendering | React + CSS Modules + tokens | Svelte/Solid: fine, but React has the strongest Testing Library story and the harness's profile is written for it. Tailwind: adds a build-time palette that competes with runtime kind colours. |
| Hosting | Cloudflare Pages | GitHub Pages: subpath origin complicates SW scope and share-target action. Vercel/Netlify: equivalent; Cloudflare chosen for the generous free tier and no sleep. |
| Shared code | `shared/` at root, relative-imported by Deno | Duplicating recurrence in the function: two implementations of the one piece of logic that must agree. Publishing a package: ceremony for one consumer. |
| Dates (v1; **superseded in v2**, see "v2 decisions") | `timestamptz` + `all_day` flag, device zone in the client | Separate `date` columns for all-day: two code paths for every query. Full time-zone support: brief excludes it. |

## Limits worth knowing

- Captured **images are sent to Gemini and not stored**; only a hash and the
  proposal are kept. If the owner later wants "show me the screenshot", that
  is a storage bucket and a story.
- **Resending a reminder** after a crash between push and `sent_at` is
  possible; the window is one minute.
- **A `sent_at` write the database refuses** (a non-2xx answer) leaves the
  reminder unmarked, so it is pushed again each minute while it is due: up
  to six pushes, each replacing the last on the device. Accepted (the
  owner, 2026-11-24): at least once beats losing one. The run still answers
  200; CAL-090 makes the run log the refusal.
- **Supabase free tier pauses** inactive projects after 7 days. Daily use keeps
  it alive; CAL-030 documents the unpause.
- The Realtime channel **does not deliver while the PWA is closed**; sync
  happens on next open (full refetch of rows with `updated_at > last_sync`).

## v2 (planned 2026-12-03, `/plan-product`)

_Status: **planned, not built.** Each paragraph names the story that makes it
true; until that story is DONE the sections above describe the deployed
system. Source: `product-brief.md` section 5 (the items marked v2). Design:
`design/time-zones.md`, `design/repeat-rules.md`, `design/kind-templates.md`,
`design/kind-icons.md` and the v2 parts of `design/components.md`._

### Data model changes, and how existing rows migrate

Every schema change is **expand-only**: columns are added and backfilled, no
v1 column is dropped or re-typed in v2. The reason is the deployment shape: the
schema and the static client deploy separately, a phone can run a cached v1
client for one more open, and its outbox can hold v1-shaped writes. A v1 write
against the v2 schema must still be accepted (the new columns are nullable or
defaulted, and a row a v1 client wrote is completed by the rule under "Rows a
v1 client writes" below). Dropping the retired columns is a v3 clean-up, not
planned here.

| Table | Added in v2 | Existing rows | Story |
|---|---|---|---|
| `events` | `start_date date null`, `end_date date null` (the **inclusive** last day), `start_tz text null`, `end_tz text null` (IANA ids) | **All-day rows:** `start_date` = the UTC date of `starts_at` plus 13 hours (`((starts_at + interval '13 hours') at time zone 'UTC')::date`), `end_date` = the same shift of `ends_at`, minus one day, and never before `start_date`. A v1 all-day row holds the local midnight of the device that saved it, and a 13-hour shift lands on that device's date for every offset from UTC-10:59 to UTC+13:00, so the day is recovered **without knowing the zone**. (Corrected 2026-12-04 while planning CAL-117: this said 12 hours, "the nearest UTC midnight", which is a day early at UTC+13, Auckland in its summer. The limit is under "v2 limits worth knowing".) **Zones:** a series takes `recurrence->>'tz'` for both; every other row takes the owner's home zone, a constant in the migration (question 1 for the owner; nothing in the data records it). `starts_at`/`ends_at` are left as they are on every row. | CAL-117 |
| `event_overrides` | the same four columns, nullable like every override copy | Backfilled by the same two rules from the override's own `starts_at`/`ends_at` and its series' zone; an override that changed neither stays null. | CAL-117 |
| `kinds` | `template text null` check in (`flight`, `hotel`, `movie`) | A kind gets its template when `is_default` is true **and** its name is, exactly and case-sensitively, still the seeded one (`Flights` → `flight`, `Hotel stays` → `hotel`, `Movies` → `movie`). A renamed default (a change of case included) and a kind the owner added, whatever it is called, stay null, and the owner sets one in the kind editor. `deleted_at` is not read: a soft-deleted default still named `Movies` gets `movie`, so a restored kind comes back whole. The backfill does not move `updated_at` (the conflict token), as 0006's did not, so a pull by mark does not deliver it to a cache that already holds the kind; CAL-137 has the updated client ask once more for kinds, events and overrides. (Owner decisions, 2026-12-10.) | CAL-135 |
| `events`, `event_overrides` | `details jsonb null` | Null. | CAL-135 |
| `kinds` | `icon text null` (a key of the vendored set) | A default kind whose name is unchanged gets the designer's default; others null, which renders the v1 initial. | CAL-145 |
| `capture_jobs` | `image_path text null`; `saved jsonb null` (what the owner actually saved) | Null: v1 kept neither. | CAL-150, CAL-153 |
| storage | private bucket `captures`, readable and writable by the owner predicate only | New. | CAL-150 |

`recurrence jsonb` gains keys and loses none (below), so no series is
rewritten.

**The client cache** (`src/sync/db.ts`, Dexie) goes to `version(2)` in
CAL-119: same stores and indexes plus `startDate` on `events`; the upgrade
function applies the two all-day rules above to every cached event and
override and to the `patch` of every pending outbox op, using the cached row's
`recurrence.tz` or else the device zone, so an edit made offline under v1 is
not lost and not sent in a shape that un-sets a date. A cache that fails to
upgrade is dropped and re-hydrated (the server is the authority); the outbox
is the one store that must survive, and CAL-119's criteria say so.
Pinned while planning CAL-119 (2026-12-04; its Contract has the detail): a
pending op gains **dates only**, never a zone, so an op the server would have
accepted cannot start failing on a zone id; a zone is `null` when neither the
series nor the device names one the runtime knows; and "dropped" means the
`events` and `overrides` rows no outbox op names are deleted (a row an op
names is kept as version 1 held it, owner decision 5 of 2026-12-05) and
their two high-water marks deleted inside the same upgrade, so the next pass pulls both from the epoch.
`kinds` and `reminders` are not touched (an empty kinds cache would seed
default kinds). Owner decision, 2026-12-05: an upgrade that **succeeds**
deletes the same two marks, keeping its rows, so the next pass re-pulls both
tables from the epoch and the cache takes the server's zones (the backfill
did not move `updated_at`, so a pull by mark would never deliver them). Later v2
columns (`template`, `details`, `icon`) are un-indexed object properties, so
no store or index changes for them. **Version 3 (CAL-137) exists only to
delete `mark:kinds`, `mark:events` and `mark:overrides`** (`upgradeCacheToV3`
in `src/sync/cacheUpgrade.ts`), keeping every row in every store and the
outbox, so the first pass the server answers re-pulls the three tables from
the epoch and the cache takes `template` and `details`, which a client older
than CAL-137 dropped while advancing those marks. Nothing is written into a
cached row: an absent key reads as null. The marks stay deleted until a pass
writes them, so an offline first open does not spend the step. So `kinds` is
no longer untouched by an upgrade as far as its mark goes, though its rows
still are: the kinds store is never emptied, and no seed runs. A version 1
cache runs both upgrades in one open.

**Rows a v1 client writes** after the migration (stale tab, old outbox): a
`before insert or update` trigger fills `start_date`/`end_date` by the same
13-hour rule when `all_day` is true and the dates are null or the instants
changed without them, and fills a null zone from the row's previous zone, a
series' `recurrence.tz`, or the home zone. The same trigger refuses a zone id
that is not a name in the database's `pg_timezone_names`. The backfill leaves
`updated_at` alone, so an edit waiting in a phone's outbox is not turned into
a conflict. This is the one place the server derives a date from an
instant, and it exists only for v1 writers (CAL-117).
One v2 writer relies on it too, by an owner decision of 2026-12-07 (CAL-121,
question 3): an edit to an all-day series or to one of its occurrences writes
instants only, and the outbox and this trigger derive its dates. That is
right for device offsets from UTC-10:59 to UTC+13:00 and is not judged
beyond them; no story makes those edits name their dates yet.

### Time zones (EPIC-10)

- **An all-day event is its dates.** `start_date`/`end_date` are the
  authority for placement, expansion and reminders; `starts_at`/`ends_at` on
  an all-day row are kept non-null only so v1 readers and the `ends_at >
  starts_at` check keep working, written by the client as UTC midnight of
  `start_date` and of the day after `end_date`, and read by nothing in v2
  code.
- **A timed event is two instants and two zones.** The instants stay
  `timestamptz` and stay the authority for *when*; `start_tz`/`end_tz` say
  which wall clock the owner meant, which decides the form's displayed time,
  the "your time" helper and how a series repeats. They differ only when the
  owner says so (a flight). New events take the device zone for both.
- **A series repeats on the wall clock of `start_tz`**, which replaces
  `recurrence.tz` for readers. Readers take `start_tz` and fall back to
  `recurrence.tz` for a row not yet migrated (CAL-120). Writers keep writing
  `recurrence.tz`, equal to `start_tz`, through v2: a cached v1 client and
  `send-reminders` both reject a rule with no `tz` (owner, 2026-12-06).
- **The grid stays in the device zone** (as Google Calendar does). A zone is
  "foreign" when its **offset at that instant** differs from the device's,
  never by comparing ids (`America/Los_Angeles` and `America/Vancouver` are
  the same clock).
- **Zone arithmetic** is one import-free module, `shared/zone.ts`, using
  `Intl` only (wall time in a zone to an instant and back, the offset at an
  instant, whether an id is one the runtime knows), tested under Vitest and
  smoke-tested under Deno like `shared/recurrence.ts` (CAL-118). The zone
  list comes from `Intl.supportedValuesOf('timeZone')` plus the designer's
  alias table (CAL-122).
- **All-day reminders** fire at 09:00 on `start_date` in the event's
  `start_tz` (the zone of the device that saved it, which is what v1 did in
  effect). The push payload gains `startTz`, `startDate` and `from`, so the
  device can write "10:05 Tokyo time" and a flight's route (CAL-125, CAL-141).
  Pinned while planning CAL-125 (2026-12-07; its Contract has the detail):
  every all-day reminder, not only "At time", is counted back from 00:00 on
  `start_date` on the **wall clock** of `start_tz`, so 09:00 stays 09:00 on a
  day the clock changes, and no stored instant of an all-day row is read. A
  row with no date, or no zone the runtime knows, is reminded by its instant
  as v1 did. An all-day payload's `startsAt` is midnight of `start_date` in
  `start_tz`, not the stored instant, so a service worker still cached from
  v1 opens the right day once the form stores UTC midnights (CAL-121).
- **Capture** returns local wall times as the message writes them plus
  `startTz`/`endTz`: an IANA id when the message states a zone or names a
  place that fixes one (an airport, a city), else null, and the client then
  uses the device zone and says so. Each has a confidence (CAL-126). They
  travel in a new top-level `zones` key of the reply (`startTz`, `endTz`,
  `confidence`, `missing`), never inside `proposal`, `confidence` or
  `missing`: the v1 client's schema is strict about those three and drops an
  unknown top-level key, so a cached v1 client still reads the reply
  (measured against the schema at `v1.0.0`, CAL-126 PO decision 1). The
  instruction "without inventing a time zone" in the v1 prompt is replaced by
  this rule, not removed.
- **Limit: a repeating event's zone cannot be changed in the form.** Once a
  repeating event is saved, the form shows its zones and locks them, with
  "A repeating event keeps its time zone." (CAL-123; owner, 2026-12-08). A
  new event can be made repeating in any zone before it is first saved.
  Neither save path can carry a changed zone yet: "This event only" writes
  an override with no zone field, and "All events" shifts the series by a
  delta on the device's clock. CAL-166 makes it changeable and deletes this
  line.
- **Limit: a stored zone this browser does not know is shown on the
  device's clock.** `valueFromEvent` reads an id `isZone` rejects as no
  zone, so the form shows that side at the device's wall time and names the
  device's zone, and an edit saves no zone key for it unless the owner
  picks a zone. The stored id is left as it is. The design's error for this
  case ("This device doesn't know this time zone. Pick another.", Save
  blocked, `design/time-zones.md`) is not built by any story yet (CAL-123,
  `## Out of scope`).

### Recurrence (EPIC-11)

The stored rule stays the `recurrence` JSON and grows to the subset of
RFC 5545 that Google Calendar's "Custom" dialog can produce:

    { freq: 'daily'|'weekly'|'monthly'|'yearly',
      interval?: 1..99,            // absent = 1
      byWeekday?: [0..6],          // 0 = Sunday ... 6 = Saturday (JavaScript's day number;
                                   // CAL-128). Weekly only; always includes the start's weekday
      monthly?: 'date' | 'nth' | 'last',   // monthly only; absent = 'date'
      until: date | null,          // always written, as v1; null = no end date
      count?: 1..999,              // absent = no limit
      tz: string }                 // as v1

The form writes at most one of `until` and `count`. A stored rule with both
is not an error: the series ends at whichever comes first (CAL-129). An
optional key that does not apply is **absent**, never `null` (CAL-130).

Every v1 rule (`{freq, until, tz}`) is a valid v2 rule meaning what it meant,
so existing series need no migration. The day-of-month, the weekday and the
ordinal of a monthly or yearly rule are read from the series start, never
stored twice. Semantics the design promises (`design/repeat-rules.md`):

- Monthly on day 29-31 and yearly on 29 February **skip** periods without
  that day (RFC 5545, Google, and v1's leap-year rule); they do not clamp.
- `count` counts occurrences the rule generates, so an occurrence the owner
  deleted (a cancelled override) still uses one, as in RFC 5545.
- The DST rules of CAL-078, CAL-079 and CAL-083 hold for every frequency.

One expander, still `shared/recurrence.ts`, still shared with
`send-reminders` (CAL-127 to CAL-130).

One reader of the stored rule too: `parseRecurrence` in the same file, used
by the row mapping (`src/data/rows.ts`) and by `send-reminders` (CAL-130).
It returns the rule as stored, known keys only, or nothing: it fills in no
default and repairs nothing. A rule it refuses (an unknown `freq`, a key out
of its range, `null` in an optional key, a missing `until` or `tz`) is
**malformed**: the client keeps the event and shows it once, as not
repeating, and does not write over the stored rule when another field is
saved; the scheduler skips the series, logs
`send-reminders: series <id> skipped: recurrence`, and serves the rest. A
reminder on such an event does not fire. A key is checked wherever it
appears, so a weekday list is range-checked on a daily rule although the
expander would not read it; a key the format does not name is dropped on
read. Everything the parser accepts, the expander expands without throwing
for the rule's shape, which matters because the calendar's expansion has no
`catch`.

### Kinds that know what they are (EPIC-12)

- **`kinds.template`** is the stable key behaviour hangs from, because a kind
  is a renamable name and "the kind called Flights" is not an identity. The UI
  calls it "Booking type".
- **`shared/kindTemplates.ts`** is the registry (CAL-136): for each template,
  the detail labels capture asks for, and the extra event fields. It is code,
  shared with the `capture` function like `captureSchema.ts`.
- **`events.details`** holds a template's extra event fields. First and only
  case: a flight's `{ from: string }`. A flight's **To is the existing
  `location`** (the designer's finding: one new field, not two), so changing
  an event's kind, or a kind's booking type, moves and loses nothing. `details`
  is kept on an event whose kind is no longer a flight, hidden, with an "Add
  to notes" offer.
- **How `details` is written and overridden (CAL-139).** A save that leaves
  From as it was names no `details` key. One that changes it writes the
  whole object: the row's other keys kept, `from` set, or the key removed
  when From was cleared, so a cleared From is `{}` and never `null`. On an
  override `null` means "as the series", and an override whose `details` is
  an object **replaces the series' object whole** for that occurrence; keys
  are not merged between the two. With one key that is exact. A second key
  in `details` would have to decide whether it rides along or merges, and
  this is where that decision is recorded.
- **A `Kind` holds `template` as the server's string** and every reader asks
  the registry, so a value the registry does not know is kept (on the `Kind`
  and in the cache) and reads as none (CAL-137).
- **Captured per-kind details go to notes, as the owner asked.** The capture
  reply gains `details: [{label, value, confidence}]` and `from` as top-level
  keys beside `proposal`, never inside it (the `v1.0.0` client's strict
  proposal schema refuses an unknown key there, measured for CAL-142); `from`
  is `{value, confidence?}` or null; the review
  screen shows the lines editable; on save they are written into `notes` as
  `Label: value` lines and are plain text from then on. Nothing structured is
  stored for them. The four "event confirmation" items (arrive early, what to
  wear, what to bring, to do beforehand) are asked for on **every** capture;
  a template adds its own.

### Capture, later items (EPIC-13 to EPIC-15)

- **Icons** are path data vendored from Lucide (ISC) into `src/kinds/icons.ts`
  under our own keys: no dependency, no external origin, nothing for the CSP.
- **Several events from one message:** the reply becomes a list of proposals
  (at most ten) under a new key, with the first also in the v1 position so a
  cached v1 client still reads a reply (CAL-148).
- **The screenshot** is uploaded by the client on confirm, already downscaled
  (`src/capture/downscale.ts`), to the private bucket; `capture_jobs.image_path`
  links it; the event reaches it through `capture_job_id`. Shown through a
  `blob:` URL, which `public/_headers` must allow in `img-src` in the same
  story (CAL-152; "Response headers" above). This reverses the v1 limit
  "images are not stored". Not available offline. The sheet asks for the job's
  `input_kind` and `image_path` when it opens online and keeps the last answer
  on the device (`localStorage`, `cc.captureSource.<jobId>`), so an offline
  sheet can still say what the capture was (CAL-152). Remove deletes the
  object first and clears the path second.
  A purge run deletes a screenshot once its capture has had no live event
  for 7 days by the server's clock, object first and `image_path` second;
  a `pg_cron` job starts the run every day at 09:17 UTC (CAL-177, CAL-178).
- **Learning from corrections:** on confirm the client records what was saved
  beside what was proposed (`capture_jobs.saved`); the function puts the most
  recent corrected pairs into the prompt as examples (CAL-153, CAL-154). No
  training, no second service; the examples go to Gemini like the message.
  - **What counts:** a changed title, place, kind or all-day, never a date or
    time. A title or place counts only when both sides hold text; a kind also
    counts when none was proposed. Each example names its event by title,
    changed or not.
  - **How many:** at most 10 corrections, newest capture first, out of the 50
    newest confirmed jobs that have a record. A text over 200 encoded
    characters is not carried.
  - **A deleted or renamed kind** on either side drops the whole correction,
    so a rename loses the corrections made with the old name.
  - **A failed read is silent.** The read runs beside the kinds read for at
    most 2 seconds; without it the prompt is the ordinary one, and nothing is
    logged. A read that always failed would look like an app that never learns.
  - **Old titles are third-party text:** they are written as encoded JSON in a
    delimited block, and every proposal is still reviewed before it is saved.
- **Gmail:** not designed. CAL-155 is a spike whose document decides scopes,
  Google's verification requirement, where the refresh token lives, polling
  against push, cost and what is sent to Gemini; stories are cut after it.

### v2 decisions

| Decision | Chosen | Alternatives, and why they lost |
|---|---|---|
| All-day storage | `date` columns beside the instants; dates are the authority | **Keep one pair of `timestamptz` and store UTC midnight by convention:** no new column, but every reader must know the convention and a v1 row and a v2 row are indistinguishable in the same column. **Drop the instants on all-day rows:** breaks the v1 client still in a cache and the `not null` contract. v1's objection ("two code paths for every query") is small in practice: range queries run on the client's full-copy cache, and the one server reader is `send-reminders`. |
| Zone per event | `start_tz` + `end_tz` on every event | **One `tz`:** cannot say a flight lands in another zone. **Zone on the series only (v1):** the brief asks for every timed event. **Floating wall times with no instant:** reminders need an instant, and sync orders by one. |
| Backfilling the all-day date | Shift the stored instant by 13 hours and take the UTC date, in SQL (12 hours, "the nearest UTC midnight", until 2026-12-04: wrong at UTC+13) | **Convert in the owner's zone:** needs a zone the data does not hold for non-repeating rows, and is wrong for any event saved while travelling. **Let the first v2 client convert:** two devices, two possible answers, and nothing a `db` test can pin. |
| Backfilling the zone | Series: `recurrence.tz`. Others: the home zone `America/Chicago` (owner, 2026-12-03) | **Leave null and read null as "device zone":** honest, but "a zone on every timed event" would be false for every v1 row until edited, and the server would have no zone for an all-day reminder. Kept as the fallback if the owner gives no answer. |
| Zone arithmetic | Own `Intl`-only module in `shared/` | **`@date-fns/tz`:** fine in the browser, a second runtime to verify in Deno, and the expander already owns the DST-gap rules it would have to agree with. **Temporal:** not relied on until both runtimes ship it unflagged; nothing here was measured. |
| Stored recurrence | Extend the JSON to the Google-custom subset; own expander | **RRULE string (RFC 5545) + the `rrule` library:** interoperable, but there is no import or export to interoperate with (a non-goal), the library's zone and DST handling is its known weak point and would replace three stories of pinned DST behaviour with different behaviour, and it would have to bundle for Deno too. The JSON maps field for field to an RRULE, so a `toRRule()` is one pure function if export ever arrives. |
| Kind-specific data | `kinds.template` + a code registry + `events.details jsonb` | **Typed columns per field (`from_place`):** a migration, a row mapping, an override copy and a regenerated type for every field the owner adds. **Key behaviour on the kind's name:** kinds are renamable. **Templates as rows the owner edits:** an editor for schemas, for one user who can ask for a story. |
| Captured per-kind details | Free-text lines in notes; only form fields are structured | **Structured fields for everything:** each detail becomes schema, form and sheet work, against the owner's stated wish ("into the event's notes"). **Both:** two copies that drift when notes are edited. |
| Screenshot storage | Supabase Storage, private bucket, client upload on confirm | **Upload from the function at capture time:** stores images of captures the owner discards. **`bytea` in Postgres:** counts against the 500 MB database and rides along Realtime. |

### v2 limits worth knowing

- **The all-day backfill is exact from UTC-10:59 to UTC+13:00.** A v1 all-day
  event saved on a device at UTC-11 (Pago Pago, Niue), UTC+13:45 (Chatham in
  summer) or UTC+14 (Kiritimati) is backfilled onto the neighbouring day. No
  shift covers both ends: the inhabited offsets span 25 hours (CAL-117).
- **The database decides which zone ids exist.** A zone is checked against the
  database's own tz data on write. A browser with a newer zone list can send
  an id the database refuses; that write fails and stays failed (CAL-117).
- **The zone picker lists what the runtime lists, in the runtime's spelling.**
  `Intl.supportedValuesOf('timeZone')` is taken as it comes: nothing is
  renamed or merged, and one row is added, `Etc/UTC`, when the list has
  neither `UTC` nor `Etc/UTC`. Measured on Node 24.19.0 (V8, ICU 78.3): 418
  ids, with `Asia/Calcutta`, `Europe/Kiev` and `Asia/Saigon` rather than
  `Asia/Kolkata`, `Europe/Kyiv` and `Asia/Ho_Chi_Minh`, and no `UTC`. So a
  user on such a runtime sees "Calcutta", "Kiev" and "Saigon"; the owner
  accepted that for v2 (2026-12-05) and there is no rename table. Another
  engine can list the modern spellings, so the same zone can be stored under
  either id from two browsers; both are valid to the database and name the
  same clock. The alias table reaches `Asia/Kolkata` under either spelling,
  and "kolkata" is itself an alias, so it finds the Calcutta row; no other
  old spelling is bridged. The offset in a label is built from the
  offset in minutes, not from `Intl`'s `shortOffset`, which writes zero as
  "GMT+0" on that ICU where the design writes "GMT" (CAL-122).

- **A phone's upgraded cache and the server can name different zones for the
  same v1 event, until the first pull after the upgrade.** The cache upgrade
  gives a non-repeating v1 event the device zone; the server's backfill gave
  it the home zone, without moving `updated_at`. The upgrade therefore
  deletes the events and overrides marks, and the next pass re-pulls both
  tables from the epoch and overwrites the cached zones (CAL-119, owner
  decision of 2026-12-05). What is left: a phone that stays offline keeps
  the device zone until it syncs, and a row with a pending edit keeps it
  until that edit is sent. Instants and all-day dates agree on both sides
  throughout; only the zone label can differ.
- **After a failed cache upgrade, a row with a pending edit shows as version
  1 held it, without dates or zones, until that edit is sent or discarded.**
  The recovery keeps every cached row an outbox op names in its v1 form and
  clears the rest; the pull does not write a row that has an op in the
  outbox. Once the op lands the row's `updated_at` is past the mark and the
  next pass replaces it with the server's row (CAL-119, owner decision 5).
- **A repeating event whose two ends are in different zones keeps its length
  on the start zone's clock.** The expander reads `start_tz` and never
  `end_tz`. When only one of the two zones changes its clock, the end of each
  occurrence in the weeks between is an hour off on the end zone's own clock.
  A dated all-day series reads no zone at all (CAL-120).
- **The home-zone constant is a guess about the past.** A timed v1 event
  saved while travelling gets the home zone, not the zone it was typed in. Its
  instant is right, so it shows and reminds at the right moment; only the
  "which clock" label can be wrong, and it is editable.
- **A v1 client and a v2 client side by side** for one open: the v1 client
  does not show or keep zones, and an edit it makes to an all-day event is
  repaired by the trigger, not by the client.
- **`shared/kindTemplates.ts` may not import zod** unless it imports
  `shared/captureSchema.ts` first ("zod runs jitless" above). The guard that
  would enforce this is an open audit item and is not planned in v2.
- **A kind or event with an edit still queued at the version 3 re-pull keeps
  its cached copy without `template` or `details`** until that edit is sent or
  discarded: the pull skips a row an op names and still moves the mark. Only
  an edit that stays failed leaves it behind (CAL-137, owner decision 4).
- **A default kind seeded by a client older than CAL-137 after 0007 has
  `template` null on the server**, and the re-pull delivers that null; the
  owner sets it in the kind editor (CAL-137, owner decision 3).
- **A client older than CAL-137 can still open the version 3 cache** (Dexie 4
  lets a class declaring version 2 open it, measured 2026-12-10) and write a
  row it pulled or was streamed without `template` or `details`; the updated
  client does not ask for that row again. Nothing fences it (CAL-137, owner
  decision 6).
- **A capture job deleted by hand leaves its screenshot in the bucket.**
  Deleting a `capture_jobs` row does nothing to the object its `image_path`
  names: the image stays in `captures`, readable by the owner and by no one
  else, and the app has no way to show or remove it. Nothing in the app
  deletes a job; the removal the owner can reach is CAL-152's. `image_path`
  is the object's name inside `captures` by convention only: no foreign key
  or check ties it to an object (CAL-150, owner decision 1, 2026-12-21).
- **A screenshot is kept on one attempt, at confirm.** Offline, refused, or
  interrupted by closing the app, it is not kept and is not retried; the
  owner is told ("Added {title}. Couldn't keep the screenshot."). An upload
  whose name could not then be written to the job's `image_path` stays in
  the bucket with no row naming it (CAL-151, PO decision 5; owner decisions
  4 and 5, 2026-12-22).
- **An Undo that reaches the server after the purge brings the event back
  without its screenshot.** A purge run (`purge-screenshots`, CAL-177) takes
  the image of a capture that has had no live event for 7 days. The 7 days
  are read from the server's `updated_at` on the event and job rows, never
  from `deleted_at`: that is the device's clock and, for a delete made
  offline, the time of the tap rather than of its arrival. A restore that
  lands between a run reading its list and deleting the object loses the
  image the same way; the window is one run (owner decision 4, 2026-12-23).
- **The purge does nothing, silently, when its Vault entry is missing or its
  key is refused.** Nothing reports it; the screenshots simply stay.
  `docs/wiki/deployment.md`, "Later (CAL-178): the screenshot purge", is how
  to look. The HTTP call from the database to the function is covered by no
  automated test, only by the hosted check of CAL-178.
