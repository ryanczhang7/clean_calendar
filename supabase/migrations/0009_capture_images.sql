-- CAL-150 (Contract, Block 1): a private place to keep capture screenshots.
-- One bucket row, four policies on storage.objects, one column. Nothing else.
-- No trigger and no function: a deleted capture_jobs row leaves its image in
-- the bucket (Block 6, owner decision). RLS on storage.objects is enabled by
-- the storage schema; the table is not ours to alter. No transaction control.

-- (1) The bucket. Stated rather than assumed absent: a bucket made by hand
-- ends private with these limits. 4194304 bytes (4 MiB, inclusive) and the
-- three types are MAX_IMAGE_BYTES and ACCEPTED in src/capture/downscale.ts.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('captures', 'captures', false, 4194304,
        array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- (2) The owner predicate only, scoped to this bucket so that no later bucket
-- is opened by these policies. Each predicate is one line (DV-1's sed).
create policy captures_select_owner on storage.objects
  for select to authenticated
  using (bucket_id = 'captures' and public.is_owner());

create policy captures_insert_owner on storage.objects
  for insert to authenticated
  with check (bucket_id = 'captures' and public.is_owner());

create policy captures_update_owner on storage.objects
  for update to authenticated
  using (bucket_id = 'captures' and public.is_owner())
  with check (bucket_id = 'captures' and public.is_owner());

create policy captures_delete_owner on storage.objects
  for delete to authenticated
  using (bucket_id = 'captures' and public.is_owner());

-- (3) The object's name inside 'captures', by convention; null is no image.
alter table public.capture_jobs add column image_path text;
