-- 英语随身听 · 一键云同步（在 Supabase 控制台 → SQL Editor 里整段运行一次即可）
create table if not exists public.en_sync_state (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.en_sync_state enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update on public.en_sync_state to anon, authenticated;

drop policy if exists "en_sync_state_select" on public.en_sync_state;
create policy "en_sync_state_select" on public.en_sync_state
  for select to anon, authenticated using (id = 'default');

drop policy if exists "en_sync_state_insert" on public.en_sync_state;
create policy "en_sync_state_insert" on public.en_sync_state
  for insert to anon, authenticated with check (id = 'default');

drop policy if exists "en_sync_state_update" on public.en_sync_state;
create policy "en_sync_state_update" on public.en_sync_state
  for update to anon, authenticated using (id = 'default') with check (id = 'default');

notify pgrst, 'reload schema';
