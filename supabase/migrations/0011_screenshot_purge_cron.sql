-- CAL-178 Block 1: pg_cron calls the purge-screenshots edge function once a
-- day, at 09:17, through pg_net. The function URL and the service-role JWT are
-- read from Vault by name at each run; the JWT is the entry the reminder job
-- already reads (0005), so one secret is kept in one place. With either entry
-- missing, as on the local stack, the job does nothing. The hosted URL entry
-- is created once by hand (docs/wiki/deployment.md, "Later (CAL-178)") and
-- never written into this repository.
create or replace function public.invoke_purge_screenshots()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  fn_url text;
  fn_key text;
begin
  select decrypted_secret into fn_url
    from vault.decrypted_secrets where name = 'purge_screenshots_url';
  select decrypted_secret into fn_key
    from vault.decrypted_secrets where name = 'send_reminders_key';
  if fn_url is null or fn_key is null then
    return null;
  end if;
  -- The timeout is how long pg_net waits for the answer, so that the answer
  -- row carries the run's summary. It does not limit the purge.
  return net.http_post(
    url := fn_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || fn_key
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
end;
$$;

revoke execute on function public.invoke_purge_screenshots()
  from public, anon, authenticated;

-- cron.schedule with a job name is an upsert: a re-run leaves one job.
select cron.schedule(
  'purge-screenshots',
  '17 9 * * *',
  'select public.invoke_purge_screenshots()'
);
