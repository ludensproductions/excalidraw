-- 0026_keep_shared_comments_on_stop.sql
-- Stopping a live collaboration deletes the shared board, and its comments
-- went with it (RD-588). Before closing it, the app copies them into the
-- board the caller keeps. Each comment keeps its author: board_comments only
-- lets people insert their own comments, so the copy runs here.
-- Comments that are already there (copied into the room when it started,
-- RD-646) aren't copied twice.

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
    c.author_name,
    c.body,
    c.element_ids,
    c.created_at,
    c.updated_at
  from public.shared_board_comments c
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
