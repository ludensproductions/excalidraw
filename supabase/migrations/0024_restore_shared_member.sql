-- 0024_restore_shared_member.sql
-- The owner can let a removed member back in (RD-602). Removed people stay in
-- the share dialog as "Sin acceso"; choosing Edición or Solo lectura restores
-- them with that permission, and they join again with the same link.
-- - shared_board_removed_members.username: keeps the name to list them.
-- - owner can read the removed list of their boards.
-- - restore_shared_board_member: owner only.

alter table public.shared_board_removed_members
  add column if not exists username text;

update public.shared_board_removed_members r
set username = p.username
from public.profiles p
where p.id = r.user_id
  and r.username is null;

drop policy if exists "shared_board_removed_members: owner select" on public.shared_board_removed_members;
create policy "shared_board_removed_members: owner select"
  on public.shared_board_removed_members for select
  using (
    exists (
      select 1
      from public.shared_boards sb
      where sb.id = shared_board_removed_members.board_id
        and sb.created_by = auth.uid()
    )
  );

grant select on public.shared_board_removed_members to authenticated;

create or replace function public.remove_shared_board_member(
  p_board_id uuid,
  p_user_id  uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text;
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
    and user_id = p_user_id
  returning username into v_username;

  insert into public.shared_board_removed_members (board_id, user_id, username)
  values (
    p_board_id,
    p_user_id,
    coalesce(
      v_username,
      (select p.username from public.profiles p where p.id = p_user_id)
    )
  )
  on conflict (board_id, user_id) do nothing;
end;
$$;

create or replace function public.restore_shared_board_member(
  p_board_id  uuid,
  p_user_id   uuid,
  p_read_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text;
begin
  if not exists (
    select 1
    from public.shared_boards sb
    where sb.id = p_board_id
      and sb.created_by = auth.uid()
  ) then
    raise exception 'Only the owner can restore members';
  end if;

  delete from public.shared_board_removed_members
  where board_id = p_board_id
    and user_id = p_user_id
  returning username into v_username;

  if not found then
    return;
  end if;

  insert into public.shared_board_members
    (board_id, user_id, username, read_only, read_only_by_owner)
  values (
    p_board_id,
    p_user_id,
    coalesce(v_username, 'Usuario'),
    p_read_only,
    true
  )
  on conflict (board_id, user_id) do update
    set read_only = excluded.read_only,
        read_only_by_owner = true;
end;
$$;

revoke all on function public.remove_shared_board_member(uuid, uuid) from public, anon;
grant execute on function public.remove_shared_board_member(uuid, uuid) to authenticated;
revoke all on function public.restore_shared_board_member(uuid, uuid, boolean) from public, anon;
grant execute on function public.restore_shared_board_member(uuid, uuid, boolean) to authenticated;

select pg_notify('pgrst', 'reload schema');
