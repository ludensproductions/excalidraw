-- 0023_delete_my_account.sql
-- A user can delete their own account from "Mi perfil" (RD-606).
-- The client first sends a one-time code to the user's email
-- (signInWithOtp, "magic link" template = the deletion code email) and
-- verifies it with GoTrue; that session carries amr method "otp" with its
-- timestamp. Deleting requires that code to be verified in the last 10
-- minutes, so a stolen session token alone can't delete the account, and it
-- works the same for password and Google/Discord accounts.
-- Deleting auth.users cascades to profiles, boards, shared_boards (and their
-- members and comments), memberships and comments. Shared rooms the user
-- owned are marked closed first so their links stop working for everyone.

create or replace function public.delete_my_account()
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

  if not exists (
    select 1
    from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) a
    where a ->> 'method' = 'otp'
      and (a ->> 'timestamp')::bigint > extract(epoch from now()) - 600
  ) then
    raise exception 'Account deletion requires a fresh email code';
  end if;

  insert into public.closed_shared_rooms (room_id, room_key, closed_by)
  select sb.room_id, sb.room_key, v_user_id
  from public.shared_boards sb
  where sb.created_by = v_user_id
  on conflict (room_id) do nothing;

  delete from public.collab_rooms
  where room_id in (
    select sb.room_id
    from public.shared_boards sb
    where sb.created_by = v_user_id
  );

  delete from public.share_links
  where created_by = v_user_id;

  delete from auth.users
  where id = v_user_id;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

select pg_notify('pgrst', 'reload schema');
