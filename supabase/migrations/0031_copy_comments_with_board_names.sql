-- 0031_copy_comments_with_board_names.sql
-- In a live collaboration the comments show each person's name on the board
-- ("Tu nombre"), but stopping it copied the name the comment was written
-- with, so someone who renamed showed up under two names (RD-588). The copy
-- now takes the name the person has on the board when it closes.

create or replace function public.copy_shared_board_comments_to_board(
  p_shared_board_id uuid,
  p_board_id        uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_copied  integer;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if not exists (
    select 1
    from public.boards b
    where b.id = p_board_id
      and b.owner_id = v_user_id
  ) then
    raise exception 'Only the owner of the board can copy comments into it.';
  end if;

  if not exists (
    select 1
    from public.shared_boards sb
    where sb.id = p_shared_board_id
      and (
        sb.created_by = v_user_id
        or public.is_shared_board_member(sb.id)
      )
  ) then
    raise exception 'Only members of the shared board can copy its comments.';
  end if;

  insert into public.board_comments (
    board_id,
    owner_id,
    author_name,
    body,
    element_ids,
    created_at,
    updated_at
  )
  select
    p_board_id,
    c.owner_id,
    coalesce(nullif(btrim(m.username), ''), c.author_name),
    c.body,
    c.element_ids,
    c.created_at,
    c.updated_at
  from public.shared_board_comments c
  left join public.shared_board_members m
    on m.board_id = c.shared_board_id
   and m.user_id = c.owner_id
  where c.shared_board_id = p_shared_board_id
    and not exists (
      select 1
      from public.board_comments existing
      where existing.board_id = p_board_id
        and existing.owner_id = c.owner_id
        and existing.created_at = c.created_at
        and existing.body = c.body
    );

  get diagnostics v_copied = row_count;
  return v_copied;
end;
$$;

revoke all on function public.copy_shared_board_comments_to_board(uuid, uuid) from public, anon;
grant execute on function public.copy_shared_board_comments_to_board(uuid, uuid) to authenticated;

select pg_notify('pgrst', 'reload schema');

-- Starting a collaboration copies the board's comments into the room
-- (RD-646), but it was a plain insert: shared_board_comments only lets people
-- insert their own, so a board with someone else's comments (copied back
-- from an earlier collaboration) failed whole and the room showed none
-- (RD-588, 7-dic). The copy runs here, for the owner of both boards.

create or replace function public.copy_board_comments_to_shared_board(
  p_board_id        uuid,
  p_shared_board_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_copied  integer;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if not exists (
    select 1
    from public.boards b
    where b.id = p_board_id
      and b.owner_id = v_user_id
  ) then
    raise exception 'Only the owner of the board can copy its comments.';
  end if;

  if not exists (
    select 1
    from public.shared_boards sb
    where sb.id = p_shared_board_id
      and sb.created_by = v_user_id
  ) then
    raise exception 'Only the owner of the shared board can copy comments into it.';
  end if;

  insert into public.shared_board_comments (
    shared_board_id,
    owner_id,
    author_name,
    body,
    element_ids,
    created_at,
    updated_at
  )
  select
    p_shared_board_id,
    c.owner_id,
    c.author_name,
    c.body,
    c.element_ids,
    c.created_at,
    c.updated_at
  from public.board_comments c
  where c.board_id = p_board_id
    and not exists (
      select 1
      from public.shared_board_comments existing
      where existing.shared_board_id = p_shared_board_id
        and existing.owner_id = c.owner_id
        and existing.created_at = c.created_at
        and existing.body = c.body
    );

  get diagnostics v_copied = row_count;
  return v_copied;
end;
$$;

revoke all on function public.copy_board_comments_to_shared_board(uuid, uuid) from public, anon;
grant execute on function public.copy_board_comments_to_shared_board(uuid, uuid) to authenticated;

select pg_notify('pgrst', 'reload schema');
