-- 0022_shared_member_permissions.sql
-- The owner of a shared board can remove members and switch them between
-- editing and view only (RD-602).
-- - shared_board_removed_members: a removed member can't join again with the
--   link (join RPCs and the self-insert policy check it); shared_room_status
--   already answers 'no_access' to non-members, which ends their session.
-- - shared_board_members.read_only_by_owner: a permission set by the owner
--   sticks; joining with the edit link no longer turns it back into editing.
-- The collaboration server (excalidraw-room) doesn't check who connects, so
-- this is enforced by the app, not by the room itself.

create table if not exists public.shared_board_removed_members (
  board_id   uuid not null references public.shared_boards (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  removed_at timestamptz not null default now(),
  primary key (board_id, user_id)
);

alter table public.shared_board_removed_members enable row level security;

alter table public.shared_board_members
  add column if not exists read_only_by_owner boolean not null default false;

drop policy if exists "shared_board_members: self insert" on public.shared_board_members;
create policy "shared_board_members: self insert"
  on public.shared_board_members for insert
  with check (
    auth.uid() = user_id
    and not exists (
      select 1
      from public.shared_board_removed_members r
      where r.board_id = shared_board_members.board_id
        and r.user_id = auth.uid()
    )
  );

create or replace function public.join_shared_board(
  p_room_id  text,
  p_room_key text,
  p_name     text    default 'Tablero compartido',
  p_username text    default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  insert into public.shared_boards (room_id, room_key, name, created_by)
  values (p_room_id, p_room_key, p_name, v_user_id)
  on conflict (room_id) do update
    set updated_at = now()
    where shared_boards.room_key = excluded.room_key;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username)
  values (v_board_id, v_user_id, p_username)
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

create or replace function public.join_existing_shared_board(
  p_room_id   text,
  p_room_key  text,
  p_username  text    default 'Usuario',
  p_read_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          else shared_board_members.read_only and excluded.read_only
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

create or replace function public.set_shared_board_member_read_only(
  p_board_id  uuid,
  p_user_id   uuid,
  p_read_only boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1
    from public.shared_boards sb
    where sb.id = p_board_id
      and sb.created_by = auth.uid()
  ) then
    raise exception 'Only the owner can change permissions';
  end if;

  update public.shared_board_members
  set read_only = p_read_only,
      read_only_by_owner = true
  where board_id = p_board_id
    and user_id = p_user_id;
end;
$$;

create or replace function public.remove_shared_board_member(
  p_board_id uuid,
  p_user_id  uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1
    from public.shared_boards sb
    where sb.id = p_board_id
      and sb.created_by = auth.uid()
  ) then
    raise exception 'Only the owner can remove members';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'The owner cannot remove themselves';
  end if;

  delete from public.shared_board_members
  where board_id = p_board_id
    and user_id = p_user_id;

  insert into public.shared_board_removed_members (board_id, user_id)
  values (p_board_id, p_user_id)
  on conflict do nothing;
end;
$$;

revoke all on function public.set_shared_board_member_read_only(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_shared_board_member_read_only(uuid, uuid, boolean) to authenticated;
revoke all on function public.remove_shared_board_member(uuid, uuid) from public, anon;
grant execute on function public.remove_shared_board_member(uuid, uuid) to authenticated;

select pg_notify('pgrst', 'reload schema');
