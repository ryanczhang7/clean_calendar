-- CAL-177 (Contract, Block 1): the capture jobs whose screenshot may go. One
-- function and its grants. It only reads: the purge-screenshots edge function
-- deletes each object through the Storage API and then clears image_path.
-- Nothing schedules that run yet.
--
-- The clock is the server's updated_at, never events.deleted_at, which is the
-- device's and, for a delete made offline, the time of the tap.
create function public.purgeable_capture_images()
returns table (job_id uuid, image_path text)
language sql
stable
security invoker
set search_path = ''
as $$
  -- The one place the period is written; exactly 7 days old is purgeable.
  with cutoff as (select now() - interval '7 days' as at)
  select j.id, j.image_path
  from public.capture_jobs j
  cross join cutoff c
  -- Only an object named for its own job: any other path could be another
  -- job's image. A null path matches nothing here.
  where j.image_path in (j.id::text || '.png', j.id::text || '.jpg', j.id::text || '.webp')
    -- A capture confirmed moments ago may have an event still on its way.
    and j.updated_at <= c.at
    and not exists (
      select 1
      from public.events e
      where e.capture_job_id = j.id
        and (e.deleted_at is null or e.updated_at > c.at)
    )
  order by j.updated_at, j.id
$$;

revoke execute on function public.purgeable_capture_images()
  from public, anon, authenticated;
grant execute on function public.purgeable_capture_images() to service_role;
