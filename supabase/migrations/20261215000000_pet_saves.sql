-- Mochi Pocket: one cloud save per signed-in user, shared by all of their devices.
--
-- Every accepted write bumps `revision`. A device sends the revision its copy is
-- based on; if someone else wrote in the meantime the write is refused and the
-- current save is returned, so the device can take it instead of overwriting it.

create table if not exists public.pet_saves (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  pet        jsonb       not null,
  last_tick  bigint      not null,
  revision   integer     not null default 1,
  device_id  text        not null,
  updated_at timestamptz not null default now()
);

alter table public.pet_saves enable row level security;

drop policy if exists "own save: read" on public.pet_saves;
create policy "own save: read" on public.pet_saves
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "own save: insert" on public.pet_saves;
create policy "own save: insert" on public.pet_saves
  for insert to authenticated with check (user_id = (select auth.uid()));

drop policy if exists "own save: update" on public.pet_saves;
create policy "own save: update" on public.pet_saves
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "own save: delete" on public.pet_saves;
create policy "own save: delete" on public.pet_saves
  for delete to authenticated using (user_id = (select auth.uid()));

-- Let other devices hear about writes right away (Realtime respects the RLS above).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pet_saves'
  ) then
    alter publication supabase_realtime add table public.pet_saves;
  end if;
end $$;

-- Write the save only if it is based on the latest revision.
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
  uid uuid := auth.uid();
  cur public.pet_saves;
begin
  if uid is null then
    raise exception 'not signed in';
  end if;

  insert into public.pet_saves (user_id, pet, last_tick, revision, device_id)
  values (uid, p_pet, p_last_tick, 1, p_device_id)
  on conflict (user_id) do nothing
  returning * into cur;
  if found then
    return jsonb_build_object('accepted', true, 'revision', cur.revision);
  end if;

  select * into cur from public.pet_saves where user_id = uid for update;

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
   where user_id = uid
  returning * into cur;

  return jsonb_build_object('accepted', true, 'revision', cur.revision);
end;
$$;

revoke all on function public.push_pet_save(jsonb, bigint, text, integer) from public, anon;
grant execute on function public.push_pet_save(jsonb, bigint, text, integer) to authenticated;
