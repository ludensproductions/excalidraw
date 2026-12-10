-- 0030_my_account_has_password.sql
-- An account created with Discord or Microsoft can set a password with
-- "Forgot my password", but GoTrue keeps app_metadata.providers as the
-- OAuth provider only, so the profile kept saying the password is managed
-- externally (RD-661). The password itself is the source of truth.

create or replace function public.my_account_has_password()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce(
    (select u.encrypted_password is not null and u.encrypted_password <> ''
     from auth.users u
     where u.id = auth.uid()),
    false
  );
$$;

revoke all on function public.my_account_has_password() from public, anon;
grant execute on function public.my_account_has_password() to authenticated;

select pg_notify('pgrst', 'reload schema');
