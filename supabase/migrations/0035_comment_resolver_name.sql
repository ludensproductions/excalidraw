-- 0035_comment_resolver_name.sql
-- RD-667: the "Resuelto" tag shows who resolved the comment. Profiles can't be
-- read by other users, so the name is kept in the comment, like author_name.
-- A trigger fills it, so it also covers the copies between a board and its
-- session.

alter table public.board_comments
  add column if not exists resolved_by_name text;

alter table public.shared_board_comments
  add column if not exists resolved_by_name text;

create or replace function public.set_comment_resolver_name()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.resolved_at is null then
    new.resolved_by_name = null;
  elsif new.resolved_by is not null then
    new.resolved_by_name = (
      select p.username from public.profiles p where p.id = new.resolved_by
    );
  end if;
  -- still resolved but without resolved_by: that account was deleted, its
  -- name stays
  return new;
end;
$$;

revoke all on function public.set_comment_resolver_name() from public, anon, authenticated;

drop trigger if exists board_comments_resolver_name on public.board_comments;
create trigger board_comments_resolver_name
  before insert or update of resolved_by, resolved_at on public.board_comments
  for each row execute function public.set_comment_resolver_name();

drop trigger if exists shared_board_comments_resolver_name on public.shared_board_comments;
create trigger shared_board_comments_resolver_name
  before insert or update of resolved_by, resolved_at on public.shared_board_comments
  for each row execute function public.set_comment_resolver_name();

-- comments resolved before this migration
update public.board_comments set resolved_by = resolved_by
where resolved_by is not null;
update public.shared_board_comments set resolved_by = resolved_by
where resolved_by is not null;

select pg_notify('pgrst', 'reload schema');
