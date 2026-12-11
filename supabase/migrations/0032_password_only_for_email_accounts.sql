-- 0032_password_only_for_email_accounts.sql
-- RD-661 (decision 11-dic): accounts that sign in with Discord or Microsoft
-- never use a password, so the profile no longer offers to change it (the
-- app reads app_metadata.providers again and 0030 is no longer used) and
-- "Forgot my password" tells them the option isn't available for them.

drop function if exists public.my_account_has_password();

-- true when the email belongs to an account created with an external
-- provider; false for email accounts (even with Discord linked later) and for
-- unknown emails, which get the usual "if it exists we sent a link" answer
create or replace function public.email_signs_in_with_oauth(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce(
    -- old accounts without providers are email accounts, as in the app
    (select jsonb_typeof(u.raw_app_meta_data -> 'providers') = 'array'
        and jsonb_array_length(u.raw_app_meta_data -> 'providers') > 0
        and not (u.raw_app_meta_data -> 'providers') ? 'email'
     from auth.users u
     where lower(u.email) = lower(btrim(p_email))
     limit 1),
    false
  );
$$;

revoke all on function public.email_signs_in_with_oauth(text) from public;
grant execute on function public.email_signs_in_with_oauth(text) to anon, authenticated;

select pg_notify('pgrst', 'reload schema');
