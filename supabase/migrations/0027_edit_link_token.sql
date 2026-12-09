-- 0027_edit_link_token.sql
-- RD-658: someone who opened the view-only link first stayed read-only after
-- opening the edit link, because read-only is sticky for view-link members
-- (0025, RD-572). It has to stay sticky for the bare room link: whoever
-- opens the view link gets the room key, so they could build that link
-- themselves. The edit link now also carries a secret only the owner gets
-- (#room=<id>,<key>,edit=<token>); opening it turns a view-link member into
-- an editor. A permission the owner set in the share dialog still wins
-- (RD-602). Old edit links without the token keep working as before.

-- kept apart from shared_boards, which every member can read
create table if not exists public.shared_board_edit_tokens (
  board_id uuid primary key references public.shared_boards (id) on delete cascade,
  token    text not null unique
             default replace(gen_random_uuid()::text, '-', '')
);

-- only touched by the security definer functions below
alter table public.shared_board_edit_tokens enable row level security;

insert into public.shared_board_edit_tokens (board_id)
select sb.id
from public.shared_boards sb
on conflict (board_id) do nothing;

create or replace function public.get_shared_board_edit_token(
  p_room_id  text,
  p_room_key text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_board_id uuid;
  v_token    text;
begin
  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key
    and sb.created_by = auth.uid();

  if v_board_id is null then
    return null;
  end if;

  -- boards published after this migration get their token here
  insert into public.shared_board_edit_tokens (board_id)
  values (v_board_id)
  on conflict (board_id) do nothing;

  select t.token into v_token
  from public.shared_board_edit_tokens t
  where t.board_id = v_board_id;

  return v_token;
end;
$$;

drop function if exists public.join_existing_shared_board(text, text, text, boolean);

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
  v_user_id    uuid := auth.uid();
  v_board_id   uuid;
  v_is_viewer  boolean;
  v_edit_link  boolean;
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

  v_edit_link := not p_read_only
    and p_edit_token is not null
    and exists (
      select 1
      from public.shared_board_edit_tokens t
      where t.board_id = v_board_id
        and t.token = p_edit_token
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

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only or v_is_viewer)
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

revoke all on function public.get_shared_board_edit_token(text, text) from public, anon;
grant execute on function public.get_shared_board_edit_token(text, text) to authenticated;
revoke all on function public.join_existing_shared_board(text, text, text, boolean, text) from public, anon;
grant execute on function public.join_existing_shared_board(text, text, text, boolean, text) to authenticated;

select pg_notify('pgrst', 'reload schema');
