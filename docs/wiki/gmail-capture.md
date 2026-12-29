# Booking e-mails into "To review": the decision

_CAL-155, a research spike. All sources read 2026-12-29. Nothing was created or
changed in any Google, Supabase or Cloudflare account. Numbers like [E3] point
to the Evidence section._

## Decided

**Owner's decision, 2026-12-29: none for now.** No route is being built and no
stories are cut. What follows is the spike's proposal, kept for when this is
taken up again. Prices, quotas and Google's terms must then be read again.

**Recommendation: a narrower alternative. Do not connect the app to Gmail; let
a Gmail filter forward booking e-mails to a private address that feeds the
app.** These are the spike's proposals until the owner accepts them.

Booking e-mails still arrive on their own. The difference is that the app never
holds a key to the mailbox: it sees only what the filter forwards. It costs a
domain name (about $10 a year) and a few cents of Gemini per e-mail.

A direct connection is possible, and easier than the brief feared: Google now
has a **Personal mode** for apps with one user, with no verification and no
7-day token expiry [E3]. Two things still count against it:

1. **The key opens the whole mailbox.** No Gmail scope (permission) is limited
   to one label [E1], so a leak on our side would expose all mail.
2. **New Google terms start on 2027-02-01.** Tools driven by an AI model, or
   that systematically fetch mail for one to query, must read it through
   Google's own agent server (an "MCP server") or its command-line tool,
   instead of the ordinary Gmail API [E6]. Collecting mail and passing it to Gemini fits that wording, in our
   reading. The rules are weeks old and still changing.

**What would change this:** the owner will not buy a domain (use the Apps Script
route, under Alternatives), or wants past mail searched as well as new mail
(only a direct connection does that).

### Google's requirements for a direct connection (AC-1)

The scope would be `gmail.readonly`. Google classes it **restricted**, its
strictest class [E1].

| Project setting | Verification and security assessment | How long the token lasts |
|---|---|---|
| External, Testing (**today's project**) | None. Test users only | **7 days**, then consent again. Sign-in alone is exempt, so today's sign-in is unaffected [E2] |
| External, In production, unverified | Not mandatory under 100 users. Google shows an "unverified app" warning [E4] | No 7-day limit. But since October 2026 several owners of private apps report the Publish button disabled, with no fix posted [E5] |
| External, verified | Verification plus a yearly outside security assessment, because the mail passes through a server [E4]. Not worth it for one user | No 7-day limit |
| **Personal mode** | None, and no warning screen. Only the account that created it can use it [E3] | No 7-day limit |

Today's project cannot be switched to Personal mode, so a second Google Cloud
project would be needed [E3]. In every setting the token also dies if the owner
revokes it, **changes the Google password**, or leaves it unused for six
months [E2].

### Getting and keeping a Google token (AC-2)

**The recommended route has no Google token.** Nothing to store, renew or leak.

For a direct connection:

- **Not through Supabase sign-in.** Supabase can hand over a Google refresh
  token (the long-lived key) once, at sign-in, but does not store or renew it
  [E7]. It would also tie mailbox access to the sign-in project, which is in
  Testing.
- **Instead:** a separate Personal-mode project, one consent, and the refresh
  token in Supabase Vault (encrypted storage, already used by the reminder job).
- **Who could read it:** anyone with the service-role key, if a function fetches
  it that way; anyone with SQL access to the project; anyone in the owner's
  Supabase account. The browser could not. A stolen database backup alone would
  not reveal it, because the encryption key is held elsewhere [E7].

### Polling or push (AC-3)

**The recommended route needs neither.** Gmail forwards each matching message
as it arrives.

For a direct connection, **poll every 15 minutes**. A proposal has to be waiting
before the trip, so minutes do not matter.

| | Poll every 15 minutes | Gmail push |
|---|---|---|
| Moving parts | One more `pg_cron` job and function, as reminders have | A Pub/Sub topic (Google's message queue), a public endpoint, a `watch` call renewed at least every 7 days, and a fallback poll [E8] |
| Delay | Up to 15 minutes | Usually seconds; can be delayed or dropped [E8] |
| Free limits | About 2,900 function calls a month, of 500,000 [E9] | 10 GiB a month free, far above need [E8] |
| New Google terms | The agent server can search mail [E6] | `watch` is not among that server's tools [E6] |

### Choosing the mail, and what Gemini sees (AC-4)

- **The owner's Gmail filter decides, before any AI call.** It lists booking
  senders, plus subject words where a sender also sends marketing. Mail that
  does not match never leaves Gmail.
- **Keep the filter narrow.** Match confirmations, not everything from a
  company: the same sender may also send sign-in codes.
- **A new airline or hotel is missed** until it is added. The owner can forward
  that one message to the same address by hand, from the phone too.
- **Sent to Gemini:** the subject, date and text, cut at the existing 20,000
  characters, plus what every capture already sends (kind names and recent
  corrections). Not sent: attachments, images, other headers. The text is not
  stored; only a hash and the proposal are, as today.
- **Turn on billing for the Gemini project first.** On the free tier Google uses
  the content to improve its products and people may read it; on the paid tier
  it does not use it that way [E10]. This applies to today's captures too, and
  the spike did not check which tier the key is on.

**Cost: about $0.70 a month.** One Gemini call per e-mail, at the prices that
start on 2027-01-01 (until then, half) [E10]:

| Assumption | Value | Basis |
|---|---|---|
| E-mails a month | 20 | Guess: ten bookings, two messages each |
| Input tokens per e-mail | 7,500 | Longest allowed text (5,000) plus instructions, reply format and corrections (about 2,500), at 4 characters a token |
| Output tokens per e-mail | 3,000 | Guess. Includes the model's "thinking", billed as output. **The weakest number here**: check it on a real call |
| Price per million tokens | $1.50 in, $7.50 out | [E10] |

One e-mail: 7,500 × $1.50/M + 3,000 × $7.50/M = **$0.034**. Twenty: $0.68.
Sixty: $2.03. If output were 10,000 tokens, twenty would cost $1.73.

### If something leaks, and how to stop it

| What leaks | Forwarding (recommended) | Direct connection |
|---|---|---|
| The database | Proposals and events, as today. No mail | The same. The token stays encrypted in a stolen backup, but not to someone with live SQL access |
| A function secret | Fake proposals and some Gemini cost, limited by a daily cap | With the service-role key: **the whole mailbox**, if a function can fetch the token |
| The Google Cloud project | Nothing about mail | The client secret, which is no use without the token |
| The Cloudflare account, or a lapsed domain | **Future booking e-mails** could be redirected | Not involved |
| **To stop it** | Delete the Gmail filter | Remove the app in the Google Account |

## What the owner does once

For the recommended route, about when story 4 is ready. Story 6 turns this into
exact steps with checks.

**Cloudflare**

1. Register a domain, or use one already on Cloudflare that receives no mail.
   Turn on auto-renew: whoever owns a lapsed domain gets the mail.
2. Turn on Email Routing for it, and add the owner's Gmail address as a verified
   destination. This lets the Worker pass on Gmail's confirmation message.
3. After story 4 is deployed, route one hard-to-guess address to the Worker.
4. Give the deploy token permission to deploy Workers.

**Supabase**

5. Add two function secrets: a long random value shared with the Worker, and the
   receiving address. Put the same random value in the Worker's secrets.

**Google**

6. In Google AI Studio, check that the Gemini key's project has billing on.
7. In Gmail on a computer: Settings, Forwarding, add the address, and open the
   confirmation link that arrives back in Gmail. **Leave "forward all mail"
   off.**
8. Create the filter: search for the booking senders, check the results, then
   Create filter, Forward it. Gmail shows a forwarding notice for a week.

Nothing changes in the Google Cloud console: no scope, no client, no consent.

## Stories

In order. Each is meant to be one cycle; paths marked _new_ do not exist yet.

1. **A proposal can wait in the database.** Done when a capture's stored record
   holds everything the confirm screen needs (time zones and missing fields are
   not stored today), where it came from, and a unique message key.
   Writes: `supabase/migrations/0013_mail_capture.sql` _new_,
   `supabase/functions/capture/handler.ts`, `src/data/database.types.ts`.
2. **Capture runs without a signed-in owner.** Done when the steps after the
   owner check live in one shared module that takes its credentials as an
   argument, and today's capture behaves exactly as before.
   Writes: `supabase/functions/_shared/captureCore.ts` _new_,
   `supabase/functions/capture/handler.ts`.
3. **A forwarded e-mail becomes a waiting proposal.** Done when a raw message
   with the right secret makes one proposal; the same message twice makes one
   Gemini call; a wrong secret, or mail over the daily cap, makes none; and a
   message that could not be read leaves a visible failed record.
   Writes: `supabase/functions/inbound-mail/index.ts`, `handler.ts` and
   `parse.ts` in the same folder, all _new_; `supabase/config.toml`,
   `supabase/functions/deno.json`, `supabase/functions/deno.lock`.
4. **The Cloudflare Worker hands mail over.** Done when mail to the address
   reaches the function, Gmail's confirmation message reaches the owner, and a
   failed hand-over gives a temporary error so that the sender can retry.
   Writes: `workers/booking-mail/index.ts` _new_,
   `workers/booking-mail/wrangler.toml` _new_, `.github/workflows/deploy.yml`.
5. **The "To review" list.** Done when waiting e-mail proposals are listed with
   a count, open in the existing confirm screen, and leave the list once
   confirmed or discarded; failed messages say so; and the date of the last
   e-mail received is shown.
   Writes: `src/capture/ReviewPage.tsx` _new_, `src/capture/ConfirmPage.tsx`,
   `src/data/captureJobs.ts`, `src/app/routes.tsx`, `src/app/AppShell.tsx`.
6. **Switch it on.** Done when the setup guide is written and followed, and one
   real booking e-mail has become a proposal without anything being shared.
   Writes: `docs/wiki/deployment.md`, `docs/wiki/architecture.md`,
   `docs/wiki/stack.md`.

Stories 1, 2, 3 and 5 are the same for the Apps Script route. Only story 4 and
the setup steps would differ.

**What the code needs, found in this spike:**

- There is no "To review" list yet. The confirm screen gets its proposal from
  the capture screen, not from the database.
- Today's shared captures are also stored as `proposed`, including abandoned
  ones, so the list must select on where a capture came from.
- `capture` accepts only the owner's own sign-in. An unattended one needs its own
  secret and the service role, as `send-reminders` uses.

**Known limits:** a changed booking makes a second proposal, not an update to
the first. A booking whose details are only in a PDF gives a thin proposal.

## Evidence

All read 2026-12-29.

### Read in a primary source

- **E1. Scopes.** `gmail.readonly` is restricted, and no listed scope is limited
  to a label. Storing or transmitting restricted data on a server calls for a
  security assessment.
  [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
- **E2. Token lifetime.** 7 days for External projects in Testing, unless only
  name, e-mail and profile are requested. Also ended by revoking, a password
  change when Gmail scopes are included, or six unused months.
  [Google OAuth 2.0](https://developers.google.com/identity/protocols/oauth2),
  [App audience](https://support.google.com/cloud/answer/15549945?hl=en)
- **E3. Personal mode.** One account, the creator's; no verification, user cap,
  7-day expiry or warning screen. Web clients are allowed. Existing External
  projects cannot switch.
  [App audience](https://support.google.com/cloud/answer/15549945?hl=en),
  [Getting started](https://support.google.com/cloud/answer/15544987?hl=en)
- **E4. Verification.** Not mandatory for personal mode or for fewer than 100
  users (who see the warning). Otherwise a restricted scope used through a
  server needs verification and an assessment at least every 12 months.
  [When it is not needed](https://support.google.com/cloud/answer/13464323),
  [Restricted scopes](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- **E6. The AI terms.** Section 1 sets the agent-server rule; its internal-use
  exception needs a Workspace administrator, which a consumer account does not
  have. Section 2a allows user data to be processed only for active tasks the
  user authorized; 2d forbids keeping it after disconnecting. In force
  2027-02-01. The dates page also allows Google's command-line tool, and says
  the rule is for "external" agents.
  [Addendum, modified 2026-12-21](https://workspace.google.com/terms/ai-tools/),
  [dates and free limits](https://developers.google.com/workspace/guides/quota-usage-tiers),
  [Gmail agent server and its tools](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server)
- **E7. Supabase.** Provider tokens are deliberately not stored and not renewed.
  Vault keeps its key outside the database, and whoever can read the decrypted
  view can read the secrets.
  [Social login](https://supabase.com/docs/guides/auth/social-login),
  [Vault](https://supabase.com/docs/guides/database/vault)
- **E8. Push.** `watch` at least every 7 days, daily advised; messages can be
  delayed or dropped, so a fallback is advised. Pub/Sub's first 10 GiB a month
  are free.
  [Gmail push](https://developers.google.com/workspace/gmail/api/guides/push),
  [Pub/Sub pricing](https://cloud.google.com/pubsub/pricing)
- **E9. Supabase free plan.** 500,000 function calls a month.
  [Pricing](https://supabase.com/pricing)
- **E10. Gemini.** `gemini-3.8-flash`, per million tokens: $0.75 in and $3.75 out
  through 2026-12-31, then $1.50 and $7.50. Output includes thinking, which is
  on by default. Unpaid use may improve Google's products and be read by people;
  paid use is not used to improve them.
  [Pricing](https://aistudio.google.com/docs/pricing),
  [Terms](https://aistudio.google.com/docs/terms),
  [Thinking](https://aistudio.google.com/docs/thinking),
  [Tokens](https://aistudio.google.com/docs/tokens)
- **E16. Who the Gemini API is for.** Its terms say professional or business
  purposes, "not for consumer use". They do not say how a developer's own
  one-user app counts. This applies to every route here, to sharing by hand and
  to the app as it is today, so it does not choose between them.
  [Terms](https://aistudio.google.com/docs/terms)
- **E11. Gmail forwarding.** The address must be confirmed by a link; a filter
  can forward only matching mail, and only new mail; spam is not forwarded by
  automatic forwarding.
  [Forwarding](https://support.google.com/mail/answer/10957?hl=en),
  [Filters](https://support.google.com/mail/answer/6579)
- **E12. Cloudflare e-mail.** Needs a domain on Cloudflare DNS. Inbound mail is
  unlimited on the free plan, up to 25 MiB a message. Mail failing both SPF and
  DKIM (sender checks) is refused. An error in the Worker returns a temporary
  failure, so the sending server can retry.
  [Setup](https://developers.cloudflare.com/email-service/get-started/route-emails/),
  [Pricing](https://developers.cloudflare.com/email-service/platform/pricing/),
  [Limits](https://developers.cloudflare.com/email-service/platform/limits/),
  [Sender checks](https://developers.cloudflare.com/email-service/reference/postmaster/),
  [Worker errors](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/)
- **E13. Apps Script.** A script published from a Gmail account shows its own
  owner the unverified-app screen. Triggers can run every minute, and failures
  are e-mailed. Consumer limits: 90 minutes of trigger time and 20,000 outgoing
  calls a day.
  [Verification](https://developers.google.com/apps-script/guides/client-verification),
  [Triggers](https://developers.google.com/apps-script/guides/triggers/installable),
  [Quotas](https://developers.google.com/apps-script/guides/services/quotas)
- **E14. Services that need no domain.** CloudMailin: free for 10,000 messages a
  month, 512 KB each, with a generated address. Postmark: inbound mail only from
  $16.50 a month.
  [CloudMailin plans](https://www.cloudmailin.com/plans),
  [CloudMailin setup](https://docs.cloudmailin.com/getting_started/),
  [Postmark pricing](https://postmarkapp.com/pricing)

### Read in a secondary source

- **E5. The disabled Publish button.** User reports from October to December
  2026, with no answer from Google.
  [Forum thread](https://discuss.google.dev/t/google-auth-platform-publish-app-disabled-for-external-testing-personal-use-oauth-app/402925)
- **E15. Domain price.** About $10.46 a year for a `.com`, from a search result
  listing price sites, not opened. Cloudflare says it charges the registry's
  price but
  [shows no figure](https://www.cloudflare.com/application-services/products/registrar/buy-com-domains/).

### Inferred or not found

- **Inferred: the AI terms cover a direct connection, and do not cover
  forwarding.** The first is our reading of section 1. The second is because
  forwarding is a Gmail setting and uses no Google API. Google has published no
  answer for a small personal app that we could find.
- **Inferred: on a literal reading of section 2d,** disconnecting a direct
  connection could mean deleting events made from mail.
- **Inferred: Gmail retries after a temporary failure,** as mail servers
  normally do. Not tested; story 6's plan has to include it.
- **Not found:** a promise that a Personal-mode token lasts indefinitely; how
  long an Apps Script permission lasts; whether Pub/Sub needs a billing account
  at this volume.
- **Not measured:** thinking tokens per capture, and Gemini's results on the text
  of a forwarded HTML e-mail.

## Alternatives

| | Forwarding (**chosen**) | Apps Script | Direct connection | Share by hand (today) |
|---|---|---|---|---|
| What it is | Gmail filter to our address | A small script inside the owner's Google account sends labelled mail to the app | The app reads Gmail with a stored token | Screenshot or text from the phone |
| Restricted scope in our own client | **None** | None in ours; the script itself has one | Yes | None |
| Needs | A domain | Nothing new | A second Google Cloud project | Nothing |
| Cost besides Gemini | About $10 a year | $0 | $0 | $0 |
| Who can read mail | Cloudflare and our function: forwarded mail only | The script: the whole mailbox, inside Google. Our function: labelled mail only | Our server: the whole mailbox | Only what is shared |
| New AI terms | Not covered (inferred) | Unclear; could be covered | Covered (our reading) | Not covered |
| How it fails | A new sender is missed; a lapsed domain; the filter is removed | Permission lapses or the script breaks; Google e-mails about failed runs | The token dies, for example after a password change; the rules change | The owner forgets |

- **Apps Script is the runner-up**, and the choice if a domain is unwanted. It
  lost because it needs whole-mailbox permission and may fall under the new
  terms.
- **A direct connection lost** on the two points under Decided. Look again once
  the new terms have settled, if searching past mail becomes worth it.
- **An inbound service without a domain** (CloudMailin) is forwarding with a
  different receiver. It saves the $10 but gives booking mail to one more
  company and refuses messages over 512 KB.
- **Sharing by hand stays** whatever is decided, and is the fallback when
  anything above fails.
