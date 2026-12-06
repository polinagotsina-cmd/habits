# Jade! database

Jade! keeps its data in Supabase (Postgres). The app works from a local copy and syncs it. Other clients, such as the Friday bot, read and write the same tables. The schema is in [`supabase/`](../supabase/): run `1_function.sql`, `2_tables.sql`, `3_security.sql`, `4_goals.sql`, `5_trackers.sql`, `6_moods.sql`, `7_open_nights_and_moods.sql`, `8_outreach.sql`, then `9_must.sql`.

## Connecting

- **Project URL and publishable (anon) key:** the same ones as in `sync.js`.
- **Sign in as the user** (email + password) and use that session for every request. Row Level Security only shows a logged-in user their own rows. Without a login you see nothing.
  ```python
  from supabase import create_client
  sb = create_client(URL, PUBLISHABLE_KEY)
  sb.auth.sign_in_with_password({"email": EMAIL, "password": PASSWORD})
  sb.table("habit_checks").select("*").eq("date", "2026-10-27").execute()
  ```
- **The secret/service_role key** skips RLS. If a server-side script on your own machine uses it anyway, it must set `user_id` itself. Never put it in the app or in git.

## Rules for writers

1. **Upsert, don't hard-delete.** Mark rows instead: `done = false`, `note = null`, `deleted = true` (to-dos, moods, Must-Be items), for a night both times `null`, and for a Clients square `state = 'empty'`. Then other devices see the change when they sync.
2. **Set `updated_at = now()` on every write.** It's how "latest change wins" works: the server ignores an update whose `updated_at` is older than the stored row. If you leave it out, a plain update is stamped with `now()` anyway.
3. **Leave `synced_at` alone.** The server sets it. Clients pull rows with `synced_at` after their last pull.
4. **Ids are text.** Use your own unique strings for new rows. A random UUID is fine.
5. Every row has `user_id` (uuid, defaults to the logged-in user). All primary keys start with it.

The app pulls changes when it opens, when it comes back to the foreground, when it reconnects, and every 5 minutes while open.

## Tables

### `habits`: the habit list
| column | type | |
|---|---|---|
| `id` | text | key, e.g. `sport`, `language`, `blog`, `design`, `smartass` |
| `name` | text | shown in the app, e.g. `Blog/Clients` |
| `position` | float | display order, ascending |
| `archived` | bool | hidden in the app; its history stays |

### `habit_checks`: a habit done on a day
| column | type | |
|---|---|---|
| `habit_id` | text | → `habits.id` |
| `date` | date | local calendar day, `YYYY-MM-DD` |
| `done` | bool | `false` = unchecked (rows are kept) |

Key: (`user_id`, `habit_id`, `date`). A missing row means not done.

### `habit_notes`: the note under a habit
| column | type | |
|---|---|---|
| `habit_id` | text | → `habits.id` |
| `date` | date | the day the note was written |
| `note` | text | `null` = no note of its own that day; `''` = cleared that day |

A note carries over to later days until the day after the habit is done. To find the note shown on day D, walk back from D:
- the first day that has its own note (`note` not null) wins;
- stop with no note if the habit was done on the day before the one you're checking.

### `todos`: to-do items
| column | type | |
|---|---|---|
| `id` | text | key |
| `list` | text | `today`, `longterm` or `goals` |
| `parent_id` | text, null | `null` for to-dos and goals; for a goal's block: the goal's `id` |
| `text` | text | shown without any prefix |
| `type` | text | `task` (has a checkbox) or `text` (a plain line). Default `task` |
| `weight` | text | `thin` or `regular` (a sub-heading, e.g. "Phase 1"). Default `thin` |
| `position` | float | order among its siblings (same `list` and `parent_id`), ascending |
| `created_on` | date | |
| `done_on` | date, null | day it was checked; `null` = open |
| `done_at` | timestamptz, null | moment it was checked; set it together with `done_on` |
| `deleted` | bool | removed by the user |

**Today and Long term** (`list` = `today` / `longterm`): checked items are listed first, latest `done_at` first, then the open ones by `position`. The app shows a checked item until the end of its `done_on` day. After that, it disappears from the app but stays in the table as history. To add a task, insert a row with a new `id`, `deleted = false`, `done_on = null`, and a `position` greater than the others in its list.

### Goals and their steps
Goals live in `todos` too, with `list = 'goals'`:
- **A goal** is a row with `parent_id = null`. Its `text` is the headline. `type` and `weight` don't matter for it.
- **Its blocks** are rows with `parent_id` = the goal's `id`, shown under it in `position` order:

  | what it looks like | `type` | `weight` | typed in the app as |
  |---|---|---|---|
  | a task with a checkbox | `task` | `thin` | `[] Book the exam` |
  | a sub-heading (phase) | `text` | `regular` | `# Phase 1` |
  | a plain note line | `text` | `thin` | `Milan · Sep 2027` |

  Phases are just `regular` text lines: a task "belongs" to the phase above it in `position` order.
- **A goal is done** when it has at least one task and all its tasks are checked. The app then sets the goal's `done_on`/`done_at`, and puts it at the top, struck through. It stays there; unchecking a task clears them again. A goal without tasks is never done. Don't set a goal's `done_on` yourself: check its tasks.
- Goals and their blocks never disappear by date. (Old goals checked before blocks existed have `done_on` but no `done_at`; they disappear the next day like to-dos.)

To **add a step** to a goal, insert a block:
```python
sb.table("todos").insert({
    "id": str(uuid.uuid4()), "list": "goals", "parent_id": GOAL_ID,
    "type": "task", "weight": "thin", "text": "Book the exam",
    "position": LAST_POSITION + 1,  # max position among the goal's blocks, + 1
    "created_on": "2026-10-28", "deleted": False,
}).execute()
```
To put it between two blocks, use the average of their positions. To check a task, update `done_on` (the day) and `done_at` (now) along with `updated_at`.

### `sleep`: a night of sleep
| column | type | |
|---|---|---|
| `date` | date | the day of **waking up**, `YYYY-MM-DD` |
| `bedtime` | time, null | local time, e.g. `23:15` (read back as `23:15:00`) |
| `wake_time` | time, null | local time, e.g. `07:30`; `null` = not woken up yet (an **open** night) |

Key: (`user_id`, `date`): one night per day; writing the same date again replaces it.

- **Length** = `wake_time - bedtime`; if `wake_time` is earlier than `bedtime`, add 24h (the wake-up is on the next day). `23:15 → 07:30` is 8h 15m; `04:00 → 17:00` is 13h, all on `date`.
- The app accepts more than 0 and at most 20 hours. Check the same when writing.
- **Open night** (`bedtime` set, `wake_time = null`): the bedtime was saved, the wake-up comes later. It still belongs to the day of waking up: a bedtime from 18:00 on starts the **next** day's night (23:15 on Nov 7 → `date = 2026-11-08`); an earlier one belongs to its own day (01:30 on Nov 8 → `2026-11-08`). To finish it, write the same `date` again with both times. An open night can stay open for days; the app keeps showing it until it's finished or deleted.
- **Deleted night**: both `bedtime` and `wake_time` are `null`. Skip these rows. (`wake_time` without `bedtime` is rejected.)
- "Last night" in the app is the row for today's date, if it has a `wake_time`; "avg" is the average length over the rows with a `wake_time` in the shown month. Open nights count in neither.

```python
# Going to bed: an open night, on the day of waking up
sb.table("sleep").upsert({
    "date": "2026-11-08", "bedtime": "23:15", "wake_time": None,
    "updated_at": datetime.now(timezone.utc).isoformat(),
}, on_conflict="user_id,date").execute()
# Woke up: finish it
sb.table("sleep").upsert({
    "date": "2026-11-08", "bedtime": "23:15", "wake_time": "07:30",
    "updated_at": datetime.now(timezone.utc).isoformat(),
}, on_conflict="user_id,date").execute()
```

### `mood`: moods logged during a day
| column | type | |
|---|---|---|
| `id` | text | key; a new unique string per entry (a random UUID is fine) |
| `date` | date | `YYYY-MM-DD` |
| `time` | time, null | local time it was logged, e.g. `21:30` (read back as `21:30:00`); `null` = unknown (some moods from before `7_open_nights_and_moods.sql`) |
| `mood` | text | one of `happy`, `okay`, `meh`, `calm`, `sad`, `angry`, `anxious`, `tired` |
| `deleted` | bool | removed by the user |

Key: (`user_id`, `id`): a day can have any number of entries. Moods from before part 7 have `id` = their date (e.g. `2026-11-07`).

- A day's entries in order: by `time`, entries without a time first, then by `id`. Skip `deleted` rows.
- In the app's month grid, a day with one entry is filled with its color; with two or more it's split diagonally: the **first** mood of the day top left, the **last** one bottom right.
- To add a mood, insert a new row. To remove one, set `deleted = true`.

```python
sb.table("mood").insert({
    "id": str(uuid.uuid4()), "date": "2026-11-07", "time": "21:30", "mood": "calm",
    "deleted": False, "updated_at": datetime.now(timezone.utc).isoformat(),
}).execute()
# Remove it
sb.table("mood").update({
    "deleted": True, "updated_at": datetime.now(timezone.utc).isoformat(),
}).eq("id", ENTRY_ID).execute()
```

### `outreach`: Clients, in Projects > Work (one square = one message)
Each month has two grids of 30 squares (10 per row, 3 rows), one square per message:
- `offers`: proposals sent out (cold outreach);
- `responses`: jobs/requests answered (e.g. in Telegram).

| column | type | |
|---|---|---|
| `month` | date | the month's **first day**, e.g. `2026-12-01` (other days are rejected) |
| `grid` | text | `offers` or `responses` |
| `square` | smallint | `0`–`29`: left to right, then the next row (`0`–`9` is the top row) |
| `state` | text | `empty`, `sent` (filled orange) or `replied` (orange with a checkmark) |

Key: (`user_id`, `month`, `grid`, `square`): writing the same square again replaces it. A missing row is an empty square; to clear one, set `state = 'empty'` (don't delete it). Each month starts empty.

- **Fill in order.** To log a new message, take the grid's first empty square of the month: the lowest `square` from `0` to `29` that has no row or `state = 'empty'`. If all 30 are taken, the grid is full: don't write. When the reply comes, update that same square to `replied`.
- **Stats** (shown under the grids), over both grids of a month, rounded to whole percents:
  - "outreaches out of plan" = squares that are `sent` or `replied` ÷ 60;
  - "not ignored ones" = `replied` ÷ (`sent` + `replied`); 0% when nothing is sent.
- A later state, `client` (started working together), may be added after `replied`. It would count as sent and answered.

```python
month = "2026-12-01"
rows = sb.table("outreach").select("square,state").eq("month", month)     .eq("grid", "offers").neq("state", "empty").execute().data
taken = {r["square"] for r in rows}
free = next((i for i in range(30) if i not in taken), None)  # None = grid full
if free is not None:
    sb.table("outreach").upsert({
        "month": month, "grid": "offers", "square": free, "state": "sent",
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }, on_conflict="user_id,month,grid,square").execute()
# The client answered: same square
sb.table("outreach").upsert({
    "month": month, "grid": "offers", "square": free, "state": "replied",
    "updated_at": datetime.now(timezone.utc).isoformat(),
}, on_conflict="user_id,month,grid,square").execute()
```

### `must`: the Must-Be lists (To do list > Must-Be)
| column | type | |
|---|---|---|
| `id` | text | key; a new unique string per item (a random UUID is fine) |
| `list` | text | `films` or `series` (Must-Watch), `travel` (Must-Travel: places), `buy` (Must-Buy: things) |
| `text` | text | shown as is; emojis are fine |
| `position` | float | order among the open items of its list, ascending |
| `created_on` | date | |
| `done_on` | date, null | day it was checked (watched, visited, bought); `null` = open |
| `done_at` | timestamptz, null | moment it was checked; set it together with `done_on` |
| `deleted` | bool | removed by the user |

Key: (`user_id`, `id`).

- **Checked items never disappear.** Unlike to-dos, the lists are a collection of what was watched, visited and bought.
- **Order in the app:** the open items first, by `position`; then the checked ones, struck through, earliest `done_at` first (the last one checked is at the very bottom). Unchecking (`done_on = null`, `done_at = null`) moves an item back among the open ones, at its old `position`.
- To add an item, insert a row with a new `id`, `deleted = false`, `done_on = null` and a `position` greater than the others in its list. To remove one, set `deleted = true`.

```python
sb.table("must").insert({
    "id": str(uuid.uuid4()), "list": "films", "text": "Past Lives",
    "position": LAST_POSITION + 1,  # max position in the list, + 1
    "created_on": "2026-12-07", "deleted": False,
    "updated_at": datetime.now(timezone.utc).isoformat(),
}).execute()
# Watched it
sb.table("must").update({
    "done_on": "2026-12-08", "done_at": datetime.now(timezone.utc).isoformat(),
    "updated_at": datetime.now(timezone.utc).isoformat(),
}).eq("id", ITEM_ID).execute()
```

### Common columns
| column | type | |
|---|---|---|
| `user_id` | uuid | owner (→ `auth.users`) |
| `updated_at` | timestamptz | when the change was made; latest wins |
| `synced_at` | timestamptz | when the row last reached the server (set by the server) |
