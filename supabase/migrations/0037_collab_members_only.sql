-- 0037_collab_members_only.sql
-- 0036 asked for an account, but any account could list, replace or destroy
-- the scenes and images of boards it has nothing to do with (the encryption
-- hides them, it doesn't protect them from being overwritten).
-- - Room scenes and images: read by the owner and the members of the board,
--   written by the owner and the members who aren't read-only.
-- - Images of share links: read by any signed-in user (the server can't tell
--   who has the link), written only by whoever created the link.
-- The storage part is also in docker/volumes/db/excalidraw-db-entrypoint.sh,
-- which sets it up on a new database.

-- Security definer: shared_boards and its members have their own RLS.
create or replace function public.can_access_room(
  p_room_id text,
  p_edit    boolean default false
)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.shared_boards sb
    where sb.room_id = p_room_id
      and (
        sb.created_by = auth.uid()
        or exists (
          select 1
          from public.shared_board_members m
          where m.board_id = sb.id
            and m.user_id = auth.uid()
            and not (p_edit and m.read_only)
        )
      )
  );
$$;

revoke all on function public.can_access_room(text, boolean) from public, anon;
grant execute on function public.can_access_room(text, boolean) to authenticated;

drop policy if exists "collab_rooms: auth read" on public.collab_rooms;
drop policy if exists "collab_rooms: auth write" on public.collab_rooms;
drop policy if exists "collab_rooms: auth update" on public.collab_rooms;
drop policy if exists "collab_rooms: member read" on public.collab_rooms;
drop policy if exists "collab_rooms: editor insert" on public.collab_rooms;
drop policy if exists "collab_rooms: editor update" on public.collab_rooms;

create policy "collab_rooms: member read" on public.collab_rooms
  for select to authenticated using (public.can_access_room(room_id));
create policy "collab_rooms: editor insert" on public.collab_rooms
  for insert to authenticated with check (public.can_access_room(room_id, true));
create policy "collab_rooms: editor update" on public.collab_rooms
  for update to authenticated
  using (public.can_access_room(room_id, true))
  with check (public.can_access_room(room_id, true));

-- files/rooms/<room_id>/<file_id>
-- files/shareLinks/<share_link_id>/<file_id>
drop policy if exists "excalidraw-files: auth read" on storage.objects;
drop policy if exists "excalidraw-files: auth upload" on storage.objects;
drop policy if exists "excalidraw-files: auth update" on storage.objects;
drop policy if exists "excalidraw-files: room member read" on storage.objects;
drop policy if exists "excalidraw-files: room editor upload" on storage.objects;
drop policy if exists "excalidraw-files: room editor update" on storage.objects;
drop policy if exists "excalidraw-files: share link read" on storage.objects;
drop policy if exists "excalidraw-files: share link owner upload" on storage.objects;
drop policy if exists "excalidraw-files: share link owner update" on storage.objects;

create policy "excalidraw-files: room member read" on storage.objects
  for select to authenticated using (
    bucket_id = 'excalidraw-files'
    and name like 'files/rooms/%'
    and public.can_access_room(split_part(name, '/', 3))
  );
create policy "excalidraw-files: room editor upload" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'excalidraw-files'
    and name like 'files/rooms/%'
    and public.can_access_room(split_part(name, '/', 3), true)
  );
create policy "excalidraw-files: room editor update" on storage.objects
  for update to authenticated using (
    bucket_id = 'excalidraw-files'
    and name like 'files/rooms/%'
    and public.can_access_room(split_part(name, '/', 3), true)
  );
create policy "excalidraw-files: share link read" on storage.objects
  for select to authenticated using (
    bucket_id = 'excalidraw-files'
    and name like 'files/shareLinks/%'
  );
create policy "excalidraw-files: share link owner upload" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'excalidraw-files'
    and name like 'files/shareLinks/%'
    and exists (
      select 1 from public.share_links sl
      where sl.id = split_part(objects.name, '/', 3)
        and sl.created_by = auth.uid()
    )
  );
create policy "excalidraw-files: share link owner update" on storage.objects
  for update to authenticated using (
    bucket_id = 'excalidraw-files'
    and name like 'files/shareLinks/%'
    and exists (
      select 1 from public.share_links sl
      where sl.id = split_part(objects.name, '/', 3)
        and sl.created_by = auth.uid()
    )
  );
