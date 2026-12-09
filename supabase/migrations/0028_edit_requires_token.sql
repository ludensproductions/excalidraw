-- 0028_edit_requires_token.sql
-- RD-572 (QA, 9-dic): view-only links made before 0025 are the edit link
-- plus ",ro", so removing ",ro" still gave edit access. Now only the owner's
-- edit link with its token (#room=<id>,<key>,edit=<token>, 0027) makes a new
-- person an editor; the bare room link opens read-only. People who already
-- edit keep editing, and the owner can still change anyone's access in the
-- share dialog (RD-602).

create or replace function public.join_existing_shared_board(
  p_room_id    text,
  p_room_key   text,
  p_username   text    default 'Usuario',
  p_read_only  boolean default false,
  p_edit_token text    default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id   uuid := auth.uid();
  v_board_id  uuid;
  v_owner_id  uuid;
  v_is_viewer boolean;
  v_edit_link boolean;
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

  select sb.id, sb.created_by into v_board_id, v_owner_id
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

  v_edit_link := not p_read_only
    and (
      v_owner_id = v_user_id
      or (
        p_edit_token is not null
        and exists (
          select 1
          from public.shared_board_edit_tokens t
          where t.board_id = v_board_id
            and t.token = p_edit_token
        )
      )
    );

  -- the edit link (with its token) lifts the read-only of the view link
  if v_edit_link then
    delete from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id;
  end if;

  v_is_viewer := exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id
  );

  -- someone new only edits with the edit link's token
  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, not v_edit_link or v_is_viewer)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          when v_edit_link
            then false
          else shared_board_members.read_only or v_is_viewer
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

-- creating a room is for its owner; someone else calling this with the room
-- key (to skip join_existing_shared_board) joins read-only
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
  v_owner_id uuid;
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

  select sb.id, sb.created_by into v_board_id, v_owner_id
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
  values (v_board_id, v_user_id, p_username, v_owner_id <> v_user_id)
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

-- nobody but the owner can add themselves as an editor through the API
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
    and (
      read_only
      or exists (
        select 1
        from public.shared_boards sb
        where sb.id = shared_board_members.board_id
          and sb.created_by = auth.uid()
      )
    )
  );

select pg_notify('pgrst', 'reload schema');
