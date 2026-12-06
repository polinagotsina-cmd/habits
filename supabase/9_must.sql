-- ==========================================================================
-- Jade! database, part 9: the Must-Be lists (To do list > Must-Be)
-- Run once in the Supabase SQL Editor, after part 8. Safe to run again.
--
-- One row per item in four lists:
--   films, series  = Must-Watch
--   travel         = Must-Travel (places)
--   buy            = Must-Buy (things)
-- Like a to-do, an item is checked with done_on/done_at, but checked items
-- never disappear: the list is a collection of what was watched, visited
-- or bought. Same rules as the other tables: the jade_touch trigger (latest
-- change wins, synced_at set by the server) and Row Level Security (a
-- logged-in user sees only their rows).
-- ==========================================================================

create table if not exists public.must (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  list       text not null,  -- 'films', 'series', 'travel' or 'buy'
  text       text not null,
  position   double precision not null default 0,  -- order of the open items
  created_on date not null default current_date,
  done_on    date,           -- day it was checked; null = open
  done_at    timestamptz,    -- moment it was checked
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now(),
  primary key (user_id, id),
  constraint must_list_check check (list in ('films', 'series', 'travel', 'buy'))
);

-- For "everything changed since my last sync"
create index if not exists must_sync_idx on public.must (user_id, synced_at);

drop trigger if exists jade_touch on public.must;
create trigger jade_touch before insert or update on public.must
  for each row execute function public.jade_touch();
alter table public.must enable row level security;
drop policy if exists "Own rows only" on public.must;
create policy "Own rows only" on public.must for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.must from anon;
grant select, insert, update, delete on public.must to authenticated;

-- Make the API see the new table right away
notify pgrst, 'reload schema';
