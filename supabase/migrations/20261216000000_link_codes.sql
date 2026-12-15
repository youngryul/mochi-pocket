-- Mochi Pocket: devices share a pet through a short link code instead of an email login.
--
-- Each device signs in anonymously (Authentication → Anonymous sign-ins must be on).
-- Devices that share a pet belong to the same household; the save belongs to the household.
-- A device joins a household by typing a one-time code made on a device already in it.
--
-- Replaces the per-user save from 20261215000000_pet_saves.sql.

drop function if exists public.push_pet_save(jsonb, bigint, text, integer);
drop table if exists public.pet_saves cascade;

-- ---------- tables ----------

create table public.households (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

-- One household per user (= per device).
create table public.household_members (
  user_id      uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  joined_at    timestamptz not null default now()
);
create index household_members_household_idx on public.household_members (household_id);

create table public.pet_saves (
  household_id uuid primary key references public.households (id) on delete cascade,
  pet          jsonb       not null,
  last_tick    bigint      not null,
  revision     integer     not null default 1,
  device_id    text        not null,
  updated_at   timestamptz not null default now()
);

create table public.link_codes (
  code         text primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  expires_at   timestamptz not null
);

-- The household of the signed-in user (null if none).
-- SECURITY DEFINER so policies can use it without recursing into household_members' own policy.
create or replace function public.my_household()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select household_id from public.household_members where user_id = auth.uid()
$$;
revoke all on function public.my_household() from public, anon;
grant execute on function public.my_household() to authenticated;

-- ---------- row level security ----------

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.pet_saves enable row level security;
alter table public.link_codes enable row level security;
-- households and link_codes have no policies: only the functions below touch them.

create policy "household: see members" on public.household_members
  for select to authenticated using (household_id = (select public.my_household()));

create policy "household save: read" on public.pet_saves
  for select to authenticated using (household_id = (select public.my_household()));
create policy "household save: insert" on public.pet_saves
  for insert to authenticated with check (household_id = (select public.my_household()));
create policy "household save: update" on public.pet_saves
  for update to authenticated
  using (household_id = (select public.my_household()))
  with check (household_id = (select public.my_household()));

alter publication supabase_realtime add table public.pet_saves;

-- ---------- functions the app calls ----------

-- Put the user in a household of their own if they aren't in one yet.
create or replace function public.ensure_household()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hid uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  select household_id into hid from public.household_members where user_id = uid;
  if hid is not null then return hid; end if;
  insert into public.households default values returning id into hid;
  insert into public.household_members (user_id, household_id) values (uid, hid);
  return hid;
end;
$$;

-- A fresh 8-character code (no 0/O/1/I) for the user's household, valid for 10 minutes.
-- Making a new code drops the household's older ones.
create or replace function public.create_link_code()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  hid uuid := public.ensure_household();
  bytes bytea;
  new_code text;
  expires timestamptz := now() + interval '10 minutes';
begin
  delete from public.link_codes where household_id = hid or expires_at < now();
  loop
    bytes := extensions.gen_random_bytes(8);
    new_code := '';
    for i in 0..7 loop
      new_code := new_code || substr(alphabet, 1 + get_byte(bytes, i) % 32, 1);
    end loop;
    begin
      insert into public.link_codes (code, household_id, expires_at) values (new_code, hid, expires);
      exit;
    exception when unique_violation then
      -- astronomically unlikely; just draw again
    end;
  end loop;
  return jsonb_build_object('code', new_code, 'expires_at', expires);
end;
$$;

-- Leave the current household; a household nobody is left in is deleted with its save.
create or replace function public.leave_household()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  hid uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  delete from public.household_members where user_id = uid returning household_id into hid;
  if hid is not null and not exists (select 1 from public.household_members where household_id = hid) then
    delete from public.households where id = hid;
  end if;
end;
$$;

-- Join the household a code belongs to. The code works once.
create or replace function public.join_with_code(p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  clean text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  target uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  delete from public.link_codes
   where code = clean and expires_at > now()
  returning household_id into target;
  if target is null then raise exception 'invalid link code'; end if;

  if public.my_household() is distinct from target then
    perform public.leave_household();
    insert into public.household_members (user_id, household_id) values (uid, target);
  end if;
  return target;
end;
$$;

-- Write the household's save only if it is based on the latest revision.
-- Returns { accepted, revision } on success, or the current save when refused.
create or replace function public.push_pet_save(
  p_pet jsonb,
  p_last_tick bigint,
  p_device_id text,
  p_base_revision integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  hid uuid := public.my_household();
  cur public.pet_saves;
begin
  if hid is null then raise exception 'not linked'; end if;

  insert into public.pet_saves (household_id, pet, last_tick, revision, device_id)
  values (hid, p_pet, p_last_tick, 1, p_device_id)
  on conflict (household_id) do nothing
  returning * into cur;
  if found then
    return jsonb_build_object('accepted', true, 'revision', cur.revision);
  end if;

  select * into cur from public.pet_saves where household_id = hid for update;

  if cur.revision <> p_base_revision then
    return jsonb_build_object(
      'accepted', false,
      'revision', cur.revision,
      'pet', cur.pet,
      'last_tick', cur.last_tick,
      'device_id', cur.device_id
    );
  end if;

  update public.pet_saves
     set pet = p_pet,
         last_tick = p_last_tick,
         revision = cur.revision + 1,
         device_id = p_device_id,
         updated_at = now()
   where household_id = hid
  returning * into cur;

  return jsonb_build_object('accepted', true, 'revision', cur.revision);
end;
$$;

revoke all on function public.ensure_household() from public, anon;
revoke all on function public.create_link_code() from public, anon;
revoke all on function public.leave_household() from public, anon;
revoke all on function public.join_with_code(text) from public, anon;
revoke all on function public.push_pet_save(jsonb, bigint, text, integer) from public, anon;
grant execute on function public.ensure_household() to authenticated;
grant execute on function public.create_link_code() to authenticated;
grant execute on function public.leave_household() to authenticated;
grant execute on function public.join_with_code(text) to authenticated;
grant execute on function public.push_pet_save(jsonb, bigint, text, integer) to authenticated;
