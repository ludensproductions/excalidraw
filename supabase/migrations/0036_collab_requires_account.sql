-- 0036_collab_requires_account.sql
-- Collaborating needs an account, but the room scenes and the image files were
-- readable and writable by anyone with the anon key, which ships in the
-- frontend: files could even be replaced or deleted without signing in (they
-- are encrypted, which hides them but doesn't protect them from that).
-- - collab_rooms and the excalidraw-files bucket: signed-in users only.
-- - Deleting files: only the owner of the board (when deleting the account).
-- - The bucket is no longer public, that skipped the read policy.
-- The storage part is also in docker/volumes/db/excalidraw-db-entrypoint.sh,
-- which sets it up on a new database.

drop policy if exists "collab_rooms: public read" on public.collab_rooms;
drop policy if exists "collab_rooms: public write" on public.collab_rooms;
drop policy if exists "collab_rooms: public update" on public.collab_rooms;
drop policy if exists "collab_rooms: auth read" on public.collab_rooms;
drop policy if exists "collab_rooms: auth write" on public.collab_rooms;
drop policy if exists "collab_rooms: auth update" on public.collab_rooms;

create policy "collab_rooms: auth read" on public.collab_rooms
  for select to authenticated using (true);
create policy "collab_rooms: auth write" on public.collab_rooms
  for insert to authenticated with check (true);
create policy "collab_rooms: auth update" on public.collab_rooms
  for update to authenticated using (true);

update storage.buckets set "public" = false where id = 'excalidraw-files';

drop policy if exists "excalidraw-files: public read" on storage.objects;
drop policy if exists "excalidraw-files: public upload" on storage.objects;
drop policy if exists "excalidraw-files: public update" on storage.objects;
drop policy if exists "excalidraw-files: public delete" on storage.objects;
drop policy if exists "excalidraw-files: auth read" on storage.objects;
drop policy if exists "excalidraw-files: auth upload" on storage.objects;
drop policy if exists "excalidraw-files: auth update" on storage.objects;
drop policy if exists "excalidraw-files: board owner delete" on storage.objects;

create policy "excalidraw-files: auth read" on storage.objects
  for select to authenticated using (bucket_id = 'excalidraw-files');
create policy "excalidraw-files: auth upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'excalidraw-files');
create policy "excalidraw-files: auth update" on storage.objects
  for update to authenticated using (bucket_id = 'excalidraw-files');
-- files/rooms/<room_id>/<file_id>
create policy "excalidraw-files: board owner delete" on storage.objects
  for delete to authenticated using (
    bucket_id = 'excalidraw-files'
    and split_part(name, '/', 2) = 'rooms'
    and exists (
      select 1 from public.shared_boards sb
      where sb.room_id = split_part(objects.name, '/', 3)
        and sb.created_by = auth.uid()
    )
  );
