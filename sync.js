'use strict';

/* ==========================================================================
   Jade! — login and sync with Supabase (plain fetch, no library)
   localStorage stays the source the app renders from; this file mirrors it
   to the tables in supabase/*.sql (see docs/DATABASE.md).

   Push: every local change is put in an outbox (Store.data.sync.pending,
   keyed by table + row key, holding the row's latest state with the time
   it changed) and upserted shortly after. The server keeps whichever
   version of a row changed last (jade_touch trigger), so pushes can arrive
   late and in any order.
   Pull: on open, on return to the foreground and on reconnect, fetch the
   rows whose synced_at is newer than the last pull and apply them, unless
   the outbox holds a newer local change to the same row.
   First login: all local data is uploaded with "insert, never overwrite",
   then everything is pulled, so data from both sides ends up in both.
   ========================================================================== */

// The publishable (anon) key is meant to be public: Row Level Security
// is what protects the data. Never put the secret/service_role key here.
const SUPABASE_URL = 'https://cvysjhzjchzfjllnhhtr.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mFp_-C0XSQPUbLdlDz2J_w_mX1cPrqu';

const SESSION_KEY = 'jade.session';
const PUSH_DELAY_MS = 800; // batch quick successive taps into one request
const PULL_EVERY_MS = 5 * 60 * 1000; // while the app stays open
const PULL_OVERLAP_MS = 60 * 1000; // re-read a little: commits can land out of order
const PAGE_SIZE = 1000; // PostgREST's default max rows per request
const REFRESH_EARLY_S = 60;
const RETRY_MIN_MS = 5 * 1000; // after a failed sync, doubling up to RETRY_MAX_MS
const RETRY_MAX_MS = 60 * 1000;

// Push order matters: checks and notes need their habit, sub-tasks their
// goal, a project's blocks their project
const TABLES = {
  habits: { key: ['id'], order: 'id' },
  habit_checks: { key: ['date', 'habit_id'], order: 'date,habit_id' },
  habit_notes: { key: ['date', 'habit_id'], order: 'date,habit_id' },
  todos: { key: ['id'], order: 'id' },
  sleep: { key: ['date'], order: 'date' },
  mood: { key: ['id'], order: 'date,id' },
  outreach: { key: ['month', 'grid', 'square'], order: 'month,grid,square' },
  must: { key: ['id'], order: 'id' }, // 9_must.sql
  projects: { key: ['id'], order: 'id' }, // 10_projects.sql
  project_blocks: { key: ['id'], order: 'id' },
  routine_checks: { key: ['block_id', 'date'], order: 'block_id,date' },
};

class AuthError extends Error {}

/* ---------- Session ---------- */

const Auth = {
  session: null, // { access_token, refresh_token, expires_at (s), user: { id, email } }
  refreshing: null,

  load() {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY));
      if (s && s.refresh_token && s.user) this.session = s;
    } catch (e) { /* signed out */ }
  },

  set(s) {
    this.session = s && {
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_at: s.expires_at || Math.floor(Date.now() / 1000) + s.expires_in,
      user: { id: s.user.id, email: s.user.email },
    };
    try {
      if (this.session) localStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* storage unavailable */ }
  },

  get userId() {
    return this.session ? this.session.user.id : null;
  },

  async signIn(email, password) {
    this.set(await authRequest('password', { email, password }));
  },

  // A valid access token, refreshed when close to expiry. A rejected
  // refresh token means the session is over: AuthError.
  async token() {
    if (!this.session) throw new AuthError('Signed out');
    if (this.session.expires_at - Date.now() / 1000 > REFRESH_EARLY_S) return this.session.access_token;
    if (!this.refreshing) {
      this.refreshing = authRequest('refresh_token', { refresh_token: this.session.refresh_token })
        .then((s) => this.set(s))
        .catch((e) => {
          if (e.status >= 400 && e.status < 500) {
            this.set(null);
            throw new AuthError(e.message);
          }
          throw e; // offline or server trouble: keep the session, try later
        })
        .finally(() => { this.refreshing = null; });
    }
    await this.refreshing;
    return this.session.access_token;
  },
};

async function authRequest(grant, body) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error_description || json.msg || json.message || `Error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

// A 401 can be a token the server thinks expired (device clock off):
// refresh once and retry before treating it as signed out.
async function rest(path, options = {}, retried = false) {
  const { method = 'GET', body, prefer } = options;
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${await Auth.token()}`,
    'Content-Type': 'application/json',
  };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers,
    body: body && JSON.stringify(body),
  });
  if (res.status === 401) {
    if (retried) throw new AuthError('Session rejected');
    Auth.session.expires_at = 0;
    return rest(path, options, true);
  }
  if (!res.ok) {
    const err = new Error(`${method} ${path.split('?')[0]}: ${res.status} ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
  return method === 'GET' ? res.json() : null;
}

/* ---------- Rows: local data <-> table rows ----------
   Every row of a table has the same columns, so batches upsert cleanly. */

const Rows = {
  habit: (h) => ({ id: h.id, name: h.name, position: h.position, archived: !!h.archived }),
  check: (date, habitId, done) => ({ date, habit_id: habitId, done }),
  note: (date, habitId, note) => ({ date, habit_id: habitId, note }), // null = no own note
  todo: (list, item, deleted = false) => ({
    id: item.id,
    list,
    parent_id: item.parentId || null,
    text: item.text,
    position: item.position,
    created_on: item.created,
    done_on: item.doneOn || null,
    done_at: item.doneAt || null,
    type: item.type,
    weight: item.weight,
    deleted,
  }),
  // night = null: deleted (both times null). wake = null: an open night.
  sleep: (date, night) => ({
    date,
    bedtime: night ? night.bed : null,
    wake_time: night ? night.wake : null,
  }),
  mood: (date, entry, deleted = false) => ({
    id: entry.id, date, time: entry.time, mood: entry.mood, deleted,
  }),
  // A Clients square; the month is stored as its first day. 'empty' = cleared.
  outreach: (month, grid, square, state) => ({ month: `${month}-01`, grid, square, state }),
  must: (list, item, deleted = false) => ({
    id: item.id,
    list,
    text: item.text,
    position: item.position,
    created_on: item.created,
    done_on: item.doneOn || null,
    done_at: item.doneAt || null,
    deleted,
  }),
  project: (p, deleted = false) => ({
    id: p.id,
    kind: p.kind,
    name: p.name,
    subtitle: p.subtitle || null,
    deadline: p.deadline || null,
    goal_id: p.goalId || null,
    position: p.position,
    created_on: p.created,
    deleted,
  }),
  // A project's line: heading, text or task (one-off date or routine)
  projectBlock: (b, deleted = false) => ({
    id: b.id,
    project_id: b.projectId,
    type: b.type,
    weight: b.weight,
    text: b.text,
    section: b.section || null,
    position: b.position,
    due_on: b.due || null,
    repeat: b.repeat || null,
    created_on: b.created,
    done_on: b.doneOn || null,
    done_at: b.doneAt || null,
    deleted,
  }),
  // doneAt = null: unchecked again (the row stays as history)
  routineCheck: (blockId, projectId, date, doneAt) => ({
    block_id: blockId, project_id: projectId, date, done: !!doneAt, done_at: doneAt || null,
  }),
};

// A table the server doesn't have yet (its SQL file not run): PostgREST
// answers 404. Skip it so the other tables keep syncing; its changes stay
// in the outbox until the table exists.
const isMissingTable = (e) => e.status === 404;

const rowKey = (table, row) => `${table}:${TABLES[table].key.map((k) => row[k]).join('|')}`;
const newer = (a, b) => Date.parse(a) > Date.parse(b);

// Everything stored locally, as rows (for the first upload)
function allRows() {
  const out = Object.fromEntries(Object.keys(TABLES).map((t) => [t, []]));
  const d = Store.data;
  for (const h of d.habits) out.habits.push(Rows.habit(h));
  for (const [date, day] of Object.entries(d.days)) {
    for (const id of Object.keys(day.done)) out.habit_checks.push(Rows.check(date, id, true));
    for (const [id, note] of Object.entries(day.notes)) out.habit_notes.push(Rows.note(date, id, note));
  }
  for (const list of TODO_LISTS) {
    // Goals before their blocks
    const items = [...d.todos[list]].sort((a, b) => !!a.parentId - !!b.parentId);
    for (const item of items) out.todos.push(Rows.todo(list, item));
  }
  for (const [date, night] of Object.entries(d.sleep)) out.sleep.push(Rows.sleep(date, night));
  for (const [date, list] of Object.entries(d.mood)) {
    for (const entry of list) out.mood.push(Rows.mood(date, entry));
  }
  for (const [month, grids] of Object.entries(d.outreach)) {
    for (const [grid, squares] of Object.entries(grids)) {
      for (const [i, state] of Object.entries(squares)) out.outreach.push(Rows.outreach(month, grid, Number(i), state));
    }
  }
  for (const list of MUST_LISTS) {
    for (const item of d.must[list]) out.must.push(Rows.must(list, item));
  }
  for (const p of d.projects) out.projects.push(Rows.project(p));
  for (const b of d.projectBlocks) out.project_blocks.push(Rows.projectBlock(b));
  for (const [blockId, days] of Object.entries(d.routineChecks)) {
    const block = d.projectBlocks.find((b) => b.id === blockId);
    if (!block) continue;
    for (const [date, at] of Object.entries(days)) {
      out.routine_checks.push(Rows.routineCheck(blockId, block.projectId, date, at));
    }
  }
  // Checks/notes may name habits that aren't in the list (renamed or removed
  // ids): give them a habit row so nothing is rejected.
  const known = new Set(out.habits.map((h) => h.id));
  for (const row of [...out.habit_checks, ...out.habit_notes]) {
    if (!known.has(row.habit_id)) {
      known.add(row.habit_id);
      out.habits.push({ id: row.habit_id, name: row.habit_id, position: out.habits.length, archived: true });
    }
  }
  return out;
}

// Apply one pulled row to the local data
function applyRow(table, row) {
  const d = Store.data;
  if (table === 'habits') {
    const h = { id: row.id, name: row.name, position: row.position, archived: row.archived };
    const i = d.habits.findIndex((x) => x.id === row.id);
    if (i < 0) d.habits.push(h);
    else d.habits[i] = h;
  } else if (table === 'habit_checks') {
    const day = Store.day(row.date, true);
    if (row.done) day.done[row.habit_id] = true;
    else delete day.done[row.habit_id];
    Store.prune(row.date);
  } else if (table === 'habit_notes') {
    const day = Store.day(row.date, true);
    if (row.note === null) delete day.notes[row.habit_id];
    else day.notes[row.habit_id] = row.note;
    Store.prune(row.date);
  } else if (table === 'todos') {
    for (const list of TODO_LISTS) d.todos[list] = d.todos[list].filter((t) => t.id !== row.id);
    const item = {
      id: row.id,
      text: row.text,
      created: row.created_on,
      doneOn: row.done_on,
      doneAt: row.done_at || null,
      position: row.position,
      parentId: row.parent_id,
      type: row.type || 'task',
      weight: row.weight || 'thin',
    };
    // Deleted, or checked on an earlier day (gone from the app, kept on the server)
    if (row.deleted || isExpired(row.list, item, todayKey())) return;
    const items = d.todos[row.list];
    items.push(item);
    items.sort((a, b) => a.position - b.position);
  } else if (table === 'sleep') {
    // Postgres sends times as "23:15:00"; no bedtime = deleted
    if (!row.bedtime) delete d.sleep[row.date];
    else d.sleep[row.date] = { bed: row.bedtime.slice(0, 5), wake: row.wake_time && row.wake_time.slice(0, 5) };
  } else if (table === 'mood') {
    // Rows from before 7_open_nights_and_moods.sql have no id: one per day
    const id = row.id || row.date;
    const list = (d.mood[row.date] || []).filter((e) => e.id !== id);
    if (!row.deleted) list.push({ id, time: row.time ? row.time.slice(0, 5) : null, mood: row.mood });
    if (list.length) d.mood[row.date] = Trackers.sortMoods(list);
    else delete d.mood[row.date];
  } else if (table === 'outreach') {
    Store.putSquare(row.month.slice(0, 7), row.grid, row.square, row.state);
  } else if (table === 'must') {
    for (const list of MUST_LISTS) d.must[list] = d.must[list].filter((t) => t.id !== row.id);
    if (row.deleted || !d.must[row.list]) return; // checked items stay for good
    const items = d.must[row.list];
    items.push({
      id: row.id,
      text: row.text,
      created: row.created_on,
      doneOn: row.done_on,
      doneAt: row.done_at || null,
      position: row.position,
    });
    items.sort((a, b) => a.position - b.position);
  } else if (table === 'projects') {
    d.projects = d.projects.filter((p) => p.id !== row.id);
    if (row.deleted) return;
    d.projects.push({
      id: row.id,
      kind: row.kind,
      name: row.name,
      subtitle: row.subtitle || '',
      deadline: row.deadline,
      goalId: row.goal_id,
      position: row.position,
      created: row.created_on,
    });
  } else if (table === 'project_blocks') {
    d.projectBlocks = d.projectBlocks.filter((b) => b.id !== row.id);
    if (row.deleted) {
      delete d.routineChecks[row.id]; // kept on the server
      return;
    }
    d.projectBlocks.push({
      id: row.id,
      projectId: row.project_id,
      type: row.type,
      weight: row.weight,
      text: row.text,
      section: row.section,
      position: row.position,
      due: row.due_on,
      repeat: row.repeat,
      created: row.created_on,
      doneOn: row.done_on,
      doneAt: row.done_at || null,
    });
  } else if (table === 'routine_checks') {
    const days = d.routineChecks[row.block_id] || (d.routineChecks[row.block_id] = {});
    if (row.done) days[row.date] = row.done_at || row.updated_at;
    else delete days[row.date];
    if (!Object.keys(days).length) delete d.routineChecks[row.block_id];
  }
}

/* ---------- Sync ---------- */

const Sync = {
  timer: null,
  retryMs: 0,
  running: false,
  again: false,
  onChange: () => {}, // pulled data changed the local data
  onSignedOut: () => {},

  // Record a local change; the row is pushed shortly
  queue(table, row) {
    row.updated_at = new Date().toISOString();
    Store.data.sync.pending[rowKey(table, row)] = { table, row };
    this.schedule(PUSH_DELAY_MS);
  },

  schedule(delay = 0) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), delay);
  },

  // Upload first, then download. One run at a time; a request made while
  // running runs again right after.
  async run() {
    if (!Auth.session || !navigator.onLine) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      if (Store.data.sync.user !== Auth.userId) await this.firstUpload();
      await this.push();
      await this.pull();
      this.retryMs = 0;
    } catch (e) {
      if (e instanceof AuthError) {
        this.onSignedOut();
      } else {
        // Offline or server trouble. navigator.onLine can claim "online"
        // without a working connection (and then never fire "online"), so
        // retry on a timer instead of waiting for the event.
        console.warn('[sync]', e.message);
        this.retryMs = Math.min(Math.max(this.retryMs * 2, RETRY_MIN_MS), RETRY_MAX_MS);
        if (!this.again) this.schedule(this.retryMs);
      }
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
    }
  },

  // Every local row, inserted where missing and never overwriting what the
  // server already has. Then pull everything.
  async firstUpload() {
    const rows = allRows();
    const userId = Auth.userId;
    const later = []; // tables the server doesn't have yet
    for (const table of Object.keys(TABLES)) {
      try {
        await this.upsert(table, rows[table], 'resolution=ignore-duplicates');
      } catch (e) {
        if (!isMissingTable(e)) throw e;
        later.push(table);
      }
    }
    const sync = Store.data.sync;
    sync.pending = {}; // all of it was just uploaded
    // Except those: queued, so they go up once the table exists
    for (const table of later) rows[table].forEach((row) => this.queue(table, row));
    sync.user = userId;
    sync.cursor = null;
    Store.save();
  },

  async push() {
    const pending = Store.data.sync.pending;
    for (const table of Object.keys(TABLES)) {
      const batch = Object.entries(pending).filter(([, p]) => p.table === table);
      if (!batch.length) continue;
      try {
        await this.upsert(table, batch.map(([, p]) => p.row), 'resolution=merge-duplicates');
      } catch (e) {
        if (!isMissingTable(e)) throw e;
        console.warn(`[sync] no table "${table}" yet: run its file in supabase/`);
        continue;
      }
      // Done, unless the row changed again while uploading
      for (const [key, p] of batch) {
        if (pending[key] && pending[key].row.updated_at === p.row.updated_at) delete pending[key];
      }
      Store.save();
    }
  },

  async upsert(table, rows, resolution) {
    const conflict = ['user_id', ...TABLES[table].key].join(',');
    for (let i = 0; i < rows.length; i += PAGE_SIZE) {
      const body = rows.slice(i, i + PAGE_SIZE).map((row) => ({ ...row, user_id: Auth.userId }));
      await rest(`${table}?on_conflict=${conflict}`, {
        method: 'POST',
        body,
        prefer: `${resolution},return=minimal`,
      });
    }
  },

  async pull() {
    const sync = Store.data.sync;
    const since = sync.cursor && new Date(Date.parse(sync.cursor) - PULL_OVERLAP_MS).toISOString();
    let cursor = sync.cursor;
    let changed = false;
    for (const [table, { order }] of Object.entries(TABLES)) {
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const filter = since ? `&synced_at=gt.${encodeURIComponent(since)}` : '';
        let rows;
        try {
          rows = await rest(
            `${table}?select=*${filter}&order=synced_at,${order}&limit=${PAGE_SIZE}&offset=${offset}`);
        } catch (e) {
          if (!isMissingTable(e)) throw e;
          break;
        }
        for (const row of rows) {
          if (!cursor || newer(row.synced_at, cursor)) cursor = row.synced_at;
          const key = rowKey(table, row);
          const mine = sync.pending[key];
          if (mine && !newer(row.updated_at, mine.row.updated_at)) continue; // local change is newer
          delete sync.pending[key];
          applyRow(table, row);
          changed = true;
        }
        if (rows.length < PAGE_SIZE) break;
      }
    }
    sync.cursor = cursor;
    Store.save();
    if (changed) this.onChange();
  },

  init() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.schedule();
    });
    window.addEventListener('online', () => this.schedule());
    window.addEventListener('pageshow', () => this.schedule());
    setInterval(() => {
      if (document.visibilityState === 'visible') this.schedule();
    }, PULL_EVERY_MS);
  },
};
