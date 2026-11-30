-- ==========================================================================
-- Jade! database, part 8: the Clients tab (outreach squares)
-- Run once in the Supabase SQL Editor, after part 7. Safe to run again.
--
-- Each month has two grids of 30 squares, one square per message:
--   offers    = proposals sent out (cold outreach)
--   responses = jobs/requests answered (e.g. in Telegram)
-- A square is 'empty', 'sent' or 'replied'. One row per square that was
-- ever tapped; a missing row is an empty square. Same rules as the other
-- tables: the jade_touch trigger (latest change wins, synced_at set by the
-- server) and Row Level Security (a logged-in user sees only their rows).
-- ==========================================================================

create table if not exists public.outreach (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  month      date not null,  -- the month's first day, e.g. 2026-12-01
  grid       text not null,  -- 'offers' or 'responses'
  square     smallint not null,  -- 0..29, left to right, top to bottom
  state      text not null,  -- 'empty', 'sent' or 'replied'
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now(),
  primary key (user_id, month, grid, square),
  constraint outreach_month_check check (extract(day from month) = 1),
  constraint outreach_grid_check check (grid in ('offers', 'responses')),
  constraint outreach_square_check check (square between 0 and 29),
  constraint outreach_state_check check (state in ('empty', 'sent', 'replied'))
);

-- For "everything changed since my last sync"
create index if not exists outreach_sync_idx on public.outreach (user_id, synced_at);

drop trigger if exists jade_touch on public.outreach;
create trigger jade_touch before insert or update on public.outreach
  for each row execute function public.jade_touch();
alter table public.outreach enable row level security;
drop policy if exists "Own rows only" on public.outreach;
create policy "Own rows only" on public.outreach for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.outreach from anon;
grant select, insert, update, delete on public.outreach to authenticated;

-- Make the API see the new table right away
notify pgrst, 'reload schema';
