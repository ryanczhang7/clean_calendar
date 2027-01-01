# Deployment

How Clean Calendar reaches production, and the one-time setup it needs.

Every push to `main` runs `.github/workflows/deploy.yml`: install, the fast
gates (`bash scripts/gates.sh --fast`), the production build, then
`supabase db push` and `supabase functions deploy` against the hosted project,
and finally `dist/` to Cloudflare Pages. Schema and functions go before the
client, so a failed migration stops the run before the client changes. A pull
request runs nothing from that workflow. It can also be started by hand from
the Actions tab (**deploy** → **Run workflow**, branch `main`).

This guide carries **names, never values**. Everything in angle brackets
(`<project-ref>`, `<pages-origin>`, `<owner-email>`) is yours to substitute
where you type it into a dashboard; none of it is ever committed.
`src/deploy/noSecrets.test.ts` scans every tracked file, this one included,
for a secret value.

Do the steps in order: later steps use values the earlier ones produce.

## 1. Create the Supabase project and its database password

1. In the [Supabase dashboard](https://supabase.com/dashboard), **New project**,
   on the free plan. Pick the region nearest you.
2. Supabase asks for a **database password** at creation. Generate one and
   keep it in your password manager: it becomes the `SUPABASE_DB_PASSWORD`
   secret in step 7, and the deploy needs it for `supabase db push`.
3. Note the **project ref**: the `<project-ref>` part of
   `https://<project-ref>.supabase.co`, also shown under Project Settings →
   General. It becomes the `SUPABASE_PROJECT_REF` variable.

To reset the database password later: **Database → Settings** (Database
password → Reset), or press Ctrl+K in the dashboard and search
"reset database password". After a reset, update the `SUPABASE_DB_PASSWORD`
secret in step 7 too, or the next deploy fails at the Push migrations step.

## 2. Create the Cloudflare Pages project by direct upload

The workflow uploads the built `dist/` itself, so Cloudflare must not build
from Git.

1. In the Cloudflare dashboard: **Workers & Pages → Create**.
2. Choose the **Pages** tab, then **"Continue to Pages"** → **"Upload assets"**.
   Not "Connect to Git" (Cloudflare would then build the repository itself,
   without the production variables), and not a Worker.
3. Name the project. The name is `<pages-project>`, it becomes the
   `CLOUDFLARE_PAGES_PROJECT` variable, and the site's origin is
   `https://<pages-project>.pages.dev` - called `<pages-origin>` below.
4. Cloudflare asks for a first upload to finish creating the project. Upload
   any small folder (a single `index.html` is enough); the first real deploy
   replaces it. The project's production branch is `main`, which is what the
   workflow deploys with `--branch=main`.

No `_redirects` file is needed: with no top-level `404.html` in the upload,
Pages serves `index.html` for every client route. `public/_headers` gives
`/sw.js` and `/manifest.webmanifest` `Cache-Control: no-cache`, so a new
service worker is picked up on the next visit.

## 3. Set up Google sign-in

In the [Google Cloud console](https://console.cloud.google.com/):

1. Create (or pick) a project for the app.
2. **Google Auth Platform → Audience** (older consoles: OAuth consent screen):
   user type **External**, publishing status **Testing**, and add your own
   Google account as a **test user**. Only test users can sign in while the
   app is in Testing, which is exactly what a one-account app wants.
3. **Clients → Create client**, type **Web application**:
   - **Authorized JavaScript origin**: `https://<pages-origin>` - the Pages
     origin, with **no trailing slash** (Google rejects one).
   - **Authorized redirect URI**:
     `https://<project-ref>.supabase.co/auth/v1/callback`
     (Supabase's callback, not the app's).
4. Copy the client ID and client secret into Supabase, not into the
   repository.

In the Supabase dashboard:

5. **Authentication → Sign In / Providers → Google**: enable the
   Google provider and paste the client ID and client secret from item 4.
6. **Authentication → URL Configuration**:
   - **Site URL**: `https://<pages-origin>`
   - **Redirect URLs**: add `https://<pages-origin>/**`

## 4. Set GEMINI_API_KEY as a Supabase function secret

The `capture` function reads the Gemini key from its environment; the browser
never sees it.

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. In the Supabase dashboard: **Edge Functions → Secrets** (Manage secrets),
   add a secret named `GEMINI_API_KEY` with the key as its value.

Or from a terminal with the Supabase CLI logged in to your account:

    pnpm exec supabase secrets set --project-ref <project-ref> GEMINI_API_KEY=<gemini-api-key>

It is a function secret only. It is not a GitHub secret and the deploy
workflow never touches it.

## 5. Create a scoped Supabase access token

The deploy authenticates to Supabase with a personal access token. Scope it to
the least the workflow needs.

1. Supabase dashboard → your account → **Access Tokens** → generate a new
   token, choosing the scoped (fine-grained) kind.
2. Limit it to **one project**: the project from step 1.
3. Grant exactly these permissions:
   - Edge Functions: **read-write** (`supabase functions deploy`)
   - everything else: **none**
4. Copy the token once; Supabase will not show it again. It becomes the
   `SUPABASE_ACCESS_TOKEN` secret in step 7.

The token needs no database permission: migrations are pushed over a direct
Postgres connection (the session pooler) using the database password from
step 1, not through the Supabase API. That `supabase functions deploy
--project-ref` succeeds with this token alone is measured by the first
deploy; if it fails at the Deploy functions step with a permission error, its
log names what was refused.

## 6. Create the Cloudflare API token and find the account ID

1. Cloudflare dashboard → **My Profile → API Tokens → Create Token** →
   **Create Custom Token**.
2. Permissions: Account · Cloudflare Pages · Edit, and nothing else.
3. Account resources: include only your account.
4. Create it and copy it once. It becomes the `CLOUDFLARE_API_TOKEN` secret.
5. The **account ID** is on the Workers & Pages overview (right-hand column,
   "Account ID"), and in the dashboard URL after `dash.cloudflare.com/`. It
   becomes the `CLOUDFLARE_ACCOUNT_ID` secret.

## 7. Create the GitHub production environment

In the repository on GitHub: **Settings → Environments → New environment**,
named `production`.

1. **Deployment branches and tags**: choose "Selected branches and tags" and
   add the branch rule `main`. Only jobs on `main` then receive this
   environment's secrets; a pull request never does.
2. **Environment secrets** (four):

   | Name | Value from |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | step 6 |
   | `CLOUDFLARE_ACCOUNT_ID` | step 6 |
   | `SUPABASE_ACCESS_TOKEN` | step 5 |
   | `SUPABASE_DB_PASSWORD` | step 1 |

3. **Environment variables** (six):

   | Name | Value |
   |---|---|
   | `SUPABASE_PROJECT_REF` | `<project-ref>` from step 1 |
   | `SUPABASE_POOLER_HOST` | the host from Supabase **Connect → Session pooler** (e.g. `aws-0-<region>.pooler.supabase.com`, host only, no password or port) |
   | `CLOUDFLARE_PAGES_PROJECT` | `<pages-project>` from step 2 |
   | `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `VITE_SUPABASE_ANON_KEY` | the project's anon (public) key |
   | `VITE_OWNER_EMAIL` | `<owner-email>`, the Google account you sign in with |

   The anon key is in the Supabase dashboard under **Project Settings → API
   Keys**: the `anon` / public key. It is public by design (it is compiled
   into the bundle, and row-level security does the protecting). **Never use
   the `service_role` key here**: it bypasses row-level security and would
   ship to every browser.

   Reminders add a seventh variable, which you set when you follow
   "Later (CAL-028)" below.

Put nothing at repository level: the workflow reads only from the
`production` environment.

## 8. After the first deploy: set app_config.owner_email

The migrations create `public.app_config` but no row in it (only the local
`supabase/seed.sql` inserts one), and with no row nobody is the owner:
`public.is_owner()` returns false and every table is closed. The table allows
exactly one row (the `singleton` column is unique and must be true).

After the first deploy has applied the migrations, open the Supabase
dashboard → **SQL Editor** and run, with your email in place of
`<owner-email>`:

```sql
insert into public.app_config (owner_email)
values ('<owner-email>')
on conflict (singleton) do update set owner_email = excluded.owner_email;
```

It is safe to re-run, and the same statement changes the owner later. Use the
same address as the `VITE_OWNER_EMAIL` variable in step 7. Then open
`https://<pages-origin>` and sign in with Google.

## 9. Restore a paused free-tier project

Supabase pauses a free-tier project after a period of inactivity. While it is
paused the app cannot sign in or sync, and a deploy fails at the Push migrations step.

To restore it: Supabase dashboard → open the project → **Restore** (the
paused project's page offers it). Restoring takes a few minutes; nothing needs
re-running here afterwards. A paused project can be restored for a limited
window - up to a year, at the time of writing. That is Supabase's policy, not
a promise from this guide: the paused project's page in the dashboard shows
the current deadline, so check it there and restore before it passes.

## Later (CAL-028)

This sets up reminders: notifications that reach your phone when the app is
closed. The deploy already brings the edge function `send-reminders` and a job
that calls it every minute. By hand, once, you add a VAPID key pair (the keys
that let the function send to your devices) and two Supabase Vault entries.
Until step 8 is done the job runs every minute and does nothing.

Do the steps in order. Step 8 switches the job on, so it comes after
everything the job needs.

**Never paste a Vault value, a key or the project's URL into a chat, an issue
or this repository.**

Every `sql` statement below is run in the Supabase dashboard: open the
project, then **SQL Editor**, then a new query, one statement at a time. A
true/false column may be shown as `t`/`f` or as `true`/`false`.

1. **See what is already there.** This shows names only, never a value:

   ```sql
   select name from vault.secrets
   where name in ('send_reminders_url', 'send_reminders_key')
   order by name;
   ```

   - No rows: normal for a new project. Go on.
   - `send_reminders_key` is there: step 6 then only checks it.
   - `send_reminders_url` is there: the job may already be running. Delete the
     entry now, with the `delete` statement shown in step 9, so that the job
     waits. You make it again in step 8.
2. **Make one VAPID key pair.** Run this one line in a terminal, in any
   folder. It needs Node, which this project already uses, and downloads
   nothing:

   ```sh
   node -e "const c=require('node:crypto');const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'});const b=(s)=>Buffer.from(s,'base64url');console.log('public  '+Buffer.concat([Buffer.from([4]),b(k.x),b(k.y)]).toString('base64url'));console.log('private '+k.d)"
   ```

   **Run it yourself, in your own terminal: never through an assistant, a chat
   or a shared screen**, because the output is the private key.

   Expected: two lines, `public` followed by 87 characters and `private`
   followed by 43. Keep both in your password manager, then close that
   terminal window.

   Make a new pair even if the secrets of step 3 already exist: you cannot
   tell from a stored secret which public key it belongs to.
3. **Set the three function secrets.** In the Supabase dashboard: **Edge
   Functions → Secrets**. Overwrite any that already exist.

   - `VAPID_PUBLIC_KEY`: the public key from step 2.
   - `VAPID_PRIVATE_KEY`: the private key from step 2.
   - `VAPID_SUBJECT`: `mailto:<owner-email>`, with the `mailto:` included.

   Use the dashboard only: a command line would keep the private key in the
   shell's history. Apart from your password manager, the private key goes
   nowhere else, and never to GitHub.
4. **Set the public key as a GitHub environment variable.** In the repository
   on GitHub: **Settings → Environments → production → Environment
   variables**. Add `VITE_VAPID_PUBLIC_KEY`, in the environment `production`
   and not at repository level.

   Its value is the same public key as the secret `VAPID_PUBLIC_KEY`, both
   from the pair you made in step 2. If the two differ, a device still
   subscribes, but every notification sent to it is refused.
5. **Deploy again.** The variable is compiled into the site, so nothing
   changes until the site is built again. On GitHub: **Actions → deploy → Run
   workflow**, branch `main`, and wait for green.

   Green does not prove that the variable is set: a missing one does not fail
   the deploy. Step 7 is the check.
6. **Add the Vault entry `send_reminders_key`.** If step 1 showed it, go
   straight to the check below. If not, open the **Vault** page in the
   Supabase dashboard and add a new secret:

   - Name: `send_reminders_key`.
   - Value: the project's **legacy `service_role` JWT**, from **Project
     Settings → API Keys**. Not a key that starts with `sb_secret_`: that is
     no JWT and is refused.

   This is the one place where you use that key by hand. The screenshot purge
   reads the same entry.

   Check it, whether you just made it or it was already there:

   ```sql
   select decrypted_secret ~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' as ok
   from vault.decrypted_secrets
   where name = 'send_reminders_key';
   ```

   Expected: one row, `ok = t`. If it is `f`, the value is not a JWT: correct
   the entry on the Vault page and check again. No row means there is no entry
   of that name.

   `t` shows that the value has the shape of a JWT, not that it is the right
   one. The public `anon` JWT passes here too, and is answered with `401` in
   step 9.
7. **Subscribe a device.** Do this before step 8: a reminder that falls due
   while no device is subscribed is still marked as sent, and is lost.

   On the phone, open the installed app. If "A new version is ready." appears,
   take the update. Then open **Notifications** in the avatar menu and press
   **Allow notifications**. If notifications were already allowed, opening the
   app is enough.

   The page then says "Notifications are on for this device.", but that is
   only the browser's permission. Check that the device itself was saved:

   ```sql
   select count(*) as devices, max(last_seen_at) as last_seen
   from public.push_subscriptions;
   ```

   Expected: `devices` at least 1, and `last_seen` a moment ago. If `devices`
   is 0, or `last_seen` is not from the last few minutes, stop here. Either the
   variable was missing or mistyped when the site was built (do steps 4 and 5
   again), or the phone still runs the old version of the app (close it, open
   it again and take the update).
8. **Last: add the Vault entry `send_reminders_url`.** This switches the job
   on: within a minute it sends the key of step 6 to this URL. Put your
   project ref in place of `<project-ref>`. Copy the ref rather than typing
   it: a wrong ref of the right shape is saved, and the key is then sent to
   another project's address.

   ```sql
   with typed(url) as (
     values ('https://<project-ref>.supabase.co/functions/v1/send-reminders')
   )
   select vault.create_secret(url, 'send_reminders_url') is not null as created
   from typed
   where url ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/send-reminders$'
     and not exists (
       select 1 from vault.secrets where name = 'send_reminders_url'
     );
   ```

   Expected: one row, `created = t`. **No row means nothing was saved**: the
   placeholder is still there, the URL has another shape, or the entry already
   exists.

   Go straight on to step 9.
9. **Read the function's answer.** Within two minutes of step 8, run:

   ```sql
   select created, status_code, timed_out, error_msg, content as body
   from net._http_response
   order by created desc limit 3;
   ```

   Expected: a row less than two minutes old with `status_code = 200` and a
   body of the form
   `{"due":0,"sent":0,"pruned":0,"failed":0,"materialised":N}`, where `N` is
   any number. `due` and `sent` above 0 only mean that a reminder you already
   had fell due. A body with `candidates` is the screenshot purge's answer,
   not this one. No new row yet: wait a minute and run it again.

   If `timed_out = t`, do not delete anything yet: the database waits 5
   seconds, and the first call can be slower. Read again, a minute later
   each time, so that you see a new answer. If the third reading in a row is
   still timed out, delete the URL entry with the `delete` statement below, and
   look at **Edge Functions → send-reminders → Logs**.

   If the newest answer is otherwise anything but 200, **stop the job first**,
   by deleting the URL entry:

   ```sql
   delete from vault.secrets where name = 'send_reminders_url';
   ```

   Then look for the cause:

   - `401`: the key entry is not the `service_role` JWT. Correct it (step 6).
   - `404`: the function is not deployed under that name, or the project ref
     is wrong.
   - `503` with the body `{"error":"vapid not configured"}`: one of the three
     secrets is missing or empty (step 3). No reminder was marked as sent.
   - `502` with the body `{"error":"upstream"}`: the function ran and could
     not read the database.
   - Any other `5xx`, including a `503` with another body: the function did
     not start, for example because a VAPID value is malformed or the
     `mailto:` is missing (step 3). See **Edge Functions → send-reminders →
     Logs**.
   - No status code, `timed_out = f` and an `error_msg`: the request reached no
     function. Check the project ref in step 8 first.

   Once the cause is fixed, do step 8 again and read the new answer here.
10. **Make a real reminder arrive.** In the app, create an event that starts
    10 to 25 minutes from now (the start time goes in quarter hours), with the
    reminder "5 minutes before". Wait until the app shows "Synced", then **close
    the app**.

    Expected: five minutes before the event's start, within a minute or two, a
    notification with the event's title. Tapping it opens the event.

    Then run the first statement of step 9 again. Expected: a body with `due`
    1 and `sent` at least 1. The job answers once a minute and the statement
    shows only the last three answers, so run it within three minutes of the
    time the reminder was due, or with a larger `limit`.

    If the notification does not arrive, that body says where to look:

    - `due` stayed 0: the event or its reminder did not reach the server.
    - `due` 1 with `sent`, `failed` and `pruned` all 0: no device is subscribed.
      See step 7.
    - `due` 1 and `failed` above 0: the push was refused. In **Edge Functions →
      send-reminders → Logs**, the line "push to ... failed" holds the push
      service's code. `403` points at two different keys (steps 4, 5
      and 7 again).
    - `due` 1, `sent` 0 and `pruned` above 0: the push service no longer knows
      the device, and its row was removed. Open the app on the phone again
      (step 7), so that it subscribes again.
    - `sent` at least 1 and nothing shown: look at the phone's own notification
      settings for the browser.

    To try again, create a new event. Waiting does not help: a reminder is
    marked as sent once the job has tried it, whether or not the notification
    got through.

To replace the key pair later, do steps 2 to 5 again. Each device subscribes
again when it next opens the app; until then its reminders fail.

## Later (CAL-178): the screenshot purge

A daily job, `purge-screenshots`, calls the edge function of the same name at
09:17 UTC. The function deletes a stored screenshot once its capture has had
no live event for 7 days. The deploy brings the job and the function; the
Supabase Vault entries it reads are made by hand, once. Until both exist the
job runs every day and does nothing.

It reads two entries: `purge_screenshots_url`, made below, and
`send_reminders_key`, which **both jobs read**, the reminders and the purge.
Change or remove that key and both are affected. The purge does not need
`send_reminders_url`, and it works with reminders not set up at all.

Nothing reports a purge that does nothing or fails; its screenshots simply
stay. Steps 6 and 7 below, on any later day, are how to find out whether it
works.

Nothing in these steps asks for, shows or stores a key or a token, unless
step 3 finds `send_reminders_key` missing. Then you make that entry first, in
step 6 of "Later (CAL-028)", which has you copy a key by hand. **Never paste a
Vault value, a key or the project's URL into a chat, an issue or this
repository.**

1. In the Supabase dashboard open the project, then **SQL Editor**, then a
   new query. Every statement below is run there, one at a time. A true/false
   column may be shown as `t`/`f` or as `true`/`false`.
2. Check the job arrived:

   ```sql
   select jobname, schedule, active from cron.job order by jobname;
   ```

   Expected: two rows, `purge-screenshots | 17 9 * * * | t` and
   `send-reminders | * * * * * | t`. If the first is missing the deploy did
   not apply the migration: stop, and look at the deploy's Push migrations
   step.
3. Check what Vault already holds (names only):

   ```sql
   select name from vault.secrets
   where name in ('send_reminders_key', 'purge_screenshots_url')
   order by name;
   ```

   Expected: `send_reminders_key`. If it is missing, do step 6 of
   "Later (CAL-028)" and nothing else of that section, then come back here. If
   `purge_screenshots_url` is already there, skip step 4.
4. Make the URL entry, with your project ref in place of `<project-ref>`.
   Copy the ref rather than typing it: a wrong ref of the right shape is
   saved, and the key is then sent to another project's address.

   ```sql
   with typed(url) as (
     values ('https://<project-ref>.supabase.co/functions/v1/purge-screenshots')
   )
   select vault.create_secret(url, 'purge_screenshots_url') is not null as created
   from typed
   where url ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/purge-screenshots$'
     and not exists (
       select 1 from vault.secrets where name = 'purge_screenshots_url'
     );
   ```

   Expected: one row, `created = t`. **No row means nothing was saved**: the
   placeholder is still there, the URL has another shape, or the entry already
   exists.
5. Check its shape without displaying it:

   ```sql
   select decrypted_secret ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/purge-screenshots$' as ok
   from vault.decrypted_secrets
   where name = 'purge_screenshots_url';
   ```

   Expected: `ok = t`. If it is `f`, **do not go on to step 6**: the entry
   holds some other URL, and both step 6 and the daily job would send the key
   to it. Take the entry out again, which touches neither reminder entry:

   ```sql
   delete from vault.secrets where name = 'purge_screenshots_url';
   ```

   Expected: one row deleted. With the entry gone the job does nothing. Then
   do step 4 again.
6. Make a run:

   ```sql
   select public.invoke_purge_screenshots() as request_id;
   ```

   Expected: a number. Keep it for step 7. `null` means an entry is
   missing: go back to step 3.
7. Wait about a minute, then read the answer, with the number from step 6 in
   place of `<request_id>`:

   ```sql
   select status_code, timed_out, error_msg, content as body
   from net._http_response
   where id = <request_id>;
   ```

   Expected: `status_code = 200`, `timed_out = f`, `error_msg` empty, and a
   body of the form `{"candidates":N,"removed":N,"failed":0}`. `N` may be 0:
   no screenshot is purged before it is 7 days old. No row yet: wait and run
   it again. The row is believed to be kept for a few hours only, so read it
   in the same sitting.
8. If you write the result down or ask for help with it, the status code,
   whether it timed out and the three numbers are enough. If a step differed
   from "Expected", add the step number and what was shown instead, never a
   Vault value.

What a wrong answer in step 7 means:

- `401`: the key entry is not the service-role JWT the function accepts.
- `404`: the function is not deployed under that name, or the URL is wrong.
- `502` with the body `{"error":"upstream"}`: the function ran and could not
  read its list, so nothing was deleted.
- `timed_out = t`: the run took longer than 30 s, which is safe and is
  finished by the next run. Do step 6 again and read again.
- `failed` above 0: the run's own log names the job and the step. It is in
  the dashboard under **Edge Functions → purge-screenshots → Logs**.

To see that the scheduled run fires, on any day after 09:17 UTC:

```sql
select status, return_message, start_time
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'purge-screenshots')
order by start_time desc limit 3;
```

This shows only that the job ran, not what the function answered: a run with
an entry missing succeeds here too.
