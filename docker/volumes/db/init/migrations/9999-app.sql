-- =====================================================================
-- Excalidraw App Migrations (combined from supabase/migrations/)
-- Runs after Supabase base schema is initialized.
-- =====================================================================

-- 0001_init.sql
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  username    text not null,
  email       text unique not null,
  created_at  timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles: read own" on public.profiles for select using (auth.uid() = id);
create policy "profiles: insert own" on public.profiles for insert with check (auth.uid() = id);
create policy "profiles: update own" on public.profiles for update using (auth.uid() = id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, username, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1)),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create table if not exists public.boards (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users (id) on delete cascade,
  name        text not null,
  elements    jsonb not null default '[]'::jsonb,
  app_state   jsonb not null default '{}'::jsonb,
  files       jsonb not null default '{}'::jsonb,
  thumbnail   text,
  collab_link text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists boards_owner_updated_idx on public.boards (owner_id, updated_at desc);

alter table public.boards enable row level security;

create policy "boards: owner select" on public.boards for select using (auth.uid() = owner_id);
create policy "boards: owner insert" on public.boards for insert with check (auth.uid() = owner_id);
create policy "boards: owner update" on public.boards for update using (auth.uid() = owner_id);
create policy "boards: owner delete" on public.boards for delete using (auth.uid() = owner_id);

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists boards_touch_updated_at on public.boards;
create trigger boards_touch_updated_at
  before update on public.boards
  for each row execute function public.touch_updated_at();

create table if not exists public.share_links (
  id           text primary key,
  payload      text not null,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now()
);

alter table public.share_links enable row level security;

create policy "share_links: public read" on public.share_links for select using (true);
create policy "share_links: auth insert" on public.share_links for insert with check (auth.uid() is not null);
create policy "share_links: owner delete" on public.share_links for delete using (auth.uid() = created_by);

create table if not exists public.collab_rooms (
  room_id        text primary key,
  scene_version  integer not null default 0,
  iv             text not null,
  ciphertext     text not null,
  updated_at     timestamptz not null default now()
);

alter table public.collab_rooms enable row level security;

create policy "collab_rooms: public read" on public.collab_rooms for select using (true);
create policy "collab_rooms: public write" on public.collab_rooms for insert with check (true);
create policy "collab_rooms: public update" on public.collab_rooms for update using (true);

-- 0002_shared_boards.sql
create table if not exists public.shared_boards (
  id          uuid primary key default gen_random_uuid(),
  room_id     text not null unique,
  room_key    text not null,
  name        text not null default 'Tablero compartido',
  created_by  uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists shared_boards_created_by_idx on public.shared_boards (created_by);

create table if not exists public.shared_board_members (
  board_id   uuid not null references public.shared_boards (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  username   text not null default 'Usuario',
  joined_at  timestamptz not null default now(),
  primary key (board_id, user_id)
);

create index if not exists shared_board_members_user_idx on public.shared_board_members (user_id);

drop function if exists public.is_shared_board_member(uuid) cascade;
create or replace function public.is_shared_board_member(p_board_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.shared_board_members
    where board_id = p_board_id and user_id = auth.uid()
  );
$$;

alter table public.shared_boards enable row level security;

create policy "shared_boards: member read"
  on public.shared_boards for select
  using (auth.uid() = created_by or public.is_shared_board_member(id));

create policy "shared_boards: auth insert"
  on public.shared_boards for insert
  with check (auth.uid() = created_by);

create policy "shared_boards: creator update"
  on public.shared_boards for update
  using (auth.uid() = created_by);

create policy "shared_boards: creator delete"
  on public.shared_boards for delete
  using (auth.uid() = created_by);

alter table public.shared_board_members enable row level security;

create policy "shared_board_members: read"
  on public.shared_board_members for select
  using (user_id = auth.uid() or public.is_shared_board_member(board_id));

create policy "shared_board_members: self insert"
  on public.shared_board_members for insert
  with check (auth.uid() = user_id);

create policy "shared_board_members: self delete"
  on public.shared_board_members for delete
  using (auth.uid() = user_id);

drop function if exists public.join_shared_board(text, text, text, text) cascade;
create or replace function public.join_shared_board(
  p_room_id  text,
  p_room_key text,
  p_name     text default 'Tablero compartido',
  p_username text default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.shared_boards (room_id, room_key, name, created_by)
  values (p_room_id, p_room_key, p_name, v_user_id)
  on conflict (room_id) do update set updated_at = now();

  select sb.id into v_board_id
  from public.shared_boards sb where sb.room_id = p_room_id;

  insert into public.shared_board_members (board_id, user_id, username)
  values (v_board_id, v_user_id, p_username)
  on conflict (board_id, user_id) do update set username = excluded.username;

  update public.shared_boards set updated_at = now() where id = v_board_id;
end;
$$;

-- 0003_join_existing_shared_board.sql
drop function if exists public.join_existing_shared_board(text, text, text) cascade;
create or replace function public.join_existing_shared_board(
  p_room_id  text,
  p_room_key text,
  p_username text default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id and sb.room_key = p_room_key;

  if v_board_id is null then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username)
  values (v_board_id, v_user_id, p_username)
  on conflict (board_id, user_id) do update set username = excluded.username;

  update public.shared_boards set updated_at = now() where id = v_board_id;
end;
$$;

-- 0004_collab_storage.sql
-- Bucket and policies are created in init-scripts/99-buckets.sql

-- 0005_readonly_member.sql
alter table public.shared_board_members
  add column if not exists read_only boolean not null default false;

drop function if exists public.join_existing_shared_board(text, text, text) cascade;
create or replace function public.join_existing_shared_board(
  p_room_id   text,
  p_room_key  text,
  p_username  text default 'Usuario',
  p_read_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id and sb.room_key = p_room_key;

  if v_board_id is null then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only)
  on conflict (board_id, user_id) do update
    set username = excluded.username,
        read_only = (shared_board_members.read_only and excluded.read_only);

  update public.shared_boards set updated_at = now() where id = v_board_id;
end;
$$;

-- 0006_board_comments.sql
create table if not exists public.board_comments (
  id          uuid primary key default gen_random_uuid(),
  board_id    uuid not null references public.boards (id) on delete cascade,
  owner_id    uuid not null references auth.users (id) on delete cascade,
  author_name text not null default 'Usuario',
  body        text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists board_comments_board_created_idx on public.board_comments (board_id, created_at asc);
create index if not exists board_comments_owner_idx on public.board_comments (owner_id);

alter table public.board_comments enable row level security;

create policy "board_comments: board owner read" on public.board_comments for select
  using (exists (select 1 from public.boards b where b.id = board_id and b.owner_id = auth.uid()));

create policy "board_comments: board owner insert" on public.board_comments for insert
  with check (auth.uid() = owner_id and exists (select 1 from public.boards b where b.id = board_id and b.owner_id = auth.uid()));

create policy "board_comments: author update" on public.board_comments for update
  using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

create policy "board_comments: author delete" on public.board_comments for delete
  using (auth.uid() = owner_id);

drop trigger if exists board_comments_touch_updated_at on public.board_comments;
create trigger board_comments_touch_updated_at
  before update on public.board_comments
  for each row execute function public.touch_updated_at();

-- 0007_shared_board_comments.sql
create table if not exists public.shared_board_comments (
  id              uuid primary key default gen_random_uuid(),
  shared_board_id uuid not null references public.shared_boards (id) on delete cascade,
  owner_id        uuid not null references auth.users (id) on delete cascade,
  author_name     text not null default 'Usuario',
  body            text not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists shared_board_comments_board_created_idx on public.shared_board_comments (shared_board_id, created_at asc);
create index if not exists shared_board_comments_owner_idx on public.shared_board_comments (owner_id);

alter table public.shared_board_comments enable row level security;

create policy "shared_board_comments: member read" on public.shared_board_comments for select
  using (
    exists (
      select 1
      from public.shared_boards sb
      where sb.id = shared_board_id
        and (sb.created_by = auth.uid() or public.is_shared_board_member(sb.id))
    )
  );

create policy "shared_board_comments: member insert" on public.shared_board_comments for insert
  with check (
    auth.uid() = owner_id
    and exists (
      select 1
      from public.shared_boards sb
      where sb.id = shared_board_id
        and (sb.created_by = auth.uid() or public.is_shared_board_member(sb.id))
    )
  );

create policy "shared_board_comments: author update" on public.shared_board_comments for update
  using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

create policy "shared_board_comments: author delete" on public.shared_board_comments for delete
  using (auth.uid() = owner_id);

drop trigger if exists shared_board_comments_touch_updated_at on public.shared_board_comments;
create trigger shared_board_comments_touch_updated_at
  before update on public.shared_board_comments
  for each row execute function public.touch_updated_at();


-- 0008_user_management.sql
-- User roles and account status for in-app user management.

alter table public.profiles
  add column if not exists role text default 'user';

alter table public.profiles
  add column if not exists status text default 'active';

alter table public.profiles
  add column if not exists updated_at timestamptz default now();

update public.profiles
set
  role = coalesce(role, 'user'),
  status = coalesce(status, 'active'),
  updated_at = coalesce(updated_at, created_at, now());

alter table public.profiles
  alter column role set default 'user',
  alter column role set not null,
  alter column status set default 'active',
  alter column status set not null,
  alter column updated_at set default now(),
  alter column updated_at set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'profiles_role_check'
  ) then
    alter table public.profiles
      add constraint profiles_role_check
      check (role in ('admin', 'user'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'profiles_status_check'
  ) then
    alter table public.profiles
      add constraint profiles_status_check
      check (status in ('active', 'disabled', 'banned'));
  end if;
end;
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select role = 'admin'
      from public.profiles
      where id = auth.uid()
    ),
    false
  );
$$;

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

  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

drop trigger if exists profiles_guard_admin_fields on public.profiles;
create trigger profiles_guard_admin_fields
  before update on public.profiles
  for each row execute function public.guard_profile_admin_fields();

drop policy if exists "profiles: read admin" on public.profiles;
create policy "profiles: read admin"
  on public.profiles for select
  using (public.is_admin());

drop policy if exists "profiles: update admin" on public.profiles;
create policy "profiles: update admin"
  on public.profiles for update
  using (public.is_admin())
  with check (public.is_admin());


-- 0009_promote_default_admin.sql
update public.profiles
set role = 'admin'
where lower(email) = 'admin@admin.com';

-- 0010_allow_duplicate_profile_usernames.sql
alter table public.profiles
  drop constraint if exists profiles_username_key;

-- 0011_close_shared_board_rooms.sql
create table if not exists public.closed_shared_rooms (
  room_id   text primary key,
  room_key  text not null,
  closed_by uuid references auth.users (id) on delete set null,
  closed_at timestamptz not null default now()
);

alter table public.closed_shared_rooms enable row level security;

drop function if exists public.join_shared_board(text, text, text, text) cascade;
create or replace function public.join_shared_board(
  p_room_id  text,
  p_room_key text,
  p_name     text default 'Tablero compartido',
  p_username text default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  insert into public.shared_boards (room_id, room_key, name, created_by)
  values (p_room_id, p_room_key, p_name, v_user_id)
  on conflict (room_id) do update
    set updated_at = now()
    where shared_boards.room_key = excluded.room_key;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username)
  values (v_board_id, v_user_id, p_username)
  on conflict (board_id, user_id) do update set username = excluded.username;

  update public.shared_boards set updated_at = now() where id = v_board_id;
end;
$$;

drop function if exists public.join_existing_shared_board(text, text, text) cascade;
drop function if exists public.join_existing_shared_board(text, text, text, boolean) cascade;
create or replace function public.join_existing_shared_board(
  p_room_id   text,
  p_room_key  text,
  p_username  text default 'Usuario',
  p_read_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id and sb.room_key = p_room_key;

  if v_board_id is null then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only)
  on conflict (board_id, user_id) do update
    set username = excluded.username,
        read_only = (shared_board_members.read_only and excluded.read_only);

  update public.shared_boards set updated_at = now() where id = v_board_id;
end;
$$;

drop function if exists public.close_shared_board(text, text) cascade;
create or replace function public.close_shared_board(
  p_room_id  text,
  p_room_key text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id    uuid := auth.uid();
  v_board_id   uuid;
  v_created_by uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select sb.id, sb.created_by
  into v_board_id, v_created_by
  from public.shared_boards sb
  where sb.room_id = p_room_id and sb.room_key = p_room_key;

  if v_board_id is null then
    return;
  end if;

  if v_created_by <> v_user_id then
    raise exception 'Only the owner can close this shared board.';
  end if;

  insert into public.closed_shared_rooms (room_id, room_key, closed_by)
  values (p_room_id, p_room_key, v_user_id)
  on conflict (room_id) do update
    set room_key = excluded.room_key,
        closed_by = excluded.closed_by,
        closed_at = now();

  delete from public.shared_boards where id = v_board_id;
  delete from public.collab_rooms where room_id = p_room_id;
end;
$$;

-- 0012_is_email_registered.sql
create or replace function public.is_email_registered(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from auth.users
    where lower(email) = lower(btrim(p_email))
  );
$$;

revoke all on function public.is_email_registered(text) from public;
grant execute on function public.is_email_registered(text) to anon, authenticated;

-- 0014_update_shared_board_member_username.sql
drop function if exists public.update_shared_board_member_username(text, text, text) cascade;
create or replace function public.update_shared_board_member_username(
  p_room_id  text,
  p_room_key text,
  p_username text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id    uuid := auth.uid();
  v_board_id   uuid;
  v_created_by uuid;
  v_is_member  boolean;
  v_username   text := coalesce(nullif(btrim(p_username), ''), 'Usuario');
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select sb.id, sb.created_by
  into v_board_id, v_created_by
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null then
    raise exception 'Shared board not found';
  end if;

  select exists (
    select 1
    from public.shared_board_members sbm
    where sbm.board_id = v_board_id
      and sbm.user_id = v_user_id
  ) into v_is_member;

  if not v_is_member and v_created_by <> v_user_id then
    raise exception 'Not a member of this shared board';
  end if;

  insert into public.shared_board_members (board_id, user_id, username)
  values (v_board_id, v_user_id, v_username)
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

revoke all on function public.update_shared_board_member_username(text, text, text) from public;
grant execute on function public.update_shared_board_member_username(text, text, text) to authenticated;

-- 0015_public_api_grants.sql
-- Allow PostgREST roles to reach public objects; RLS policies still decide rows.
grant usage on schema public to anon, authenticated, service_role;

grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all routines in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;

alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;

alter default privileges in schema public
  grant all on routines to anon, authenticated, service_role;

alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;

-- 0016_unique_profile_usernames.sql
create unique index if not exists profiles_username_lower_key
  on public.profiles (lower(btrim(username)));

create or replace function public.is_username_registered(p_username text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where lower(btrim(username)) = lower(btrim(p_username))
  );
$$;

revoke all on function public.is_username_registered(text) from public;
grant execute on function public.is_username_registered(text) to anon, authenticated;

-- 0017_oauth_profile_usernames.sql
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_base     text;
  v_username text;
begin
  v_base := left(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'username'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), ''),
      split_part(new.email, '@', 1)
    ),
    40
  );
  v_username := v_base;

  if exists (
    select 1
    from public.profiles
    where lower(btrim(username)) = lower(btrim(v_username))
  ) then
    v_username := v_base || '-' || left(replace(new.id::text, '-', ''), 6);
  end if;

  insert into public.profiles (id, username, email)
  values (new.id, v_username, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- 0018_shared_room_status.sql
drop function if exists public.shared_room_status(text, text) cascade;
create or replace function public.shared_room_status(
  p_room_id  text,
  p_room_key text
)
returns text
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_user_id    uuid := auth.uid();
  v_board_id   uuid;
  v_created_by uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select sb.id, sb.created_by
  into v_board_id, v_created_by
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null then
    return 'closed';
  end if;

  if v_created_by = v_user_id
     or exists (
       select 1
       from public.shared_board_members m
       where m.board_id = v_board_id
         and m.user_id = v_user_id
     ) then
    return 'active';
  end if;

  return 'no_access';
end;
$$;

revoke all on function public.shared_room_status(text, text) from public;
grant execute on function public.shared_room_status(text, text) to authenticated;

-- 0019_profile_avatar.sql
-- Profile photo, stored as a small raster data URL (the client resizes it).
-- Kept in the row, like board thumbnails, so the existing "update own" policy
-- protects it; the excalidraw-files bucket is publicly writable.

alter table public.profiles
  add column if not exists avatar text;

alter table public.profiles
  drop constraint if exists profiles_avatar_check;

alter table public.profiles
  add constraint profiles_avatar_check check (
    avatar is null
    or (
      length(avatar) <= 100000
      and avatar ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$'
    )
  );

select pg_notify('pgrst', 'reload schema');

-- 0020_shared_member_avatars.sql
-- Profile photos of the people the caller shares a board with. Profiles are
-- only readable by their owner (and admins); this exposes just the photo.
-- The ids come from other clients, hence text: a malformed one must not make
-- the whole request fail.

create or replace function public.shared_member_avatars(p_user_ids text[])
returns table (user_id uuid, avatar text)
language sql
stable
security definer
set search_path = public
as $$
  select distinct p.id, p.avatar
  from public.shared_board_members me
  join public.shared_board_members other on other.board_id = me.board_id
  join public.profiles p on p.id = other.user_id
  where me.user_id = auth.uid()
    and other.user_id::text = any (p_user_ids)
    and p.avatar is not null;
$$;

revoke all on function public.shared_member_avatars(text[]) from public, anon;
grant execute on function public.shared_member_avatars(text[]) to authenticated;

select pg_notify('pgrst', 'reload schema');

-- 0021_comment_element_refs.sql
-- A comment can point at elements of the board (RD-601): the ids of the
-- elements that were selected when it was written. Clicking the reference
-- scrolls the board to them; ids of deleted elements are just ignored.

alter table public.board_comments
  add column if not exists element_ids text[] not null default '{}';

alter table public.shared_board_comments
  add column if not exists element_ids text[] not null default '{}';

select pg_notify('pgrst', 'reload schema');

-- 0022_shared_member_permissions.sql
-- The owner of a shared board can remove members and switch them between
-- editing and view only (RD-602).
-- - shared_board_removed_members: a removed member can't join again with the
--   link (join RPCs and the self-insert policy check it); shared_room_status
--   already answers 'no_access' to non-members, which ends their session.
-- - shared_board_members.read_only_by_owner: a permission set by the owner
--   sticks; joining with the edit link no longer turns it back into editing.
-- The collaboration server (excalidraw-room) doesn't check who connects, so
-- this is enforced by the app, not by the room itself.

create table if not exists public.shared_board_removed_members (
  board_id   uuid not null references public.shared_boards (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  removed_at timestamptz not null default now(),
  primary key (board_id, user_id)
);

alter table public.shared_board_removed_members enable row level security;

alter table public.shared_board_members
  add column if not exists read_only_by_owner boolean not null default false;

drop policy if exists "shared_board_members: self insert" on public.shared_board_members;
create policy "shared_board_members: self insert"
  on public.shared_board_members for insert
  with check (
    auth.uid() = user_id
    and not exists (
      select 1
      from public.shared_board_removed_members r
      where r.board_id = shared_board_members.board_id
        and r.user_id = auth.uid()
    )
  );

create or replace function public.join_shared_board(
  p_room_id  text,
  p_room_key text,
  p_name     text    default 'Tablero compartido',
  p_username text    default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  insert into public.shared_boards (room_id, room_key, name, created_by)
  values (p_room_id, p_room_key, p_name, v_user_id)
  on conflict (room_id) do update
    set updated_at = now()
    where shared_boards.room_key = excluded.room_key;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username)
  values (v_board_id, v_user_id, p_username)
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

create or replace function public.join_existing_shared_board(
  p_room_id   text,
  p_room_key  text,
  p_username  text    default 'Usuario',
  p_read_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          else shared_board_members.read_only and excluded.read_only
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

create or replace function public.set_shared_board_member_read_only(
  p_board_id  uuid,
  p_user_id   uuid,
  p_read_only boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1
    from public.shared_boards sb
    where sb.id = p_board_id
      and sb.created_by = auth.uid()
  ) then
    raise exception 'Only the owner can change permissions';
  end if;

  update public.shared_board_members
  set read_only = p_read_only,
      read_only_by_owner = true
  where board_id = p_board_id
    and user_id = p_user_id;
end;
$$;

create or replace function public.remove_shared_board_member(
  p_board_id uuid,
  p_user_id  uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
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
    and user_id = p_user_id;

  insert into public.shared_board_removed_members (board_id, user_id)
  values (p_board_id, p_user_id)
  on conflict do nothing;
end;
$$;

revoke all on function public.set_shared_board_member_read_only(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_shared_board_member_read_only(uuid, uuid, boolean) to authenticated;
revoke all on function public.remove_shared_board_member(uuid, uuid) from public, anon;
grant execute on function public.remove_shared_board_member(uuid, uuid) to authenticated;

select pg_notify('pgrst', 'reload schema');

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

-- 0025_view_only_links.sql
-- The view-only link can no longer be turned into an edit link by editing the
-- URL (RD-572). Before, it was the edit link plus ",ro", so removing ",ro"
-- gave edit access.
-- - shared_boards.view_token: the view-only link is now #view=<token>. It
--   doesn't carry the room key; join_shared_board_by_view_token registers the
--   caller as a read-only member and only then returns the room.
-- - shared_board_viewers: who joined through the view link. Joining again
--   with the room key (after leaving, or with an edited URL) keeps them
--   read-only unless the owner gave them edit access in the share dialog.
-- - join_existing_shared_board: read-only is sticky; opening the edit link no
--   longer flips an existing read-only member to editing (the owner does it).
-- Old ",ro" links keep opening as read-only.
-- The collaboration server (excalidraw-room) still doesn't check who sends
-- changes: this is enforced by the app, not by the room itself.

alter table public.shared_boards
  add column if not exists view_token text;

update public.shared_boards
set view_token = replace(gen_random_uuid()::text, '-', '')
where view_token is null;

alter table public.shared_boards
  alter column view_token set default replace(gen_random_uuid()::text, '-', ''),
  alter column view_token set not null;

create unique index if not exists shared_boards_view_token_key
  on public.shared_boards (view_token);

create table if not exists public.shared_board_viewers (
  board_id  uuid not null references public.shared_boards (id) on delete cascade,
  user_id   uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (board_id, user_id)
);

-- only touched by the security definer functions below
alter table public.shared_board_viewers enable row level security;

create or replace function public.is_shared_board_viewer(p_board_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = p_board_id
      and v.user_id = auth.uid()
  );
$$;

-- a view-link member can't insert themselves back as an editor through the API
drop policy if exists "shared_board_members: self insert" on public.shared_board_members;
create policy "shared_board_members: self insert"
  on public.shared_board_members for insert
  with check (
    auth.uid() = user_id
    and not exists (
      select 1
      from public.shared_board_removed_members r
      where r.board_id = shared_board_members.board_id
        and r.user_id = auth.uid()
    )
    and (read_only or not public.is_shared_board_viewer(board_id))
  );

create or replace function public.get_shared_board_view_token(
  p_room_id  text,
  p_room_key text
)
returns text
language sql
security definer
stable
set search_path = public
as $$
  select sb.view_token
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key
    and sb.created_by = auth.uid();
$$;

create or replace function public.join_shared_board_by_view_token(
  p_token    text,
  p_username text default 'Usuario'
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_board   public.shared_boards%rowtype;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_board
  from public.shared_boards sb
  where sb.view_token = p_token;

  if not found
     or exists (
       select 1
       from public.closed_shared_rooms csr
       where csr.room_id = v_board.room_id
     )
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board.id
         and r.user_id = v_user_id
     ) then
    return null;
  end if;

  -- the owner and people who already edit keep their access
  if v_board.created_by <> v_user_id
     and not exists (
       select 1
       from public.shared_board_members m
       where m.board_id = v_board.id
         and m.user_id = v_user_id
         and not m.read_only
     ) then
    insert into public.shared_board_viewers (board_id, user_id)
    values (v_board.id, v_user_id)
    on conflict do nothing;

    insert into public.shared_board_members (board_id, user_id, username, read_only)
    values (v_board.id, v_user_id, coalesce(nullif(p_username, ''), 'Usuario'), true)
    on conflict (board_id, user_id) do nothing;
  end if;

  update public.shared_boards
  set updated_at = now()
  where id = v_board.id;

  return json_build_object(
    'roomId', v_board.room_id,
    'roomKey', v_board.room_key
  );
end;
$$;

create or replace function public.join_existing_shared_board(
  p_room_id   text,
  p_room_key  text,
  p_username  text    default 'Usuario',
  p_read_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id   uuid := auth.uid();
  v_board_id  uuid;
  v_is_viewer boolean;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  v_is_viewer := exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id
  );

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only or v_is_viewer)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          else shared_board_members.read_only or v_is_viewer
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

create or replace function public.join_shared_board(
  p_room_id  text,
  p_room_key text,
  p_name     text    default 'Tablero compartido',
  p_username text    default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  insert into public.shared_boards (room_id, room_key, name, created_by)
  values (p_room_id, p_room_key, p_name, v_user_id)
  on conflict (room_id) do update
    set updated_at = now()
    where shared_boards.room_key = excluded.room_key;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (
    v_board_id,
    v_user_id,
    p_username,
    exists (
      select 1
      from public.shared_board_viewers v
      where v.board_id = v_board_id
        and v.user_id = v_user_id
    )
  )
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

revoke all on function public.is_shared_board_viewer(uuid) from public, anon;
grant execute on function public.is_shared_board_viewer(uuid) to authenticated;
revoke all on function public.get_shared_board_view_token(text, text) from public, anon;
grant execute on function public.get_shared_board_view_token(text, text) to authenticated;
revoke all on function public.join_shared_board_by_view_token(text, text) from public, anon;
grant execute on function public.join_shared_board_by_view_token(text, text) to authenticated;

select pg_notify('pgrst', 'reload schema');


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

-- 0027_edit_link_token.sql
-- RD-658: someone who opened the view-only link first stayed read-only after
-- opening the edit link, because read-only is sticky for view-link members
-- (0025, RD-572). It has to stay sticky for the bare room link: whoever
-- opens the view link gets the room key, so they could build that link
-- themselves. The edit link now also carries a secret only the owner gets
-- (#room=<id>,<key>,edit=<token>); opening it turns a view-link member into
-- an editor. A permission the owner set in the share dialog still wins
-- (RD-602). Old edit links without the token keep working as before.

-- kept apart from shared_boards, which every member can read
create table if not exists public.shared_board_edit_tokens (
  board_id uuid primary key references public.shared_boards (id) on delete cascade,
  token    text not null unique
             default replace(gen_random_uuid()::text, '-', '')
);

-- only touched by the security definer functions below
alter table public.shared_board_edit_tokens enable row level security;

insert into public.shared_board_edit_tokens (board_id)
select sb.id
from public.shared_boards sb
on conflict (board_id) do nothing;

create or replace function public.get_shared_board_edit_token(
  p_room_id  text,
  p_room_key text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_board_id uuid;
  v_token    text;
begin
  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key
    and sb.created_by = auth.uid();

  if v_board_id is null then
    return null;
  end if;

  -- boards published after this migration get their token here
  insert into public.shared_board_edit_tokens (board_id)
  values (v_board_id)
  on conflict (board_id) do nothing;

  select t.token into v_token
  from public.shared_board_edit_tokens t
  where t.board_id = v_board_id;

  return v_token;
end;
$$;

drop function if exists public.join_existing_shared_board(text, text, text, boolean);

create or replace function public.join_existing_shared_board(
  p_room_id    text,
  p_room_key   text,
  p_username   text    default 'Usuario',
  p_read_only  boolean default false,
  p_edit_token text    default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id    uuid := auth.uid();
  v_board_id   uuid;
  v_is_viewer  boolean;
  v_edit_link  boolean;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  select sb.id into v_board_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  v_edit_link := not p_read_only
    and p_edit_token is not null
    and exists (
      select 1
      from public.shared_board_edit_tokens t
      where t.board_id = v_board_id
        and t.token = p_edit_token
    );

  -- the edit link (with its token) lifts the read-only of the view link
  if v_edit_link then
    delete from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id;
  end if;

  v_is_viewer := exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id
  );

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, p_read_only or v_is_viewer)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          when v_edit_link
            then false
          else shared_board_members.read_only or v_is_viewer
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

revoke all on function public.get_shared_board_edit_token(text, text) from public, anon;
grant execute on function public.get_shared_board_edit_token(text, text) to authenticated;
revoke all on function public.join_existing_shared_board(text, text, text, boolean, text) from public, anon;
grant execute on function public.join_existing_shared_board(text, text, text, boolean, text) to authenticated;

select pg_notify('pgrst', 'reload schema');

-- 0028_edit_requires_token.sql
-- RD-572 (QA, 9-dic): view-only links made before 0025 are the edit link
-- plus ",ro", so removing ",ro" still gave edit access. Now only the owner's
-- edit link with its token (#room=<id>,<key>,edit=<token>, 0027) makes a new
-- person an editor; the bare room link opens read-only. People who already
-- edit keep editing, and the owner can still change anyone's access in the
-- share dialog (RD-602).

create or replace function public.join_existing_shared_board(
  p_room_id    text,
  p_room_key   text,
  p_username   text    default 'Usuario',
  p_read_only  boolean default false,
  p_edit_token text    default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id   uuid := auth.uid();
  v_board_id  uuid;
  v_owner_id  uuid;
  v_is_viewer boolean;
  v_edit_link boolean;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  select sb.id, sb.created_by into v_board_id, v_owner_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  v_edit_link := not p_read_only
    and (
      v_owner_id = v_user_id
      or (
        p_edit_token is not null
        and exists (
          select 1
          from public.shared_board_edit_tokens t
          where t.board_id = v_board_id
            and t.token = p_edit_token
        )
      )
    );

  -- the edit link (with its token) lifts the read-only of the view link
  if v_edit_link then
    delete from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id;
  end if;

  v_is_viewer := exists (
    select 1
    from public.shared_board_viewers v
    where v.board_id = v_board_id
      and v.user_id = v_user_id
  );

  -- someone new only edits with the edit link's token
  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, not v_edit_link or v_is_viewer)
  on conflict (board_id, user_id) do update
    set username  = excluded.username,
        read_only = case
          when shared_board_members.read_only_by_owner
            then shared_board_members.read_only
          when v_edit_link
            then false
          else shared_board_members.read_only or v_is_viewer
        end;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

-- creating a room is for its owner; someone else calling this with the room
-- key (to skip join_existing_shared_board) joins read-only
create or replace function public.join_shared_board(
  p_room_id  text,
  p_room_key text,
  p_name     text    default 'Tablero compartido',
  p_username text    default 'Usuario'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id  uuid := auth.uid();
  v_board_id uuid;
  v_owner_id uuid;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if exists (
    select 1
    from public.closed_shared_rooms csr
    where csr.room_id = p_room_id
  ) then
    return;
  end if;

  insert into public.shared_boards (room_id, room_key, name, created_by)
  values (p_room_id, p_room_key, p_name, v_user_id)
  on conflict (room_id) do update
    set updated_at = now()
    where shared_boards.room_key = excluded.room_key;

  select sb.id, sb.created_by into v_board_id, v_owner_id
  from public.shared_boards sb
  where sb.room_id = p_room_id
    and sb.room_key = p_room_key;

  if v_board_id is null
     or exists (
       select 1
       from public.shared_board_removed_members r
       where r.board_id = v_board_id
         and r.user_id = v_user_id
     ) then
    return;
  end if;

  insert into public.shared_board_members (board_id, user_id, username, read_only)
  values (v_board_id, v_user_id, p_username, v_owner_id <> v_user_id)
  on conflict (board_id, user_id) do update
    set username = excluded.username;

  update public.shared_boards
  set updated_at = now()
  where id = v_board_id;
end;
$$;

-- nobody but the owner can add themselves as an editor through the API
drop policy if exists "shared_board_members: self insert" on public.shared_board_members;
create policy "shared_board_members: self insert"
  on public.shared_board_members for insert
  with check (
    auth.uid() = user_id
    and not exists (
      select 1
      from public.shared_board_removed_members r
      where r.board_id = shared_board_members.board_id
        and r.user_id = auth.uid()
    )
    and (
      read_only
      or exists (
        select 1
        from public.shared_boards sb
        where sb.id = shared_board_members.board_id
          and sb.created_by = auth.uid()
      )
    )
  );

select pg_notify('pgrst', 'reload schema');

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

-- on a new database GoTrue has not added this column yet (it does, with the
-- same "if not exists", on its first start); without it this script fails and
-- the Supabase base migrations that come after it never run
alter table auth.users add column if not exists banned_until timestamptz;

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

-- 0036_collab_requires_account.sql
-- Room scenes only for signed-in users. The storage part of this migration is
-- in excalidraw-db-entrypoint.sh: the bucket doesn't exist yet here.
drop policy if exists "collab_rooms: public read" on public.collab_rooms;
drop policy if exists "collab_rooms: public write" on public.collab_rooms;
drop policy if exists "collab_rooms: public update" on public.collab_rooms;
drop policy if exists "collab_rooms: auth read" on public.collab_rooms;
drop policy if exists "collab_rooms: auth write" on public.collab_rooms;
drop policy if exists "collab_rooms: auth update" on public.collab_rooms;

create policy "collab_rooms: auth read" on public.collab_rooms
  for select to authenticated using (true);
create policy "collab_rooms: auth write" on public.collab_rooms
  for insert to authenticated with check (true);
create policy "collab_rooms: auth update" on public.collab_rooms
  for update to authenticated using (true);

-- 0037_collab_members_only.sql
-- Room scenes only for the owner and the members of the board. The storage
-- part of this migration is in excalidraw-db-entrypoint.sh, like in 0036.
-- Security definer: shared_boards and its members have their own RLS.
create or replace function public.can_access_room(
  p_room_id text,
  p_edit    boolean default false
)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.shared_boards sb
    where sb.room_id = p_room_id
      and (
        sb.created_by = auth.uid()
        or exists (
          select 1
          from public.shared_board_members m
          where m.board_id = sb.id
            and m.user_id = auth.uid()
            and not (p_edit and m.read_only)
        )
      )
  );
$$;

revoke all on function public.can_access_room(text, boolean) from public, anon;
grant execute on function public.can_access_room(text, boolean) to authenticated;

drop policy if exists "collab_rooms: auth read" on public.collab_rooms;
drop policy if exists "collab_rooms: auth write" on public.collab_rooms;
drop policy if exists "collab_rooms: auth update" on public.collab_rooms;
drop policy if exists "collab_rooms: member read" on public.collab_rooms;
drop policy if exists "collab_rooms: editor insert" on public.collab_rooms;
drop policy if exists "collab_rooms: editor update" on public.collab_rooms;

create policy "collab_rooms: member read" on public.collab_rooms
  for select to authenticated using (public.can_access_room(room_id));
create policy "collab_rooms: editor insert" on public.collab_rooms
  for insert to authenticated with check (public.can_access_room(room_id, true));
create policy "collab_rooms: editor update" on public.collab_rooms
  for update to authenticated
  using (public.can_access_room(room_id, true))
  with check (public.can_access_room(room_id, true));

select pg_notify('pgrst', 'reload schema');
