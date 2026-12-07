-- ==========================================================================
-- Jade! database, part 10: Projects (Projects > Personal / Work)
-- Run once in the Supabase SQL Editor, after part 9. Safe to run again.
-- It only creates three new tables; no existing table or row is touched.
--
--   projects        one row per project card (personal or work)
--   project_blocks  the lines inside a project, in position order:
--                   section headings, plain text lines and tasks. A task
--                   can have a one-off date (due_on) or a repeat rule
--                   (repeat; then it is a ROUTINE)
--   routine_checks  a routine done (or undone) on a day. Rows are never
--                   deleted: this is the routines' full history
--
-- Same rules as the other tables: the jade_touch trigger (latest change
-- wins, synced_at set by the server) and Row Level Security (a logged-in
-- user sees only their rows). docs/DATABASE.md describes how to read them.
-- ==========================================================================

create table if not exists public.projects (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  kind       text not null default 'personal',  -- 'personal' or 'work' (the tab)
  name       text not null,
  subtitle   text,             -- one line under the name, e.g. 'Target band 6.5'
  deadline   date,             -- null = no deadline
  goal_id    text,             -- the linked goal (todos.id, list = 'goals'), or null
  position   double precision not null default 0,  -- order within its tab
  created_on date not null default current_date,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now(),
  primary key (user_id, id),
  constraint projects_kind_check check (kind in ('personal', 'work'))
);

create table if not exists public.project_blocks (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id         text not null,
  project_id text not null,    -- projects.id
  type       text not null default 'task',  -- 'task' (checkbox) or 'text'
  weight     text not null default 'thin',  -- 'regular' text = a section heading
  text       text not null,
  section    text,             -- the heading above it (copied for reading), or null
  position   double precision not null default 0,  -- order within the project
  due_on     date,             -- a one-off task's date, or null
  repeat     text,             -- a routine: 'daily' or weekdays 'mon,wed,fri'; else null
  created_on date not null default current_date,
  done_on    date,             -- a one-off task: day it was checked; null = open
  done_at    timestamptz,      -- moment it was checked
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now(),
  primary key (user_id, id),
  constraint project_blocks_type_check check (type in ('task', 'text')),
  constraint project_blocks_weight_check check (weight in ('thin', 'regular')),
  constraint project_blocks_repeat_check check (
    repeat is null or repeat = 'daily'
    or repeat ~ '^(mon|tue|wed|thu|fri|sat|sun)(,(mon|tue|wed|thu|fri|sat|sun))*$')
);

create table if not exists public.routine_checks (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  block_id   text not null,    -- project_blocks.id (the routine)
  project_id text not null,    -- projects.id, for reading per project
  date       date not null,    -- local calendar day
  done       boolean not null default true,  -- false = unchecked again (row kept)
  done_at    timestamptz,      -- moment it was checked
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now(),
  primary key (user_id, block_id, date)
);

-- For "everything changed since my last sync", and reading by project
create index if not exists projects_sync_idx on public.projects (user_id, synced_at);
create index if not exists project_blocks_sync_idx on public.project_blocks (user_id, synced_at);
create index if not exists project_blocks_project_idx on public.project_blocks (user_id, project_id, position);
create index if not exists routine_checks_sync_idx on public.routine_checks (user_id, synced_at);
create index if not exists routine_checks_project_idx on public.routine_checks (user_id, project_id, date);

do $$
declare
  t text;
begin
  foreach t in array array['projects', 'project_blocks', 'routine_checks'] loop
    execute format('drop trigger if exists jade_touch on public.%I', t);
    execute format('create trigger jade_touch before insert or update on public.%I
                    for each row execute function public.jade_touch()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Own rows only" on public.%I', t);
    execute format('create policy "Own rows only" on public.%I for all to authenticated
                    using ((select auth.uid()) = user_id)
                    with check ((select auth.uid()) = user_id)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end;
$$;

-- Make the API see the new tables right away
notify pgrst, 'reload schema';
