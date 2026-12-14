-- 0033_resolve_and_moderate_comments.sql
-- RD-667: comments can be marked as resolved, the board owner moderates them
-- (resolve or delete any comment) and what the author edits or deletes in a
-- collaboration stays that way in the next one. Stopping a session only
-- added the comments the board didn't have yet (matched by text), so an
-- edited comment came back twice and a deleted one came back.

alter table public.board_comments
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references auth.users (id) on delete set null;

alter table public.shared_board_comments
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references auth.users (id) on delete set null;

-- the date shown is the last edit of the text: resolving doesn't change it,
-- and the session copies keep the date they bring
create or replace function public.touch_comment_updated_at()
returns trigger language plpgsql as $$
begin
  if (new.body is distinct from old.body
      or new.element_ids is distinct from old.element_ids)
     and new.updated_at is not distinct from old.updated_at then
    new.updated_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists board_comments_touch_updated_at on public.board_comments;
create trigger board_comments_touch_updated_at
  before update on public.board_comments
  for each row execute function public.touch_comment_updated_at();

drop trigger if exists shared_board_comments_touch_updated_at on public.shared_board_comments;
create trigger shared_board_comments_touch_updated_at
  before update on public.shared_board_comments
  for each row execute function public.touch_comment_updated_at();

-- moderation: the board owner deletes any comment (the author already can)
drop policy if exists "board_comments: board owner delete" on public.board_comments;
create policy "board_comments: board owner delete"
  on public.board_comments for delete
  using (
    exists (
      select 1 from public.boards b
      where b.id = board_id and b.owner_id = auth.uid()
    )
  );

drop policy if exists "shared_board_comments: board owner delete" on public.shared_board_comments;
create policy "shared_board_comments: board owner delete"
  on public.shared_board_comments for delete
  using (
    exists (
      select 1 from public.shared_boards sb
      where sb.id = shared_board_id and sb.created_by = auth.uid()
    )
  );

-- resolve / reopen: the author or the board owner, and only these two columns
-- (the owner can't edit someone else's text)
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
    update public.shared_board_comments c
    set resolved_at = case when p_resolved then now() end,
        resolved_by = case when p_resolved then v_user_id end
    where c.id = p_comment_id
      and (
        c.owner_id = v_user_id
        or exists (
          select 1 from public.shared_boards sb
          where sb.id = c.shared_board_id and sb.created_by = v_user_id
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
    raise exception 'Only the author or the owner of the board can resolve this comment.';
  end if;
end;
$$;

revoke all on function public.set_comment_resolved(uuid, boolean, boolean) from public, anon;
grant execute on function public.set_comment_resolved(uuid, boolean, boolean) to authenticated;

-- Stopping a session: the board keeps the comments exactly as the session
-- left them. A comment is the same one in both tables when it has the same
-- author and creation date (the copies keep both).
-- ponytail: a comment of the board that never reached the session (its copy
-- failed when it started) is deleted here too; track a source id per comment
-- if that copy ever fails silently again.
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

  -- deleted in the session
  delete from public.board_comments existing
  where existing.board_id = p_board_id
    and not exists (
      select 1
      from public.shared_board_comments c
      where c.shared_board_id = p_shared_board_id
        and c.owner_id = existing.owner_id
        and c.created_at = existing.created_at
    );

  -- edited or resolved in the session
  update public.board_comments existing
  set author_name = coalesce(nullif(btrim(m.username), ''), c.author_name),
      body        = c.body,
      element_ids = c.element_ids,
      resolved_at = c.resolved_at,
      resolved_by = c.resolved_by,
      updated_at  = c.updated_at
  from public.shared_board_comments c
  left join public.shared_board_members m
    on m.board_id = c.shared_board_id
   and m.user_id = c.owner_id
  where c.shared_board_id = p_shared_board_id
    and existing.board_id = p_board_id
    and existing.owner_id = c.owner_id
    and existing.created_at = c.created_at;

  -- written in the session
  insert into public.board_comments (
    board_id,
    owner_id,
    author_name,
    body,
    element_ids,
    resolved_at,
    resolved_by,
    created_at,
    updated_at
  )
  select
    p_board_id,
    c.owner_id,
    coalesce(nullif(btrim(m.username), ''), c.author_name),
    c.body,
    c.element_ids,
    c.resolved_at,
    c.resolved_by,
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
    );

  get diagnostics v_copied = row_count;
  return v_copied;
end;
$$;

revoke all on function public.copy_shared_board_comments_to_board(uuid, uuid) from public, anon;
grant execute on function public.copy_shared_board_comments_to_board(uuid, uuid) to authenticated;

-- Starting a session: same as 0031, now also with the resolved state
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
    resolved_at,
    resolved_by,
    created_at,
    updated_at
  )
  select
    p_shared_board_id,
    c.owner_id,
    c.author_name,
    c.body,
    c.element_ids,
    c.resolved_at,
    c.resolved_by,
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
    );

  get diagnostics v_copied = row_count;
  return v_copied;
end;
$$;

revoke all on function public.copy_board_comments_to_shared_board(uuid, uuid) from public, anon;
grant execute on function public.copy_board_comments_to_shared_board(uuid, uuid) to authenticated;

select pg_notify('pgrst', 'reload schema');
