-- 0025_view_only_links.sql
-- The view-only link can no longer be turned into an edit link by editing the
-- URL (RD-572). Before, it was the edit link plus ",ro", so removing ",ro"
-- gave edit access.
-- - shared_boards.view_token: the view-only link is now #view=<token>. It
--   doesn't carry the room key; join_shared_board_by_view_token registers the
--   caller as a read-only member and only then returns the room.
-- - shared_board_viewers: who joined through the view link. Joining again
--   with the room key (after leaving, or with an edited URL) keeps them
--   read-only unless the owner gave them edit access in the share dialog.
-- - join_existing_shared_board: read-only is sticky; opening the edit link no
--   longer flips an existing read-only member to editing (the owner does it).
-- Old ",ro" links keep opening as read-only.
-- The collaboration server (excalidraw-room) still doesn't check who sends
-- changes: this is enforced by the app, not by the room itself.

alter table public.shared_boards
  add column if not exists view_token text;

update public.shared_boards
set view_token = replace(gen_random_uuid()::text, '-', '')
where view_token is null;

alter table public.shared_boards
  alter column view_token set default replace(gen_random_uuid()::text, '-', ''),
  alter column view_token set not null;

create unique index if not exists shared_boards_view_token_key
  on public.shared_boards (view_token);

create table if not exists public.shared_board_viewers (
  board_id  uuid not null references public.shared_boards (id) on delete cascade,
  user_id   uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (board_id, user_id)
);

-- only touched by the security definer functions below
alter table public.shared_board_viewers enable row level security;

create or replace function public.is_shared_board_viewer(p_board_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = p_board_id
      and v.user_id = auth.uid()
  );
$$;

-- a view-link member can't insert themselves back as an editor through the API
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
    and (read_only or not public.is_shared_board_viewer(board_id))
  );

create or replace function public.get_shared_board_view_token(
  p_room_id  text,
  p_room_key text
)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select sb.view_token
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key
    and sb.created_by = auth.uid();
$$;

create or replace function public.join_shared_board_by_view_token(
  p_token    text,
  p_username text default 'Usuario'
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_board   public.shared_boards%rowtype;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_board
  from public.shared_boards sb
  where sb.view_token = p_token;

  if not found
     or exists (
       select 1
       from public.closed_shared_rooms csr
       where csr.room_id = v_board.room_id
     )
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board.id
         and r.user_id = v_user_id
     ) then
    return null;
  end if;

  -- the owner and people who already edit keep their access
  if v_board.created_by <> v_user_id
     and not exists (
       select 1
       from public.shared_board_members m
       where m.board_id = v_board.id
         and m.user_id = v_user_id
         and not m.read_only
     ) then
    insert into public.shared_board_viewers (board_id, user_id)
    values (v_board.id, v_user_id)
    on conflict do nothing;

    insert into public.shared_board_members (board_id, user_id, username, read_only)
    values (v_board.id, v_user_id, coalesce(nullif(p_username, ''), 'Usuario'), true)
    on conflict (board_id, user_id) do nothing;
  end if;

  update public.shared_boards
  set updated_at = now()
  where id = v_board.id;

  return json_build_object(
    'roomId', v_board.room_id,
    'roomKey', v_board.room_key
  );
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
  v_user_id   uuid := auth.uid();
  v_board_id  uuid;
  v_is_viewer boolean;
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

  v_is_viewer := exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id
  );

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only or v_is_viewer)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          else shared_board_members.read_only or v_is_viewer
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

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

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (
    v_board_id,
    v_user_id,
    p_username,
    exists (
      select 1
      from public.shared_board_viewers v
      where v.board_id = v_board_id
        and v.user_id = v_user_id
    )
  )
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

revoke all on function public.is_shared_board_viewer(uuid) from public, anon;
grant execute on function public.is_shared_board_viewer(uuid) to authenticated;
revoke all on function public.get_shared_board_view_token(text, text) from public, anon;
grant execute on function public.get_shared_board_view_token(text, text) to authenticated;
revoke all on function public.join_shared_board_by_view_token(text, text) from public, anon;
grant execute on function public.join_shared_board_by_view_token(text, text) to authenticated;

select pg_notify('pgrst', 'reload schema');
