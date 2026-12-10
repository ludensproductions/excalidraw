-- 0029_disable_and_ban_users.sql
-- User management: "disable" and "ban" now do different things.
--   disabled: the account can't sign in and its email is freed, so a new
--             account can be registered with it. profiles.email keeps the
--             original address; auth.users gets a placeholder
--             (<id>@disabled.invalid), which also makes password sign-in fail.
--   banned:   same, plus the email goes to banned_emails: GoTrue refuses the
--             account (banned_until) and no account can be created or moved
--             to that email until an admin reactivates it.
--   active:   restores the original email, unless another account already
--             uses it (never two enabled accounts with the same email: the
--             auth.users unique key plus profiles_active_email_key).
-- Status only changes through set_user_status(), which keeps auth.users,
-- profiles and banned_emails in step.

create table if not exists public.banned_emails (
  email      text primary key,
  banned_by  uuid references auth.users (id) on delete set null,
  banned_at  timestamptz not null default now()
);

alter table public.banned_emails enable row level security;

drop policy if exists "banned_emails: read admin" on public.banned_emails;
create policy "banned_emails: read admin"
  on public.banned_emails for select
  using (public.is_admin());

create or replace function public.blocked_account_email(p_user_id uuid)
returns text
language sql
immutable
as $$
  select p_user_id::text || '@disabled.invalid';
$$;

-- hard guard for sign-up (email or OAuth) and email changes
create or replace function public.reject_banned_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email is not null and exists (
    select 1 from public.banned_emails where email = lower(btrim(new.email))
  ) then
    raise exception 'Email banned';
  end if;
  return new;
end;
$$;

drop trigger if exists auth_users_reject_banned_email on auth.users;
create trigger auth_users_reject_banned_email
  before insert or update of email on auth.users
  for each row execute function public.reject_banned_email();

create or replace function public.is_email_banned(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.banned_emails where email = lower(btrim(p_email))
  );
$$;

revoke all on function public.is_email_banned(text) from public;
grant execute on function public.is_email_banned(text) to anon, authenticated;

-- status changes only through set_user_status (it sets this flag)
create or replace function public.guard_profile_admin_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() = old.id
     and (
       new.role is distinct from old.role
       or new.status is distinct from old.status
     ) then
    raise exception 'You cannot change your own role or status.';
  end if;

  if (
    new.role is distinct from old.role
    or new.status is distinct from old.status
  ) and not public.is_admin() then
    raise exception 'Only administrators can change role or status.';
  end if;

  if new.status is distinct from old.status
     and coalesce(current_setting('app.user_status_change', true), '') <> 'on' then
    raise exception 'Use set_user_status to change status.';
  end if;

  return new;
end;
$$;

create or replace function public.set_user_status(p_user_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_email   text;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can change role or status.';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You cannot change your own role or status.';
  end if;
  if p_status not in ('active', 'disabled', 'banned') then
    raise exception 'Invalid status.';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'User not found.';
  end if;
  v_email := lower(btrim(v_profile.email));

  -- leaving "banned" (to active or disabled) lifts the email ban
  if v_profile.status = 'banned' and p_status <> 'banned' then
    delete from public.banned_emails where email = v_email;
  end if;

  if p_status = 'active' then
    if exists (
      select 1 from auth.users
      where lower(email) = v_email and id <> p_user_id
    ) then
      raise exception 'Email already used by another account';
    end if;
    update auth.users
    set email = v_email, banned_until = null
    where id = p_user_id;
  else
    update auth.users
    set email = public.blocked_account_email(p_user_id),
        banned_until = case when p_status = 'banned' then 'infinity'::timestamptz end
    where id = p_user_id;
    -- sign out every device now instead of when the access token expires
    delete from auth.sessions where user_id = p_user_id;
    if p_status = 'banned' then
      insert into public.banned_emails (email, banned_by)
      values (v_email, auth.uid())
      on conflict (email) do nothing;
    end if;
  end if;

  perform set_config('app.user_status_change', 'on', true);
  update public.profiles set status = p_status where id = p_user_id;
  perform set_config('app.user_status_change', 'off', true);
end;
$$;

revoke all on function public.set_user_status(uuid, text) from public, anon;
grant execute on function public.set_user_status(uuid, text) to authenticated;

-- accounts disabled or banned before this migration: free/ban their emails
insert into public.banned_emails (email)
select lower(btrim(p.email))
from public.profiles p
where p.status = 'banned' and p.email is not null
on conflict (email) do nothing;

update auth.users u
set email = public.blocked_account_email(u.id),
    banned_until = case when p.status = 'banned' then 'infinity'::timestamptz end
from public.profiles p
where p.id = u.id
  and p.status <> 'active'
  and u.email is distinct from public.blocked_account_email(u.id);

-- one email per enabled account; a disabled/banned profile keeps its old
-- email without blocking a new account (0001 made email unique for all)
alter table public.profiles drop constraint if exists profiles_email_key;

create unique index if not exists profiles_active_email_key
  on public.profiles (lower(email))
  where status = 'active';

select pg_notify('pgrst', 'reload schema');
