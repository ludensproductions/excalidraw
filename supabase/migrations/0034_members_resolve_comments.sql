-- 0034_members_resolve_comments.sql
-- RD-667 (QA 14-dic): any member of a shared board can resolve or reopen its
-- comments, not only the author and the board owner. Editing stays with the
-- author, and deleting with the author and the owner.

create or replace function public.set_comment_resolved(
  p_comment_id uuid,
  p_shared     boolean,
  p_resolved   boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_shared then
    -- same people who can read and write comments on the shared board
    update public.shared_board_comments c
    set resolved_at = case when p_resolved then now() end,
        resolved_by = case when p_resolved then v_user_id end
    where c.id = p_comment_id
      and exists (
        select 1 from public.shared_boards sb
        where sb.id = c.shared_board_id
          and (
            sb.created_by = v_user_id
            or public.is_shared_board_member(sb.id)
          )
      );
  else
    update public.board_comments c
    set resolved_at = case when p_resolved then now() end,
        resolved_by = case when p_resolved then v_user_id end
    where c.id = p_comment_id
      and (
        c.owner_id = v_user_id
        or exists (
          select 1 from public.boards b
          where b.id = c.board_id and b.owner_id = v_user_id
        )
      );
  end if;

  if not found then
    raise exception 'Only the members of the board can resolve this comment.';
  end if;
end;
$$;

revoke all on function public.set_comment_resolved(uuid, boolean, boolean) from public, anon;
grant execute on function public.set_comment_resolved(uuid, boolean, boolean) to authenticated;

select pg_notify('pgrst', 'reload schema');
