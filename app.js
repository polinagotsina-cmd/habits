'use strict';

/* ==========================================================================
   Jade! — app logic
   Data lives in localStorage under STORAGE_KEY:
     {
       version: 3,
       habits: [{ id, name, position, archived }],
       days: { "YYYY-MM-DD": { done: { id: true }, notes: { id: "text" } } },
       todos: { today: [item], longterm: [item], goals: [item] },
       sleep: { "YYYY-MM-DD": { bed: "HH:MM", wake: "HH:MM" | null } }, // day of waking up; null = still open
       mood: { "YYYY-MM-DD": [{ id, time: "HH:MM" | null, mood }] }, // sorted by time
         // mood: "happy" | "okay" | "meh" | "calm" | "sad" | "angry" | "anxious" | "tired"
       outreach: { "YYYY-MM": { offers: { index: state }, responses: { index: state } } },
         // Clients (Projects > Work): one square per message; state "sent" | "replied" (empty ones left out)
       must: { films: [item], series: [item], travel: [item], buy: [item] },
         // Must-Be lists (table "must"); checked items are kept for good
       projects: [{ id, kind: "personal" | "work", name, subtitle, deadline: "YYYY-MM-DD" | null,
                    goalId, position, created }],
       projectBlocks: [{ id, projectId, type, weight, text, section, position,
                         due: "YYYY-MM-DD" | null, repeat: "daily" | "mon,fri" | null,
                         created, doneOn, doneAt }],   // see projects.js
       routineChecks: { blockId: { "YYYY-MM-DD": doneAt } },   // a routine done on a day

       ui: { openGoals: [id], openProjects: [id], todoTab: "todo" | "trackers" | "must",
             projectsTab: "personal" | "work" },   // this device only, not synced
       sync: { pending: { key: { table, row } }, cursor, user }
     }
   item = { id, text, created: "YYYY-MM-DD", doneOn: "YYYY-MM-DD" | null,
            doneAt: ISO time | null, position, parentId,
            type: "task" | "text", weight: "thin" | "regular" }.
   In the goals list, items without a parentId are goals; the others are
   that goal's blocks (text lines and tasks).
   Every change also goes through Sync.queue (sync.js) to Supabase; this
   local copy is what the app renders, so it opens instantly and offline.
   Older versions are upgraded on load by adding fields; nothing is lost.
   ========================================================================== */

// The habit list before the first sync; Store.data.habits after that.
// Ids are what get stored.
const DEFAULT_HABITS = [
  { id: 'sport', name: 'Sport' },
  { id: 'language', name: 'Language' },
  { id: 'blog', name: 'Blog/Clients' },
  { id: 'design', name: 'Design/Code' },
  { id: 'smartass', name: 'Smartart' },
];

let HABITS = []; // active habits in display order, see refreshHabits()

const STORAGE_KEY = 'habits.v1'; // name kept so existing data stays put
const TODO_LISTS = ['today', 'longterm', 'goals'];
const TASK_LISTS = ['today', 'longterm']; // plain lists; goals are their own thing
const MUST_LISTS = ['films', 'series', 'travel', 'buy']; // Must-Be, stored in the "must" table
const isMust = (list) => MUST_LISTS.includes(list);
const WELCOME_MS = 1500;
const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_PX = 10;
const COMPLETE_DELAY_MS = 400; // time to see the checkmark before the card leaves

// Card exit/enter animation
const EXIT_MS = 600; // fade, desaturate, shrink and drift away
const FLIP_MS = 500; // cards below slide into place
const FLIP_STAGGER_MS = 30; // per following card
const FLIP_OVERLAP_MS = 150; // slide starts this long before the exit ends
const ENTER_DELAY_MS = 250; // returning card fades in after room starts opening
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const GONE_TRANSFORM = 'translate(12px, -10px) scale(0.9)';
const GONE_BACKGROUND = 'rgba(238, 238, 238, 0)'; // yellow fades toward transparent grey

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

// Statistics: radar spokes run clockwise from the top in this order, filters
// left to right. Habits missing from a list are appended, so new ones show up.
const RADAR_ORDER = ['design', 'language', 'blog', 'smartass', 'sport'];
const FILTER_ORDER = ['sport', 'language', 'blog', 'smartass', 'design'];
const RADAR = { width: 390, height: 320, r: 130, labelGap: 8 }; // SVG units
const TIP_GAP = 6;

const CHECK_SVG =
  '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.6 9.5 3.6" ' +
  'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const $ = (sel) => document.querySelector(sel);

/* ---------- Dates (always local time) ---------- */

const pad = (n) => String(n).padStart(2, '0');

function toKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}

// Monday..Sunday of the week containing `key`
function weekKeys(key) {
  const mondayOffset = (fromKey(key).getDay() + 6) % 7;
  const monday = addDays(key, -mondayOffset);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

// "MON, 26 OCT"
function formatHeading(key) {
  const d = fromKey(key);
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// For testing: ?today=YYYY-MM-DD pretends that date is today.
const TODAY_OVERRIDE = (() => {
  const v = new URLSearchParams(location.search).get('today');
  return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null;
})();

function todayKey() {
  return TODAY_OVERRIDE || toKey(new Date());
}

// For testing: ?time=HH:MM pretends that is the time of day.
const TIME_OVERRIDE = (() => {
  const v = new URLSearchParams(location.search).get('time');
  return /^\d{2}:\d{2}$/.test(v || '') ? v : null;
})();

// "08:14"
function nowTime() {
  if (TIME_OVERRIDE) return TIME_OVERRIDE;
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------- Storage ---------- */

const Store = {
  data: null,

  load() {
    this.data = { version: 2, days: {} };
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (parsed && parsed.days && typeof parsed.days === 'object') this.data = parsed;
    } catch (e) { /* fall through to empty data */ }
    this.migrate();
  },

  // v1 -> v2: add the to-do lists. v2 -> v3: add the habit list, item
  // positions and the sync state. Existing data is never touched.
  migrate() {
    const d = this.data;
    if (!d.todos || typeof d.todos !== 'object') d.todos = {};
    for (const name of TODO_LISTS) {
      if (!Array.isArray(d.todos[name])) d.todos[name] = [];
      d.todos[name].forEach((item, i) => {
        if (typeof item.position !== 'number') item.position = i;
        if (item.parentId === undefined) item.parentId = null;
        if (item.doneAt === undefined) item.doneAt = null;
        if (!item.type) item.type = 'task';
        if (!item.weight) item.weight = 'thin';
      });
    }
    if (!d.sleep || typeof d.sleep !== 'object') d.sleep = {};
    if (!d.mood || typeof d.mood !== 'object') d.mood = {};
    if (!d.outreach || typeof d.outreach !== 'object') d.outreach = {};
    if (!d.must || typeof d.must !== 'object') d.must = {};
    for (const name of MUST_LISTS) {
      if (!Array.isArray(d.must[name])) d.must[name] = [];
    }
    // One mood per day -> a list of entries; the old one keeps the date as id
    for (const [date, mood] of Object.entries(d.mood)) {
      if (typeof mood === 'string') d.mood[date] = [{ id: date, time: null, mood }];
    }
    if (!Array.isArray(d.projects)) d.projects = [];
    if (!Array.isArray(d.projectBlocks)) d.projectBlocks = [];
    if (!d.routineChecks || typeof d.routineChecks !== 'object') d.routineChecks = {};
    if (!d.ui || typeof d.ui !== 'object') d.ui = {};
    if (!Array.isArray(d.ui.openGoals)) d.ui.openGoals = [];
    if (!Array.isArray(d.ui.openProjects)) d.ui.openProjects = [];
    // Clients used to be a tab next to Trackers; it's Projects > Work now
    if (!d.ui.projectsTab) d.ui.projectsTab = d.ui.trackersTab === 'clients' ? 'work' : 'personal';
    if (!d.ui.todoTab) d.ui.todoTab = 'todo';
    delete d.ui.trackersTab;
    if (!Array.isArray(d.habits)) {
      d.habits = DEFAULT_HABITS.map((h, i) => ({ ...h, position: i, archived: false }));
    }
    if (!d.sync || typeof d.sync !== 'object') d.sync = {};
    if (!d.sync.pending || typeof d.sync.pending !== 'object') d.sync.pending = {};
    if (d.sync.cursor === undefined) d.sync.cursor = null;
    if (d.sync.user === undefined) d.sync.user = null;
    // Unsent mood changes from the one-per-day version
    for (const [key, p] of Object.entries(d.sync.pending)) {
      if (p.table !== 'mood' || p.row.id) continue;
      delete d.sync.pending[key];
      const row = { ...p.row, id: p.row.date, time: null, deleted: false };
      d.sync.pending[`mood:${row.id}`] = { table: 'mood', row };
    }
    d.version = Math.max(d.version || 1, 3);
  },

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch (e) { /* storage full or unavailable */ }
  },

  day(key, create = false) {
    let day = this.data.days[key];
    if (!day && create) {
      day = this.data.days[key] = { done: {}, notes: {} };
    }
    return day;
  },

  // Drop empty day records so storage only holds real data
  prune(key) {
    const day = this.data.days[key];
    if (day && !Object.keys(day.done).length && !Object.keys(day.notes).length) {
      delete this.data.days[key];
    }
  },

  isDone(key, id) {
    const day = this.day(key);
    return !!(day && day.done[id]);
  },

  setDone(key, id, done) {
    const day = this.day(key, true);
    if (done) day.done[id] = true;
    else delete day.done[id];
    this.prune(key);
    Sync.queue('habit_checks', Rows.check(key, id, done));
    this.save();
  },

  // Renames in place: the id (and so every check, note and streak) stays.
  renameHabit(id, name) {
    const habit = this.data.habits.find((h) => h.id === id);
    if (!habit || !name || habit.name === name) return;
    habit.name = name;
    Sync.queue('habits', Rows.habit(habit));
    this.save();
  },

  // wake = null: an open night (bedtime only). bed = null: delete the night.
  setSleep(key, bed, wake = null) {
    if (bed) this.data.sleep[key] = { bed, wake };
    else delete this.data.sleep[key];
    Sync.queue('sleep', Rows.sleep(key, this.data.sleep[key] || null));
    this.save();
  },

  addMood(key, mood, time) {
    const entry = { id: newId(), time, mood };
    this.data.mood[key] = Trackers.sortMoods([...(this.data.mood[key] || []), entry]);
    Sync.queue('mood', Rows.mood(key, entry));
    this.save();
  },

  deleteMood(key, id) {
    const list = this.data.mood[key] || [];
    const entry = list.find((e) => e.id === id);
    if (!entry) return;
    const rest = list.filter((e) => e !== entry);
    if (rest.length) this.data.mood[key] = rest;
    else delete this.data.mood[key];
    Sync.queue('mood', Rows.mood(key, entry, true));
    this.save();
  },

  // A Clients square: state 'empty' removes it (and an emptied grid/month)
  putSquare(month, grid, index, state) {
    const all = this.data.outreach;
    const squares = ((all[month] || (all[month] = {}))[grid] || (all[month][grid] = {}));
    if (state === 'empty') delete squares[index];
    else squares[index] = state;
    if (!Object.keys(squares).length) delete all[month][grid];
    if (!Object.keys(all[month]).length) delete all[month];
  },

  setSquare(month, grid, index, state) {
    this.putSquare(month, grid, index, state);
    Sync.queue('outreach', Rows.outreach(month, grid, index, state));
    this.save();
  },

  earliestKey() {
    let min = null;
    for (const k of Object.keys(this.data.days)) if (min === null || k < min) min = k;
    return min;
  },

  // A day's own note wins (an empty string means "cleared on that day").
  // Otherwise the note carries over from the previous day — unless the habit
  // was done on that previous day, which ends the note.
  getNote(key, id) {
    const earliest = this.earliestKey();
    let k = key;
    while (earliest !== null && k >= earliest) {
      const day = this.day(k);
      if (day && Object.prototype.hasOwnProperty.call(day.notes, id)) return day.notes[id];
      const prev = addDays(k, -1);
      if (this.isDone(prev, id)) return '';
      k = prev;
    }
    return '';
  },

  setNote(key, id, text) {
    const day = this.day(key, true);
    delete day.notes[id];
    // Only store an own note if it differs from what would carry over
    if (this.getNote(key, id) !== text) day.notes[id] = text;
    Sync.queue('habit_notes', Rows.note(key, id, id in day.notes ? day.notes[id] : null));
    this.prune(key);
    this.save();
  },

  /* ----- To-do lists ----- */

  // To-do lists and Must-Be lists share these helpers; only where they're
  // kept and which table they sync to differ.
  lists(list) {
    return isMust(list) ? this.data.must : this.data.todos;
  },

  todos(list) {
    return this.lists(list)[list];
  },

  todo(list, id) {
    return this.todos(list).find((t) => t.id === id);
  },

  // fields: parentId (a goal's id, for its blocks), type, weight
  addTodo(list, text, fields = {}) {
    const parentId = fields.parentId || null;
    const siblings = this.todos(list).filter((t) => t.parentId === parentId);
    const item = {
      id: newId(),
      text,
      created: currentDay,
      doneOn: null,
      doneAt: null,
      position: Math.max(-1, ...siblings.map((t) => t.position)) + 1,
      parentId,
      type: fields.type || 'task',
      weight: fields.weight || 'thin',
    };
    this.todos(list).push(item);
    queueTodo(list, item);
    this.save();
    return item;
  },

  setTodoDone(list, id, done) {
    const item = this.todo(list, id);
    if (!item) return;
    item.doneOn = done ? currentDay : null;
    item.doneAt = done ? new Date().toISOString() : null;
    queueTodo(list, item);
    this.save();
  },

  // fields: any of text, type, weight, doneOn, doneAt
  updateTodo(list, id, fields) {
    const item = this.todo(list, id);
    if (!item) return;
    Object.assign(item, fields);
    queueTodo(list, item);
    this.save();
  },

  // Removing a goal removes its blocks too
  removeTodo(list, id) {
    const gone = this.todos(list).filter((t) => t.id === id || t.parentId === id);
    for (const item of gone) queueTodo(list, item, true);
    this.lists(list)[list] = this.todos(list).filter((t) => !gone.includes(t));
    this.save();
  },

  // Gives `id` a position between its neighbours in `ids` (the new order of
  // the items it was dragged among), so only one row changes. Equal
  // positions (old data) leave no room in between: then renumber them all.
  reposition(list, id, ids) {
    this.placeAmong(ids.map((x) => this.todo(list, x)), ids.indexOf(id), (t) => queueTodo(list, t));
  },

  // items[i] gets a position between its neighbours in items
  placeAmong(items, i, queue) {
    if (i < 0 || items.some((t) => !t)) return;
    const prev = items[i - 1];
    const next = items[i + 1];
    let pos;
    if (prev && next) pos = (prev.position + next.position) / 2;
    else if (prev) pos = prev.position + 1;
    else if (next) pos = next.position - 1;
    else return;
    if ((prev && pos <= prev.position) || (next && pos >= next.position)) {
      items.forEach((t, k) => {
        if (t.position === k) return;
        t.position = k;
        queue(t);
      });
    } else {
      items[i].position = pos;
      queue(items[i]);
    }
    this.save();
  },

  /* ----- Goals ----- */

  goals() {
    return this.todos('goals').filter((t) => !t.parentId);
  },

  blocks(goalId) {
    return this.todos('goals').filter((t) => t.parentId === goalId).sort(byPosition);
  },

  isGoalOpen(id) {
    return this.data.ui.openGoals.includes(id);
  },

  setGoalOpen(id, open) {
    const ids = this.data.ui.openGoals.filter((x) => x !== id);
    if (open) ids.push(id);
    this.data.ui.openGoals = ids;
    this.save();
  },

  // A goal is done when it has at least one task and all of them are
  // checked. Stored on the goal (done_on/done_at) so other clients see it.
  // Returns whether it changed; a goal that just got done is closed.
  updateGoalDone(id) {
    const goal = this.todo('goals', id);
    if (!goal || goal.parentId) return false;
    const tasks = this.blocks(id).filter((b) => b.type === 'task');
    if (!tasks.length && isLegacyDone(goal)) return false; // see isExpired
    const done = tasks.length > 0 && tasks.every((t) => t.doneOn);
    if (done === !!goal.doneOn) return false;
    goal.doneOn = done ? currentDay : null;
    goal.doneAt = done ? new Date().toISOString() : null;
    if (done) this.setGoalOpen(id, false);
    Sync.queue('todos', Rows.todo('goals', goal));
    this.save();
    return true;
  },

  // After pulled changes: tasks may have changed on another device
  updateGoals() {
    for (const goal of this.goals()) this.updateGoalDone(goal.id);
    const ids = new Set(this.goals().map((g) => g.id));
    this.data.ui.openGoals = this.data.ui.openGoals.filter((id) => ids.has(id));
  },

  /* ----- Projects (see projects.js for the math) ----- */

  projects(kind) {
    return this.data.projects.filter((p) => p.kind === kind).sort(byPosition);
  },

  project(id) {
    return this.data.projects.find((p) => p.id === id);
  },

  // fields: name, subtitle, deadline
  addProject(kind, fields) {
    const siblings = this.projects(kind);
    const project = {
      id: newId(),
      kind,
      name: fields.name,
      subtitle: fields.subtitle || '',
      deadline: fields.deadline || null,
      goalId: null,
      position: Math.max(-1, ...siblings.map((p) => p.position)) + 1,
      created: currentDay,
    };
    this.data.projects.push(project);
    Sync.queue('projects', Rows.project(project));
    this.save();
    return project;
  },

  // fields: any of name, subtitle, deadline, goalId
  updateProject(id, fields) {
    const project = this.project(id);
    if (!project) return;
    Object.assign(project, fields);
    Sync.queue('projects', Rows.project(project));
    this.save();
  },

  // Its blocks go too. Routine history stays on the server.
  removeProject(id) {
    const project = this.project(id);
    if (!project) return;
    for (const block of this.pblocks(id)) {
      Sync.queue('project_blocks', Rows.projectBlock(block, true));
      delete this.data.routineChecks[block.id];
    }
    this.data.projectBlocks = this.data.projectBlocks.filter((b) => b.projectId !== id);
    this.data.projects = this.data.projects.filter((p) => p !== project);
    Sync.queue('projects', Rows.project(project, true));
    this.setProjectOpen(id, false);
    this.save();
  },

  isProjectOpen(id) {
    return this.data.ui.openProjects.includes(id);
  },

  setProjectOpen(id, open) {
    const ids = this.data.ui.openProjects.filter((x) => x !== id);
    if (open) ids.push(id);
    this.data.ui.openProjects = ids;
    this.save();
  },

  // A project's blocks in position order
  pblocks(projectId) {
    return this.data.projectBlocks.filter((b) => b.projectId === projectId).sort(byPosition);
  },

  pblock(id) {
    return this.data.projectBlocks.find((b) => b.id === id);
  },

  // block: { type, weight, text, due, repeat }; added at the end
  addPBlock(projectId, block) {
    const siblings = this.pblocks(projectId);
    const item = {
      id: newId(),
      projectId,
      type: block.type,
      weight: block.weight,
      text: block.text,
      section: null,
      position: Math.max(-1, ...siblings.map((b) => b.position)) + 1,
      due: block.due || null,
      repeat: block.repeat || null,
      created: currentDay,
      doneOn: null,
      doneAt: null,
    };
    this.data.projectBlocks.push(item);
    Sync.queue('project_blocks', Rows.projectBlock(item));
    this.save();
    return item;
  },

  // fields: any of text, type, weight, due, repeat, doneOn, doneAt
  updatePBlock(id, fields) {
    const item = this.pblock(id);
    if (!item) return;
    Object.assign(item, fields);
    Sync.queue('project_blocks', Rows.projectBlock(item));
    this.save();
  },

  removePBlock(id) {
    const item = this.pblock(id);
    if (!item) return;
    Sync.queue('project_blocks', Rows.projectBlock(item, true));
    this.data.projectBlocks = this.data.projectBlocks.filter((b) => b !== item);
    delete this.data.routineChecks[id];
    this.save();
  },

  repositionPBlock(id, ids) {
    this.placeAmong(ids.map((x) => this.pblock(x)), ids.indexOf(id),
      (b) => Sync.queue('project_blocks', Rows.projectBlock(b)));
  },

  // Each block's section (the heading above it) is stored for other
  // clients: keep it right after headings change or blocks move
  resection(projectId) {
    const blocks = this.pblocks(projectId);
    const sections = Projects.sectionsOf(blocks);
    let changed = false;
    for (const b of blocks) {
      const section = sections[b.id] || null;
      if ((b.section || null) === section) continue;
      b.section = section;
      Sync.queue('project_blocks', Rows.projectBlock(b));
      changed = true;
    }
    if (changed) this.save();
  },

  // A routine's checks by day, or null
  checks(blockId) {
    return this.data.routineChecks[blockId] || null;
  },

  // A routine counts as done on the day it's checked; a one-off task once
  isPTaskDone(block, day = currentDay) {
    if (!block.repeat) return !!block.doneOn;
    const checks = this.checks(block.id);
    return !!(checks && checks[day]);
  },

  // A routine is checked for today only (its history is kept by day)
  setPTaskDone(id, done, day = currentDay) {
    const block = this.pblock(id);
    if (!block || block.type !== 'task') return;
    const at = done ? new Date().toISOString() : null;
    if (block.repeat) {
      const days = this.data.routineChecks[id] || (this.data.routineChecks[id] = {});
      if (done) days[day] = at;
      else delete days[day];
      if (!Object.keys(days).length) delete this.data.routineChecks[id];
      Sync.queue('routine_checks', Rows.routineCheck(id, block.projectId, day, at));
    } else {
      block.doneOn = done ? day : null;
      block.doneAt = at;
      Sync.queue('project_blocks', Rows.projectBlock(block));
    }
    this.save();
  },

  // Today and Long term: checked items stay for the rest of their day and
  // are gone from the next day on; unchecked ones carry over. Goals and
  // their blocks stay. Local only: the server keeps them as history.
  purgeTodos(key) {
    let changed = false;
    for (const name of TODO_LISTS) {
      const kept = this.todos(name).filter((t) => !isExpired(name, t, key));
      if (kept.length !== this.todos(name).length) {
        this.data.todos[name] = kept;
        changed = true;
      }
    }
    if (changed) this.save();
  },
};

// A to-do or Must-Be item changed: send it to its table
function queueTodo(list, item, deleted = false) {
  if (isMust(list)) Sync.queue('must', Rows.must(list, item, deleted));
  else Sync.queue('todos', Rows.todo(list, item, deleted));
}

const byPosition = (a, b) => a.position - b.position;
// Checked longest ago first, so a newly checked item lands at the very bottom
const byEarliestDone = (a, b) => (a.doneAt || '').localeCompare(b.doneAt || '') || byPosition(a, b);
// Most recently checked first (items checked before done_at existed last)
const byLatestDone = (a, b) => (b.doneAt || '').localeCompare(a.doneAt || '') || byPosition(a, b);

// Before goals had tasks, a goal was checked like a to-do (no done_at) and
// disappeared the next day. Those keep doing that.
function isLegacyDone(item) {
  return !item.parentId && !!item.doneOn && !item.doneAt;
}

// Gone from the app from the day after it was checked
function isExpired(list, item, today) {
  if (!item.doneOn || item.doneOn >= today) return false;
  return list !== 'goals' || isLegacyDone(item);
}

/* ---------- State & elements ---------- */

let currentDay = null; // the "YYYY-MM-DD" currently rendered

const els = {
  welcome: $('#welcome'),
  welcomeTitle: $('.welcome__title'),
  heading: $('#today-heading'),
  list: $('#today-list'),
  allDone: $('#all-done'),
  week: $('.week'),
  grid: $('#week-grid'),
  weekTotal: $('#week-total'),
  monthPrev: $('#stats-prev'),
  monthNext: $('#stats-next'),
  monthName: $('#stats-month-name'),
  monthTotal: $('#stats-month-total'),
  radar: $('#radar'),
  radarTip: $('#radar .chart-tip'),
  filters: $('#bar-filters'),
  bars: $('#bars'),
  barsScroll: $('#bars .bars__scroll'),
  barTip: $('#bars .chart-tip'),
  login: $('#login'),
  loginForm: $('#login form'),
  loginError: $('#login .login__error'),
};

/* ---------- Welcome screen ---------- */

function initWelcome() {
  let timer = null;
  const hide = () => {
    clearTimeout(timer);
    els.welcome.classList.add('is-hidden');
  };
  timer = setTimeout(hide, WELCOME_MS);
  els.welcome.addEventListener('click', (e) => {
    e.preventDefault();
    hide();
  });
}

/* ---------- Today list ---------- */

// animate: false rebuilds the list instantly (launch, day change);
// true diffs it so cards leave and come back smoothly (week grid taps).
function renderToday({ animate = false } = {}) {
  els.heading.textContent = formatHeading(currentDay);
  const wanted = HABITS.filter((h) => !Store.isDone(currentDay, h.id));

  if (!animate) {
    els.list.replaceChildren(...wanted.map(createCard));
    updateAllDone();
    return;
  }

  const existing = new Map();
  for (const li of els.list.children) {
    if (!li._leaving) existing.set(li.dataset.id, li);
  }

  for (const [id, li] of existing) {
    if (!wanted.some((h) => h.id === id)) leaveCard(li);
  }

  // Insert returning cards in one FLIP so everything below slides down
  // to make room, then fade the new cards in.
  const fresh = [];
  flip(() => {
    let prev = null;
    for (const habit of wanted) {
      let li = existing.get(habit.id);
      if (li) {
        // Unchecked (via the grid) while still showing its checkmark
        if (li.classList.contains('is-done')) {
          clearTimeout(li._leaveTimer);
          li.classList.remove('is-done');
        }
        if (!li.querySelector('.habit__input')) renderNote(li, habit);
      } else {
        li = createCard(habit);
        if (prev) prev.after(li);
        else els.list.prepend(li);
        fresh.push(li);
      }
      prev = li;
    }
    updateAllDone(true);
  });
  fresh.forEach((li) => fadeIn(li, ENTER_DELAY_MS));
}

// With animate, call this inside flip() so the section below slides once.
// Cards already taken out of the flow (fading ghosts) don't count.
function updateAllDone(animate = false) {
  const el = els.allDone;
  const show = ![...els.list.children].some((li) => !li._detached);
  const shown = !el.hidden && !el._leaving;
  if (show === shown) return;
  resetAllDone();
  if (!animate) {
    el.hidden = !show;
  } else if (show) {
    el.hidden = false;
    fadeIn(el, FLIP_OVERLAP_MS);
  } else {
    el._leaving = true;
    detach(el);
    fadeOut(el).then(() => {
      if (el._leaving) {
        resetAllDone();
        el.hidden = true;
      }
    });
  }
}

function resetAllDone() {
  const el = els.allDone;
  el.getAnimations().forEach((a) => a.cancel());
  el.removeAttribute('style');
  el._leaving = false;
  el._detached = false;
}

/* ---------- Enter / leave animations ----------
   Leave: the card loses its colour, fades, shrinks and drifts up-right.
   ~150ms before it's fully gone it's taken out of the layout (it keeps
   fading as an absolutely positioned ghost) and everything below slides up
   with FLIP: measure, change the DOM, measure again, then animate a
   transform from the old position back to 0. Only transform/opacity animate.
   Enter: the cards below slide down (FLIP), then the card fades in.
   Always the full animation: the OS reduced-motion setting is deliberately
   ignored (personal app). */

// The "visible" and "gone" looks; cards also fade their yellow to grey
function lookFrames(el) {
  const shown = { opacity: 1, transform: 'none', filter: 'grayscale(0)' };
  const gone = { opacity: 0, transform: GONE_TRANSFORM, filter: 'grayscale(1)' };
  if (el.classList.contains('habit')) {
    shown.backgroundColor = getComputedStyle(el).backgroundColor;
    gone.backgroundColor = GONE_BACKGROUND;
  }
  return { shown, gone };
}

function fadeOut(el) {
  const { shown, gone } = lookFrames(el);
  return el.animate([shown, gone], { duration: EXIT_MS, easing: EASE_OUT, fill: 'forwards' }).finished;
}

// The backwards fill applies the hidden look immediately, during the delay
function fadeIn(el, delay) {
  const { shown, gone } = lookFrames(el);
  return el.animate([gone, shown], { duration: EXIT_MS, delay, easing: EASE_OUT, fill: 'backwards' }).finished;
}

// Take an element out of the flow without moving it visually
function detach(el) {
  el._detached = true;
  const { offsetTop, offsetLeft, offsetWidth } = el;
  Object.assign(el.style, {
    position: 'absolute',
    top: `${offsetTop}px`,
    left: `${offsetLeft}px`,
    width: `${offsetWidth}px`,
    margin: '0',
    pointerEvents: 'none',
  });
}

// Everything that can shift when the Today list changes, top to bottom
function flipTargets() {
  const targets = [...els.list.children].filter((li) => !li._leaving);
  if (!els.allDone.hidden && !els.allDone._leaving) targets.push(els.allDone);
  targets.push(els.week);
  return targets;
}

// targets: everything that can shift, top to bottom (default: the Today list)
function flip(mutate, targets = flipTargets) {
  const before = new Map();
  for (const el of targets()) {
    before.set(el, el.getBoundingClientRect().top); // visual position, mid-slide included
    if (el._flip) el._flip.cancel();
  }

  mutate();

  let moved = 0;
  for (const el of targets()) {
    if (!before.has(el)) continue; // newly inserted: fades in instead
    const dy = before.get(el) - el.getBoundingClientRect().top;
    if (Math.abs(dy) < 0.5) continue;
    // Backwards fill puts the element back at its old spot in this same
    // frame, so nothing visibly moves before the slide starts.
    el._flip = el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
      duration: FLIP_MS, delay: moved * FLIP_STAGGER_MS, easing: EASE_OUT, fill: 'backwards',
    });
    moved++;
  }
}

function leaveCard(li) {
  if (li._leaving) return;
  li._leaving = true;
  clearTimeout(li._leaveTimer);
  const faded = fadeOut(li);
  const slideAt = EXIT_MS - FLIP_OVERLAP_MS;
  setTimeout(() => {
    if (!li.isConnected) return; // list was rebuilt meanwhile (day change)
    // One layout change: the card leaves the flow and, if it was the last
    // one, "All done" takes its place, so the week section moves only once.
    flip(() => {
      detach(li);
      updateAllDone(true);
    });
    faded.then(() => li.remove());
  }, slideAt);
}

function createCard(habit) {
  const li = document.createElement('li');
  li.className = 'habit';
  li.dataset.id = habit.id;
  li.innerHTML = `
    <div class="habit__row">
      <button class="check" type="button" aria-label="Mark ${habit.name} done">${CHECK_SVG}</button>
      <div class="habit__name"></div>
    </div>
    <div class="habit__note"></div>`;
  li.querySelector('.habit__name').textContent = habit.name;
  renderNote(li, habit);
  attachCardGestures(li, habit);
  return li;
}

function renderNote(li, habit) {
  const noteEl = li.querySelector('.habit__note');
  const note = Store.getNote(currentDay, habit.id);
  noteEl.textContent = note;
  noteEl.hidden = !note;
}

// Tap on the circle = complete. Tap on the name = rename.
// Long press anywhere on the card = edit note.
function attachCardGestures(li, habit) {
  attachPressGestures(li, {
    inputSelector: '.habit__input, .habit__rename',
    onLongPress: () => openNoteEditor(li, habit),
    onClick: (e) => {
      if (e.target.closest('.check')) toggleCard(li, habit);
      else if (e.target.closest('.habit__name')) openNameEditor(li, habit);
    },
  });
}

// The name turns into a field in place; Enter or tapping away saves,
// Escape or an empty field keeps the old name.
function openNameEditor(li, habit) {
  if (li.querySelector('.habit__rename')) return;
  const nameEl = li.querySelector('.habit__name');

  const input = document.createElement('input');
  input.className = 'habit__rename';
  input.type = 'text';
  input.value = habit.name;
  input.setAttribute('enterkeyhint', 'done');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('aria-label', `Rename ${habit.name}`);

  nameEl.hidden = true;
  nameEl.after(input);
  input.focus(); // inside the tap, so iOS shows the keyboard
  input.select();

  let closed = false;
  const close = (save) => {
    if (closed) return;
    closed = true;
    const name = input.value.trim();
    input.remove();
    nameEl.hidden = false;
    if (!save || !name || name === habit.name) return;
    Store.renameHabit(habit.id, name);
    refreshHabits();
    habit.name = name; // the card's own copy
    nameEl.textContent = name;
    li.querySelector('.check').setAttribute('aria-label', `Mark ${name} done`);
    renderWeek();
    renderStats();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Escape') {
      close(false);
    }
  });
  input.addEventListener('blur', () => close(true));
}

// Shared by habit cards, to-do items and goals. A fired long press swallows
// the following click, so the two never overlap. The editor it opens is
// found with inputSelector and focused when the press ends.
// drag (optional): returns a Drag config, or false when the item can't move
// right now. With one, the long press waits: moving drags, releasing in
// place opens the editor.
function attachPressGestures(el, { inputSelector, onLongPress, onClick, drag }) {
  let pressTimer = null;
  let longPressed = false;
  let held = null; // the Drag config while held, before moving
  let startX = 0;
  let startY = 0;

  const cancelPress = () => {
    clearTimeout(pressTimer);
    pressTimer = null;
    el.classList.remove('is-pressing');
  };
  const setHeld = (cfg) => {
    held = cfg;
    el.classList.toggle('is-held', !!cfg); // pulled changes wait for it (onRemoteChange)
  };

  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest(inputSelector)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    longPressed = false;
    setHeld(null);
    startX = e.clientX;
    startY = e.clientY;
    cancelPress();
    el.classList.add('is-pressing');
    const { pointerId } = e;
    pressTimer = setTimeout(() => {
      pressTimer = null;
      longPressed = true;
      el.classList.remove('is-pressing');
      setHeld(drag ? drag() : null);
      if (!held) {
        onLongPress();
        return;
      }
      // Keep getting this pointer's events when it leaves the item
      try { el.setPointerCapture(pointerId); } catch (err) { /* already up */ }
    }, LONG_PRESS_MS);
  });

  const moveTo = (e, x, y) => {
    const moved = Math.hypot(x - startX, y - startY) > LONG_PRESS_MOVE_PX;
    if (pressTimer && moved) cancelPress();
    if (held && moved) {
      const cfg = held;
      setHeld(null);
      Drag.start(cfg, e, startY);
    }
  };
  el.addEventListener('pointermove', (e) => moveTo(e, e.clientX, e.clientY));

  // While held, a finger move must drag rather than scroll. preventDefault
  // here is what stops iOS from scrolling (and cancelling the pointer).
  el.addEventListener('touchmove', (e) => {
    if (!held && !Drag.active) return;
    e.preventDefault();
    const t = e.touches[0];
    if (held && t) moveTo(e, t.clientX, t.clientY);
  }, { passive: false });

  el.addEventListener('pointerup', () => {
    cancelPress();
    if (held) {
      setHeld(null);
      onLongPress();
    }
    if (longPressed) focusEditor(el, inputSelector);
  });
  el.addEventListener('pointercancel', () => {
    cancelPress();
    setHeld(null);
  });
  el.addEventListener('pointerleave', () => {
    if (!held) cancelPress();
  });

  // iOS only shows the keyboard when focus() runs inside a user gesture,
  // so focus the editor on the touchend that finishes the long press.
  el.addEventListener('touchend', (e) => {
    if (!longPressed) return;
    e.preventDefault(); // also suppresses the synthetic click
    focusEditor(el, inputSelector);
  }, { passive: false });

  el.addEventListener('click', (e) => {
    if (longPressed) {
      longPressed = false;
      return;
    }
    if (!e.target.closest(inputSelector)) onClick(e);
  });

  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

function toggleCard(li, habit) {
  if (li._leaving) return;

  // Tapping again within the delay undoes the check
  if (li.classList.contains('is-done')) {
    clearTimeout(li._leaveTimer);
    li.classList.remove('is-done');
    Store.setDone(currentDay, habit.id, false);
    renderWeek();
    renderStats();
    return;
  }

  Store.setDone(currentDay, habit.id, true);
  li.classList.add('is-done');
  li.querySelector('.check').setAttribute('aria-label', `Undo ${habit.name}`);
  renderWeek();
  renderStats();
  li._leaveTimer = setTimeout(() => leaveCard(li), COMPLETE_DELAY_MS);
}

/* ---------- Note editor ---------- */

function openNoteEditor(li, habit) {
  if (li.querySelector('.habit__input')) return;
  const day = currentDay;
  const noteEl = li.querySelector('.habit__note');

  const input = document.createElement('input');
  input.className = 'habit__input';
  input.type = 'text';
  input.placeholder = 'Add a note';
  input.value = Store.getNote(day, habit.id);
  input.setAttribute('enterkeyhint', 'done');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('aria-label', `Note for ${habit.name}`);

  noteEl.hidden = true;
  li.appendChild(input);
  input.focus(); // works on desktop; on iOS see the touchend handler

  // Enter/Escape close the editor directly rather than relying on blur,
  // which some browsers skip when the window isn't focused.
  let closed = false;
  const close = (save) => {
    if (closed) return;
    closed = true;
    if (save) Store.setNote(day, habit.id, input.value.trim());
    input.remove(); // may fire blur; `closed` makes that a no-op
    renderNote(li, habit);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Escape') {
      close(false);
    }
  });
  input.addEventListener('blur', () => close(true));
}

function focusEditor(li, inputSelector) {
  const input = li.querySelector(inputSelector);
  if (input && document.activeElement !== input) {
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }
}

/* ---------- Current week grid ---------- */

function renderWeek() {
  const days = weekKeys(currentDay);
  const todayCol = days.indexOf(currentDay);
  const nodes = [];
  let total = 0;
  const perDay = new Array(7).fill(0);

  HABITS.forEach((habit, r) => {
    const row = r + 1;
    nodes.push(gridItem('div', 'week-grid__label', row, 1, habit.name));

    let doneCount = 0;
    days.forEach((day, c) => {
      const done = Store.isDone(day, habit.id);
      if (done) {
        doneCount++;
        perDay[c]++;
      }
      const cell = gridItem('button', `cell${done ? ' is-done' : ''}`, row, c + 2);
      cell.type = 'button';
      cell.dataset.day = day;
      cell.dataset.id = habit.id;
      cell.disabled = day > currentDay;
      cell.setAttribute('aria-pressed', String(done));
      cell.setAttribute('aria-label', `${habit.name}, ${formatHeading(day)}`);
      nodes.push(cell);
    });

    total += doneCount;
    nodes.push(gridItem('div', 'week-grid__pct', row, 9, percent(doneCount, 7)));
  });

  perDay.forEach((count, c) => {
    nodes.push(gridItem('div', 'week-grid__pct week-grid__pct--day', HABITS.length + 1, c + 2,
      percent(count, HABITS.length)));
  });

  const outline = document.createElement('div');
  outline.className = 'today-outline';
  outline.style.gridColumn = String(todayCol + 2);
  nodes.push(outline);

  els.grid.replaceChildren(...nodes);

  // Overall weekly productivity: Sundays only
  const isSunday = fromKey(currentDay).getDay() === 0;
  els.weekTotal.hidden = !isSunday;
  els.weekTotal.textContent = isSunday ? `Week: ${percent(total, 7 * HABITS.length)}` : '';
}

function gridItem(tag, className, row, col, text) {
  const el = document.createElement(tag);
  el.className = className;
  el.style.gridRow = String(row);
  el.style.gridColumn = String(col);
  if (text !== undefined) el.textContent = text;
  return el;
}

function percent(n, of) {
  return `${Math.round((n / of) * 100)}%`;
}

function initGrid() {
  els.grid.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || cell.disabled) return;
    const { day, id } = cell.dataset;
    Store.setDone(day, id, !Store.isDone(day, id));
    renderWeek();
    renderStats();
    // Today's (and, via note carry-over, any) change can affect the list
    renderToday({ animate: true });
  });
}

/* ---------- Statistics ----------
   Radar: each habit's share of the chosen month (dashed = month before).
   Bars: one per week since tracking started, grouped by month.
   All math lives in stats.js; tracking starts on the earliest day with data.
   Tapping a point, label or bar shows a tip; tapping elsewhere hides it. */

let statsMonth = null; // "YYYY-MM" in the radar; null = the current month
let radarPick = null; // habit id with its tip showing
let barFilter = 'all'; // 'all' or a habit id
let barPick = null; // Monday of the week with its tip showing

const habitIds = () => HABITS.map((h) => h.id);
const pct = (fraction) => `${Math.round(fraction * 100)}%`;

function trackingStart() {
  const earliest = Store.earliestKey();
  return earliest && earliest < currentDay ? earliest : currentDay;
}

function orderedHabits(order) {
  const rank = (h) => (order.includes(h.id) ? order.indexOf(h.id) : order.length);
  return [...HABITS].sort((a, b) => rank(a) - rank(b));
}

// "October", or "October 2025" outside the current year; short: "Oct"
function monthLabel(month, short = false) {
  const [y, m] = month.split('-').map(Number);
  const name = short ? MONTH_NAMES[m - 1].slice(0, 3) : MONTH_NAMES[m - 1];
  return y === fromKey(currentDay).getFullYear() ? name : `${name} ${y}`;
}

// "Oct 26"
function shortDate(key) {
  const d = fromKey(key);
  return `${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}

function escapeXML(text) {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

function renderStats() {
  renderMonth();
  renderBars();
}

function renderMonth() {
  const start = trackingStart();
  const first = Stats.monthOf(start);
  const last = Stats.monthOf(currentDay);
  if (!statsMonth || statsMonth > last) statsMonth = last;
  if (statsMonth < first) statsMonth = first;

  const ids = habitIds();
  const current = Stats.monthStats(Store.data.days, ids, statsMonth, start);
  const previous = Stats.monthStats(Store.data.days, ids, Stats.addMonths(statsMonth, -1), start);

  els.monthName.textContent = monthLabel(statsMonth);
  els.monthTotal.textContent = `· ${pct(current.total)}`;
  els.monthPrev.disabled = statsMonth <= first;
  els.monthNext.disabled = statsMonth >= last;
  renderRadar(current, previous);
}

function renderRadar(current, previous) {
  const habits = orderedHabits(RADAR_ORDER);
  const { width, height, r, labelGap } = RADAR;
  const cx = width / 2;
  const cy = height / 2;
  const angle = (i) => (2 * Math.PI * i) / habits.length; // clockwise from 12 o'clock
  const at = (i, dist) => [cx + dist * Math.sin(angle(i)), cy - dist * Math.cos(angle(i))];
  const xy = ([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`;
  const shape = (stats) => habits.map((h, i) => xy(at(i, r * stats.byHabit[h.id]))).join(' ');

  let svg = `<circle class="radar__ring" cx="${cx}" cy="${cy}" r="${r}"/>`;
  habits.forEach((h, i) => {
    const [x, y] = at(i, r);
    svg += `<line class="radar__spoke" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
  });
  if (previous) svg += `<polygon class="radar__shape radar__shape--prev" points="${shape(previous)}"/>`;
  svg += `<polygon class="radar__shape" points="${shape(current)}"/>`;

  const points = {};
  habits.forEach((h, i) => {
    const point = at(i, r * current.byHabit[h.id]);
    points[h.id] = point;
    // Labels sit just outside the ring, pushed away from it on every side
    const [lx, ly] = at(i, r + labelGap);
    const sin = Math.sin(angle(i));
    const cos = Math.cos(angle(i));
    const anchor = Math.abs(sin) < 0.2 ? 'middle' : sin > 0 ? 'start' : 'end';
    const dy = cos > 0.5 ? '0' : cos < -0.5 ? '0.8em' : '0.35em';
    const name = escapeXML(h.name);
    svg += `
      <g class="radar__hit${h.id === radarPick ? ' is-picked' : ''}" data-id="${h.id}" role="button"
        aria-label="${name}: ${pct(current.byHabit[h.id])}">
        <circle cx="${point[0].toFixed(1)}" cy="${point[1].toFixed(1)}" r="16"/>
        <text class="radar__label" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" dy="${dy}"
          text-anchor="${anchor}">${name}</text>
      </g>`;
  });
  if (points[radarPick]) {
    const [x, y] = points[radarPick];
    svg += `<circle class="radar__dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5"/>`;
  }

  els.radarSvg.innerHTML = svg;
  els.radarSvg._points = points;
  els.radarSvg._values = current.byHabit;
  placeRadarTip();
}

function renderBars() {
  const habits = orderedHabits(FILTER_ORDER);
  if (!habits.some((h) => h.id === barFilter)) barFilter = 'all';
  els.filters.replaceChildren(...[{ id: 'all', name: 'All' }, ...habits].map((h) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bar-filter${h.id === barFilter ? ' is-active' : ''}`;
    btn.dataset.id = h.id;
    btn.textContent = h.name;
    btn.setAttribute('aria-pressed', String(h.id === barFilter));
    return btn;
  }));

  // Weeks grouped by the month that holds most of their days
  const ids = habitIds();
  const mondays = Stats.weekStarts(trackingStart(), currentDay);
  const thisWeek = mondays[mondays.length - 1];
  const groups = [];
  for (const monday of mondays) {
    const month = Stats.weekMonth(monday);
    if (!groups.length || groups[groups.length - 1].month !== month) groups.push({ month, weeks: [] });
    const stats = Stats.weekStats(Store.data.days, ids, monday);
    groups[groups.length - 1].weeks.push({ monday, value: barFilter === 'all' ? stats.total : stats.byHabit[barFilter] });
  }

  const track = document.createElement('div');
  track.className = 'bars__track';
  for (const group of groups) {
    const groupEl = document.createElement('div');
    groupEl.className = 'bars__group';
    const cols = document.createElement('div');
    cols.className = 'bars__cols';
    for (const { monday, value } of group.weeks) {
      const bar = document.createElement('button');
      bar.type = 'button';
      bar.className = `bar${monday === thisWeek ? ' is-current' : ''}`;
      bar.dataset.monday = monday;
      bar.dataset.label = `${shortDate(monday)} – ${shortDate(Stats.addDays(monday, 6))} · ${pct(value)}`;
      bar.setAttribute('aria-label', bar.dataset.label);
      const fill = document.createElement('span');
      fill.className = 'bar__fill';
      fill.style.height = `${value * 100}%`;
      bar.appendChild(fill);
      cols.appendChild(bar);
    }
    const label = document.createElement('div');
    label.className = 'bars__month';
    label.textContent = monthLabel(group.month, true);
    groupEl.append(cols, label);
    track.appendChild(groupEl);
  }

  // Opens on the newest week and follows it, unless scrolled back in time
  const scroll = els.barsScroll;
  const atEnd = !scroll.hasChildNodes() || scroll.scrollLeft + scroll.clientWidth >= scroll.scrollWidth - 2;
  scroll.replaceChildren(track);
  if (atEnd) scroll.scrollLeft = scroll.scrollWidth;
  placeBarTip();
}

// x, y: the anchor relative to wrap. The tip sits above it, inside wrap.
function showTip(tip, wrap, x, y, text) {
  tip.textContent = text;
  tip.hidden = false;
  const left = Math.min(Math.max(x - tip.offsetWidth / 2, 0), wrap.clientWidth - tip.offsetWidth);
  tip.style.left = `${left}px`;
  tip.style.top = `${y - tip.offsetHeight - TIP_GAP}px`;
}

function placeRadarTip() {
  const svg = els.radarSvg;
  const point = radarPick && svg._points[radarPick];
  if (!point) {
    els.radarTip.hidden = true;
    return;
  }
  const box = svg.getBoundingClientRect();
  const wrap = els.radar.getBoundingClientRect();
  const scale = box.width / RADAR.width;
  const habit = HABITS.find((h) => h.id === radarPick);
  showTip(els.radarTip, els.radar,
    box.left - wrap.left + point[0] * scale,
    box.top - wrap.top + point[1] * scale,
    `${habit.name} · ${pct(svg._values[radarPick])}`);
}

function placeBarTip() {
  const bar = barPick && els.barsScroll.querySelector(`.bar[data-monday="${barPick}"]`);
  const view = els.barsScroll.getBoundingClientRect();
  const box = bar && bar.querySelector('.bar__fill').getBoundingClientRect();
  const x = box && box.left + box.width / 2;
  if (!bar || x < view.left || x > view.right) {
    els.barTip.hidden = true;
    return;
  }
  const wrap = els.bars.getBoundingClientRect();
  showTip(els.barTip, els.bars, x - wrap.left, box.top - wrap.top, bar.dataset.label);
}

function initStats() {
  els.radarSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  els.radarSvg.setAttribute('viewBox', `0 0 ${RADAR.width} ${RADAR.height}`);
  els.radar.prepend(els.radarSvg);

  const changeMonth = (n) => {
    statsMonth = Stats.addMonths(statsMonth, n);
    radarPick = null;
    renderMonth();
  };
  els.monthPrev.addEventListener('click', () => changeMonth(-1));
  els.monthNext.addEventListener('click', () => changeMonth(1));

  els.radarSvg.addEventListener('click', (e) => {
    const hit = e.target.closest('.radar__hit');
    if (!hit) return;
    radarPick = radarPick === hit.dataset.id ? null : hit.dataset.id;
    renderMonth();
  });

  els.filters.addEventListener('click', (e) => {
    const btn = e.target.closest('.bar-filter');
    if (!btn) return;
    barFilter = btn.dataset.id;
    renderBars();
  });

  els.barsScroll.addEventListener('click', (e) => {
    const bar = e.target.closest('.bar');
    if (!bar) return;
    barPick = barPick === bar.dataset.monday ? null : bar.dataset.monday;
    placeBarTip();
  });
  els.barsScroll.addEventListener('scroll', placeBarTip, { passive: true });

  document.addEventListener('click', (e) => {
    if (e.target.closest('.radar__hit, .bar, .bar-filter')) return;
    if (radarPick) {
      radarPick = null;
      renderMonth();
    }
    barPick = null;
    els.barTip.hidden = true;
  });

  window.addEventListener('resize', () => {
    placeRadarTip();
    placeBarTip();
  });
}

/* ---------- To Do List ----------
   Today and Long term: tap the circle to check/uncheck. Checked items move
   to the top of their section, latest first, and are gone the next day.
   Long press to edit (empty text deletes), or long press and move to drag.
   "+ add …" opens an inline input that stays open for the next item.
   Goals have their own section below. */

// The section (or Must-Be group) holding a list
function todoSection(list) {
  return document.querySelector(`[data-list="${list}"]`);
}

function todoUl(list) {
  return todoSection(list).querySelector('.todo-list');
}

// To-dos: checked items pinned at the top, then the rest in their own order.
// Must-Be: the open ones in their own order, then the checked ones below.
function orderedTodos(list) {
  const items = Store.todos(list);
  const open = items.filter((t) => !t.doneOn).sort(byPosition);
  if (isMust(list)) return [...open, ...items.filter((t) => t.doneOn).sort(byEarliestDone)];
  return [...items.filter((t) => t.doneOn).sort(byLatestDone), ...open];
}

// A list's rows in order. "Today" also has the projects' tasks for today
// (see Projects): checked ones among the checked to-dos, latest first, the
// open ones after the open to-dos.
function listEntries(list) {
  const todos = orderedTodos(list).map((item) => ({ key: item.id, item, done: !!item.doneOn, at: item.doneAt }));
  if (list !== 'today') return todos;
  const tasks = projectTodayTasks().map((task) => ({ key: `p:${task.block.id}`, task, done: task.done, at: task.at }));
  const done = [...todos, ...tasks].filter((e) => e.done)
    .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return [...done, ...todos.filter((e) => !e.done), ...tasks.filter((e) => !e.done)];
}

function renderTodoList(list) {
  todoUl(list).replaceChildren(...listEntries(list).map((e) => (e.item ? createTodo(list, e.item) : createProjectTodo(e.task))));
}

function renderTodos() {
  Store.purgeTodos(currentDay);
  Store.updateGoals();
  for (const list of [...TASK_LISTS, ...MUST_LISTS]) renderTodoList(list);
  renderGoals();
}

// Moves only the nodes that are out of place, so an input inside one of the
// others keeps its focus
function reorderChildren(parent, nodes) {
  nodes.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
  });
}

// Checked items pinned at the top of ul: where dragging can't go
function pinnedCount(ul) {
  let n = 0;
  while (ul.children[n] && ul.children[n].classList.contains('is-done')) n++;
  return n;
}

// Today: the rows before the projects' open tasks at the bottom
function todoCount(ul) {
  let n = ul.children.length;
  const isOpenTask = (li) => li.classList.contains('todo--project') && !li.classList.contains('is-done');
  while (n && isOpenTask(ul.children[n - 1])) n--;
  return n;
}

// Must-Be: the open items before the checked ones at the bottom
function openCount(ul) {
  let n = 0;
  while (ul.children[n] && !ul.children[n].classList.contains('is-done')) n++;
  return n;
}

function createTodo(list, item) {
  const li = document.createElement('li');
  li.className = `todo${item.doneOn ? ' is-done' : ''}`;
  li.dataset.id = item.id;
  li.dataset.key = item.id;
  li.innerHTML = `
    <button class="check check--sm" type="button">${CHECK_SVG}</button>
    <span class="todo__text"></span>`;
  li.querySelector('.todo__text').textContent = item.text;
  updateTodoLabel(li, item);
  attachPressGestures(li, {
    inputSelector: '.todo__input',
    onLongPress: () => openTodoEditor(li, list),
    onClick: (e) => {
      if (e.target.closest('.check')) toggleTodo(li, list);
    },
    drag: () => !li.classList.contains('is-done') && {
      el: li,
      min: isMust(list) ? 0 : pinnedCount(li.parentElement),
      max: isMust(list) ? openCount(li.parentElement) : todoCount(li.parentElement),
      onDrop: (ids) => Store.reposition(list, li.dataset.id, ids),
    },
  });
  return li;
}

function updateTodoLabel(li, item) {
  li.querySelector('.check').setAttribute('aria-label',
    `${item.doneOn ? 'Uncheck' : 'Check'} ${item.text}`);
}

// The item moves (to the top, or back among the unchecked; Must-Be: to the
// bottom, or back up) once the
// checkmark has been seen; quick taps on several items move them together.
function toggleTodo(li, list) {
  const item = Store.todo(list, li.dataset.id);
  if (!item) return;
  Store.setTodoDone(list, item.id, !item.doneOn);
  li.classList.toggle('is-done', !!item.doneOn);
  updateTodoLabel(li, item);
  const ul = todoUl(list);
  clearTimeout(ul._placeTimer);
  ul._placeTimer = setTimeout(() => placeTodos(list), COMPLETE_DELAY_MS);
}

function placeTodos(list) {
  if (Drag.active) return; // the drop puts everything in place
  const ul = todoUl(list);
  const byKey = new Map([...ul.children].map((li) => [li.dataset.key, li]));
  const nodes = listEntries(list).map((e) => byKey.get(e.key)).filter(Boolean);
  flip(() => reorderChildren(ul, nodes), () => [...ul.children]);
}

function openTodoEditor(li, list) {
  const item = Store.todo(list, li.dataset.id);
  if (!item) return;
  const textEl = li.querySelector('.todo__text');
  openInlineEditor(li, textEl, item.text, (text) => {
    if (!text) {
      Store.removeTodo(list, item.id);
      li.remove();
      return;
    }
    Store.updateTodo(list, item.id, { text });
    textEl.textContent = item.text;
    updateTodoLabel(li, item);
  });
}

// Swaps textEl for an input inside host until Enter, Escape or a tap
// outside. save(text) gets the trimmed text; empty means delete.
function openInlineEditor(host, textEl, value, save) {
  if (host.querySelector('.todo__input')) return;
  const input = createTodoInput(value);
  input.setAttribute('aria-label', 'Edit item');
  textEl.hidden = true;
  host.classList.add('is-editing');
  textEl.after(input);
  focusEnd(input); // works on desktop; on iOS the press's touchend focuses it

  let closed = false;
  const close = (keep) => {
    if (closed) return;
    closed = true;
    input.remove(); // may fire blur; `closed` makes that a no-op
    textEl.hidden = false;
    host.classList.remove('is-editing');
    if (keep) save(input.value.trim());
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Escape') {
      close(false);
    }
  });
  input.addEventListener('blur', () => close(true));
}

function createTodoInput(value = '') {
  const input = document.createElement('input');
  input.className = 'todo__input';
  input.type = 'text';
  input.value = value;
  input.setAttribute('enterkeyhint', 'done');
  input.setAttribute('autocomplete', 'off');
  return input;
}

function renderAddButton(addEl) {
  const btn = document.createElement('button');
  btn.className = 'todo-add__btn';
  btn.type = 'button';
  btn.innerHTML = '<span class="todo-add__plus">+</span> ';
  btn.append(addEl.dataset.label);
  addEl.replaceChildren(btn);
}

// add(text) saves one item; returning false means nothing was added.
// circle: show a placeholder checkbox while typing.
function openAddInput(addEl, add, { circle = true } = {}) {
  const row = document.createElement('div');
  row.className = 'todo-add__row';
  if (circle) row.innerHTML = `<span class="check check--sm" aria-hidden="true"></span>`;
  const input = createTodoInput();
  input.placeholder = addEl.dataset.label;
  input.setAttribute('enterkeyhint', 'enter');
  input.setAttribute('aria-label', addEl.dataset.label);
  row.appendChild(input);
  addEl.replaceChildren(row);
  input.focus(); // inside the tap, so iOS shows the keyboard

  const save = () => {
    const text = input.value.trim();
    if (!text || add(text) === false) return false;
    input.value = '';
    return true;
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    renderAddButton(addEl);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      // Saved: stay open for the next one. Empty: done adding.
      if (!save()) close();
    } else if (e.key === 'Escape') {
      close();
    }
  });
  // Tapping outside keeps what was typed, then closes
  input.addEventListener('blur', () => {
    save();
    close();
  });
}

function initTodos() {
  for (const list of [...TASK_LISTS, ...MUST_LISTS]) {
    const addEl = todoSection(list).querySelector('.todo-add');
    renderAddButton(addEl);
    addEl.addEventListener('click', (e) => {
      if (!e.target.closest('.todo-add__btn')) return;
      openAddInput(addEl, (text) => {
        const ul = todoUl(list);
        const li = createTodo(list, Store.addTodo(list, text));
        // Must-Be: above the checked items at the bottom. Today: above the
        // projects' tasks.
        ul.insertBefore(li, ul.children[isMust(list) ? openCount(ul) : todoCount(ul)] || null);
      });
    });
  }

  const addGoal = todoSection('goals').querySelector('.todo-add');
  renderAddButton(addGoal);
  addGoal.addEventListener('click', (e) => {
    if (!e.target.closest('.todo-add__btn')) return;
    openAddInput(addGoal, (text) => {
      goalsUl().appendChild(createGoal(Store.addTodo('goals', text)));
    }, { circle: false });
  });
}

/* ---------- Goals ----------
   Each goal is a headline that opens and closes (tap; which ones are open
   is remembered on this device). Inside are its blocks, set by what the
   line starts with when typed (the prefix itself isn't shown):
     "[] Book the exam" -> a task with a checkbox
     "# Phase 1"        -> a text line in the regular weight (sub-heading)
     anything else      -> a text line in the thin weight
   Long press shows the prefix again for editing. A goal with at least one
   task, all checked, is done: it moves to the top, struck through and
   closed, and goes back to its place when a task is unchecked. */

const CHEVRON_SVG =
  '<svg viewBox="0 0 8 8" aria-hidden="true"><path d="M2.75 1 5.75 4 2.75 7" fill="none" ' +
  'stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function goalsUl() {
  return todoUl('goals');
}

function orderedGoals() {
  const goals = Store.goals();
  return [...goals.filter((g) => g.doneOn).sort(byLatestDone), ...goals.filter((g) => !g.doneOn).sort(byPosition)];
}

function renderGoals() {
  goalsUl().replaceChildren(...orderedGoals().map(createGoal));
}

function parseBlock(raw) {
  const text = raw.trim();
  if (/^\[\s?\]/.test(text)) return { type: 'task', weight: 'thin', text: text.replace(/^\[\s?\]\s*/, '') };
  if (text.startsWith('#')) return { type: 'text', weight: 'regular', text: text.replace(/^#+\s*/, '') };
  return { type: 'text', weight: 'thin', text };
}

function blockSource(item) {
  if (item.type === 'task') return `[] ${item.text}`;
  return item.weight === 'regular' ? `# ${item.text}` : item.text;
}

function createGoal(goal) {
  const li = document.createElement('li');
  li.className = 'goal';
  li.dataset.id = goal.id;
  li.innerHTML = `
    <div class="goal__head" role="button">
      <span class="goal__chevron">${CHEVRON_SVG}</span>
      <span class="goal__title todo__text"></span>
      <button class="chip goal__link" type="button" hidden>See the project ${CHEVRON_SVG}</button>
    </div>
    <div class="goal__body">
      <ul class="goal__blocks"></ul>
      <div class="todo-add goal__add" data-label="add a note"></div>
    </div>`;
  updateGoal(li);
  const host = goalHost(li);
  host.ul.replaceChildren(...Store.blocks(goal.id).map(host.create));

  const addEl = li.querySelector('.goal__add');
  renderAddButton(addEl);
  addEl.addEventListener('click', (e) => {
    if (!e.target.closest('.todo-add__btn')) return;
    openLine(host, lastBlock(host));
  });

  const head = li.querySelector('.goal__head');
  attachPressGestures(head, {
    inputSelector: '.todo__input',
    onLongPress: () => openGoalEditor(li),
    onClick: (e) => {
      const link = e.target.closest('.goal__link');
      if (link) {
        showProject(link.dataset.project);
        return;
      }
      Store.setGoalOpen(goal.id, !Store.isGoalOpen(goal.id));
      updateGoal(li);
    },
    drag: () => !li.classList.contains('is-done') && {
      el: li,
      min: pinnedCount(li.parentElement),
      onDrop: (ids) => Store.reposition('goals', goal.id, ids),
    },
  });
  return li;
}

function updateGoal(li) {
  const goal = Store.todo('goals', li.dataset.id);
  if (!goal) return;
  const open = Store.isGoalOpen(goal.id);
  li.classList.toggle('is-done', !!goal.doneOn);
  li.classList.toggle('is-open', open);
  li.querySelector('.goal__title').textContent = goal.text;
  // "SEE THE PROJECT" when a project links to this goal
  const project = Store.data.projects.find((p) => p.goalId === goal.id);
  const link = li.querySelector('.goal__link');
  link.hidden = !project;
  if (project) {
    link.dataset.project = project.id;
    link.setAttribute('aria-label', `See the project ${project.name}`);
  }
  const head = li.querySelector('.goal__head');
  head.setAttribute('aria-expanded', String(open));
  head.setAttribute('aria-label', `${goal.text}${goal.doneOn ? ', done' : ''}`);
}

// After its blocks changed: a goal that got done (or undone) moves, once
// the checkmark has been seen
function refreshGoal(li, delay = 0) {
  if (Store.updateGoalDone(li.dataset.id)) placeGoal(li, delay);
}

function placeGoal(li, delay) {
  clearTimeout(li._placeTimer);
  li._placeTimer = setTimeout(() => {
    if (!li.isConnected) return;
    // Not mid-drag or while writing in it: moving it would close the input
    if (Drag.active || li.querySelector('.todo__input')) {
      placeGoal(li, 300);
      return;
    }
    const ul = goalsUl();
    const byId = new Map([...ul.children].map((g) => [g.dataset.id, g]));
    const nodes = orderedGoals().map((g) => byId.get(g.id)).filter(Boolean);
    flip(() => {
      updateGoal(li);
      reorderChildren(ul, nodes);
    }, () => [...ul.children, todoSection('goals').querySelector(':scope > .todo-add')]);
  }, delay);
}

function openGoalEditor(li) {
  const goal = Store.todo('goals', li.dataset.id);
  if (!goal) return;
  const textEl = li.querySelector('.goal__title');
  openInlineEditor(li.querySelector('.goal__head'), textEl, goal.text, (text) => {
    if (!text) {
      Store.setGoalOpen(goal.id, false);
      Store.removeTodo('goals', goal.id);
      li.remove();
      return;
    }
    Store.updateTodo('goals', goal.id, { text });
    updateGoal(li);
  });
}

// Goals and projects share the Notion-like lines below. A host tells them
// where the blocks live and how to store them:
//   el, ul       the goal/project element and its list of blocks
//   hint         the placeholder of a new line
//   parse(raw, item), source(item)
//                typed line -> { type, weight, text, … } and back (item =
//                the block being edited, or none for a new line)
//   get(id), add(block) -> item, update(id, block), remove(id),
//   reposition(id, ids), create(item) -> li
//   changed(delay)  after blocks were added, edited, checked or removed
function goalHost(goalLi) {
  if (goalLi._host) return goalLi._host;
  const host = {
    el: goalLi,
    ul: goalLi.querySelector('.goal__blocks'),
    hint: LINE_HINT,
    parse: parseBlock,
    source: blockSource,
    get: (id) => Store.todo('goals', id),
    add: (block) => Store.addTodo('goals', block.text, {
      parentId: goalLi.dataset.id, type: block.type, weight: block.weight,
    }),
    update: (id, block) => {
      const fields = { ...block };
      if (block.type !== 'task') Object.assign(fields, { doneOn: null, doneAt: null });
      Store.updateTodo('goals', id, fields);
    },
    remove: (id) => Store.removeTodo('goals', id),
    reposition: (id, ids) => Store.reposition('goals', id, ids),
    create: (item) => createBlock(host, item),
    changed: (delay) => refreshGoal(goalLi, delay),
  };
  goalLi._host = host;
  return host;
}

function createBlock(host, item) {
  const li = document.createElement('li');
  const task = item.type === 'task';
  li.className = `block block--${item.type}${item.weight === 'regular' ? ' block--regular' : ''}` +
    `${task && item.doneOn ? ' is-done' : ''}`;
  li.dataset.id = item.id;
  li.innerHTML = task
    ? `<button class="check check--xs" type="button">${CHECK_SVG}</button><span class="todo__text"></span>`
    : '<span class="todo__text"></span>';
  li.querySelector('.todo__text').textContent = item.text;
  if (task) updateTodoLabel(li, item);
  attachPressGestures(li, {
    inputSelector: '.todo__input',
    onLongPress: () => openBlockEditor(host, li),
    onClick: (e) => {
      if (task && e.target.closest('.check')) toggleBlock(host, li);
    },
    drag: () => !li.classList.contains('is-done') && {
      el: li,
      onDrop: (ids) => host.reposition(item.id, ids),
    },
  });
  return li;
}

// The host's blocks in screen order (lines being typed have no id yet)
function blockIds(host) {
  return [...host.ul.querySelectorAll(':scope > .block[data-id]')].map((b) => b.dataset.id);
}

function lastBlock(host) {
  const blocks = host.ul.querySelectorAll(':scope > .block[data-id]');
  return blocks[blocks.length - 1] || null;
}

// Saves a parsed line as a new block just before `beforeEl` (the line input)
function insertBlock(host, beforeEl, block) {
  const item = host.add(block);
  beforeEl.before(host.create(item));
  host.reposition(item.id, blockIds(host));
  host.changed();
}

function toggleBlock(host, li) {
  const item = host.get(li.dataset.id);
  if (!item) return;
  Store.setTodoDone('goals', item.id, !item.doneOn);
  li.classList.toggle('is-done', !!item.doneOn);
  updateTodoLabel(li, item);
  host.changed(COMPLETE_DELAY_MS);
}

/* ----- Writing lines (Notion-like) -----
   New lines and edited blocks share the same keys:
     Enter      saves the line and opens a new one below it; after a task
                the new line starts with "[] ", so lists continue
     Enter on a bare prefix ("[] ", "# ") drops the prefix; on an empty
                line it closes
     Backspace  on an empty line removes it and continues at the end of
                the line above
     Paste      several lines: one block per line, each with its prefix
   The next input is always focused before the old one is removed, so
   the iPhone keyboard stays up. */

const LINE_HINT = 'Text · # bold · [] task';

const continuation = (block) => (block.type === 'task' ? '[] ' : '');

function createLineInput(value, hint = LINE_HINT) {
  const input = createTodoInput(value);
  input.placeholder = hint;
  input.setAttribute('enterkeyhint', 'enter');
  input.setAttribute('aria-label', 'Note');
  return input;
}

function focusEnd(input) {
  input.focus();
  const end = input.value.length;
  input.setSelectionRange(end, end);
}

// keys: { enter, backspace (on an empty line), paste(lines), escape }
function attachLineKeys(input, keys) {
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      keys.enter();
    } else if (e.key === 'Backspace' && input.value === '') {
      e.preventDefault();
      keys.backspace();
    } else if (e.key === 'Escape') {
      keys.escape();
    }
  });
  input.addEventListener('paste', (e) => {
    const text = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (!/[\r\n]/.test(text)) return;
    e.preventDefault();
    const { selectionStart: from, selectionEnd: to, value } = input;
    keys.paste((value.slice(0, from) + text + value.slice(to)).split(/\r?\n/));
  });
}

function closeLineIn(host, li) {
  li.remove();
  host.el.classList.toggle('is-writing', !!host.ul.querySelector('.block--line'));
}

// A new line after prevEl (a block, or null for the top). Returns
// { paste(lines) } so an edited block can hand pasted lines over.
function openLine(host, prevEl, value = '') {
  const existing = host.ul.querySelector('.block--line');
  if (existing && !prevEl) {
    focusEnd(existing.querySelector('input'));
    return null;
  }
  const li = document.createElement('li');
  li.className = 'block block--line';
  const input = createLineInput(value, host.hint);
  li.appendChild(input);
  if (prevEl) prevEl.after(li);
  else host.ul.prepend(li);
  host.el.classList.add('is-writing');
  focusEnd(input); // inside the tap or key press, so iOS shows the keyboard

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    closeLineIn(host, li);
  };
  const paste = (lines) => {
    let last = null;
    for (const line of lines) {
      const block = host.parse(line);
      if (!block.text) continue;
      insertBlock(host, li, block);
      last = block;
    }
    input.value = last ? continuation(last) : '';
    focusEnd(input);
  };

  attachLineKeys(input, {
    enter: () => {
      if (!input.value.trim()) {
        close();
        return;
      }
      const block = host.parse(input.value);
      if (block.text) insertBlock(host, li, block);
      input.value = block.text ? continuation(block) : ''; // bare prefix: dropped
      focusEnd(input);
    },
    backspace: () => {
      const prev = li.previousElementSibling;
      closed = true; // the blur below must not save
      if (prev && prev.dataset.id) openBlockEditor(host, prev);
      closeLineIn(host, li);
    },
    paste,
    escape: close,
  });
  // Tapping outside keeps what was typed
  input.addEventListener('blur', () => {
    if (closed) return;
    const block = host.parse(input.value);
    if (block.text) insertBlock(host, li, block);
    close();
  });
  return { paste };
}

// Editing shows the prefix, so the type can be changed by adding or
// removing it. A task that becomes text loses its checkmark. Clearing the
// line and saving deletes the block.
function openBlockEditor(host, li) {
  if (li.querySelector('.todo__input')) return;
  const item = host.get(li.dataset.id);
  if (!item) return;
  const textEl = li.querySelector('.todo__text');
  const input = createLineInput(host.source(item), host.hint);
  textEl.hidden = true;
  li.classList.add('is-editing');
  textEl.after(input);
  focusEnd(input); // works on desktop; on iOS the press's touchend focuses it

  let closed = false;
  const finish = (save) => {
    if (closed) return;
    closed = true;
    input.remove(); // may fire blur; `closed` makes that a no-op
    textEl.hidden = false;
    li.classList.remove('is-editing');
    if (!save) return;
    const block = host.parse(input.value, item);
    if (!block.text) {
      host.remove(item.id);
      li.remove();
    } else {
      host.update(item.id, block);
      li.replaceWith(host.create(host.get(item.id)));
    }
    host.changed();
  };

  attachLineKeys(input, {
    enter: () => {
      if (!input.value.trim()) {
        finish(true); // deletes the block
        return;
      }
      const block = host.parse(input.value, item);
      if (!block.text) {
        input.value = ''; // bare prefix: dropped
        return;
      }
      openLine(host, li, continuation(block));
      finish(true);
    },
    backspace: () => {
      const prev = li.previousElementSibling;
      if (prev && prev.dataset.id) openBlockEditor(host, prev);
      finish(true); // empty: deletes this block
    },
    // This block takes the first line, the rest become new blocks after it
    paste: ([first, ...rest]) => {
      input.value = first;
      const line = openLine(host, li);
      finish(true);
      line.paste(rest);
    },
    escape: () => finish(false),
  });
  input.addEventListener('blur', () => finish(true));
}

/* ---------- Projects (design/Projects PERSONAL.jpg, … cloused.jpg) ----------
   Personal and Work each have their own list of yellow project cards.
   Tap a title to open or close its card (remembered on this device); long
   press it to edit the name, subtitle, deadline and linked goal, or to
   delete the project. Inside are Notion-like lines, as in Goals:
     "# Vocabulary"           a section (shows its % of one-off tasks done)
     "[] Health @today"       a task; the "@…" at the end becomes a chip:
                              @tomorrow, @wed, @9.12, @9 dec (one-off) or
                              @daily, @mon fri (a ROUTINE, see projects.js)
     anything else            a plain line
   A routine's checkbox is today's only; its % is for this week. Tapping a
   date chip changes or removes the date. A closed card shows what's due
   today (or the next dated tasks). Projects' tasks for today also show up
   in the To Do "Today" list, both ways in sync. */

const PROJECT_KINDS = ['personal', 'work'];
const PROJECT_HINT = 'Text · # section · [] task @mon';

const projectList = (kind) => document.querySelector(`.project-list[data-kind="${kind}"]`);
const projectChecks = (id) => Store.checks(id);
const projectStats = (id) => Projects.stats(Store.pblocks(id), projectChecks, currentDay);

// Unfinished ones in their order, then the finished ones
function orderedProjects(kind) {
  const all = Store.projects(kind).map((p) => ({ p, finished: projectStats(p.id).finished }));
  return [...all.filter((x) => !x.finished), ...all.filter((x) => x.finished)].map((x) => x.p);
}

function renderProjects() {
  const ids = new Set(Store.data.projects.map((p) => p.id));
  Store.data.ui.openProjects = Store.data.ui.openProjects.filter((id) => ids.has(id));
  for (const kind of PROJECT_KINDS) projectList(kind).replaceChildren(...orderedProjects(kind).map(createProject));
}

function projectCard(id) {
  return document.querySelector(`.project[data-id="${id}"]`);
}

function createProject(project) {
  const li = document.createElement('li');
  li.className = 'project';
  li.dataset.id = project.id;
  li.innerHTML = `
    <div class="project__head" role="button">
      <h3 class="project__title"></h3>
      <p class="project__meta"><span class="project__left"></span><span class="project__pct"></span></p>
    </div>
    <div class="project__open">
      <div class="project__sub">
        <p class="project__subtitle"></p>
        <div class="todo-add project__add" data-label="add something"></div>
      </div>
      <ul class="project__blocks"></ul>
      <div class="project__routines">
        <h4 class="project__label">Routines</h4>
        <ul class="routine-list"></ul>
      </div>
      <div class="project__general">
        <p class="meter-row meter-row--general"><span>In general</span><span class="meter-row__pct"></span></p>
        <span class="meter"><span class="meter__fill"></span></span>
      </div>
    </div>
    <div class="project__closed">
      <span class="chip project__when"></span>
      <ul class="project__today"></ul>
      <div class="todo-add project__add" data-label="add something"></div>
      <span class="meter"><span class="meter__fill"></span></span>
    </div>`;
  const host = projectHost(li);
  host.ul.replaceChildren(...Store.pblocks(project.id).map(host.create));

  for (const addEl of li.querySelectorAll('.project__add')) {
    renderAddButton(addEl);
    addEl.addEventListener('click', (e) => {
      if (!e.target.closest('.todo-add__btn')) return;
      // Writes at the end of the project; a closed card opens for it
      if (!Store.isProjectOpen(project.id)) {
        Store.setProjectOpen(project.id, true);
        updateProject(li);
      }
      openLine(host, lastBlock(host));
    });
  }

  attachPressGestures(li.querySelector('.project__head'), {
    inputSelector: '.todo__input',
    onLongPress: () => openProjectSheet({ id: project.id }),
    onClick: () => {
      Store.setProjectOpen(project.id, !Store.isProjectOpen(project.id));
      updateProject(li);
    },
  });

  // The closed card's tasks for today
  li.querySelector('.project__today').addEventListener('click', (e) => {
    const check = e.target.closest('.check');
    if (!check) return;
    const id = check.closest('li').dataset.id;
    const block = Store.pblock(id);
    if (!block) return;
    Store.setPTaskDone(id, !Store.isPTaskDone(block));
    projectChanged(li, COMPLETE_DELAY_MS);
  });

  li._finished = projectStats(project.id).finished;
  updateProject(li);
  return li;
}

function projectHost(li) {
  if (li._host) return li._host;
  const projectId = li.dataset.id;
  const host = {
    el: li,
    ul: li.querySelector('.project__blocks'),
    hint: PROJECT_HINT,
    parse: parseProjectBlock,
    source: projectBlockSource,
    get: (id) => Store.pblock(id),
    add: (block) => Store.addPBlock(projectId, block),
    update: (id, block) => {
      const fields = { ...block };
      // Only a one-off task keeps a check: a line or a routine loses it
      if (block.type !== 'task' || block.repeat) Object.assign(fields, { doneOn: null, doneAt: null });
      Store.updatePBlock(id, fields);
    },
    remove: (id) => Store.removePBlock(id),
    reposition: (id, ids) => {
      Store.repositionPBlock(id, ids);
      projectChanged(li);
    },
    create: (item) => createProjectBlock(host, item),
    changed: (delay) => projectChanged(li, delay),
  };
  li._host = host;
  return host;
}

// Like parseBlock, and a task's "@…" date becomes due/repeat. Editing a
// task shows its date as "@9 dec": left as it was, the date stays exactly
// the same (a past date isn't moved to next year).
function parseProjectBlock(raw, item = null) {
  const block = { ...parseBlock(raw), due: null, repeat: null };
  if (block.type !== 'task') return block;
  const split = Projects.splitDate(block.text, currentDay);
  block.text = split.text;
  const unchanged = item && split.spec !== null &&
    `@${split.spec}`.toLowerCase() === Projects.dateSource(item, currentDay).toLowerCase();
  block.due = unchanged ? item.due : split.due;
  block.repeat = unchanged ? item.repeat : split.repeat;
  return block;
}

function projectBlockSource(item) {
  const date = item.type === 'task' ? Projects.dateSource(item, currentDay) : '';
  return date ? `${blockSource(item)} ${date}` : blockSource(item);
}

function createProjectBlock(host, item) {
  const li = document.createElement('li');
  const task = item.type === 'task';
  const heading = Projects.isHeading(item);
  li.className = `block pblock block--${item.type}${heading ? ' block--regular' : ''}`;
  li.dataset.id = item.id;
  li.innerHTML = `${task ? `<button class="check check--xs" type="button">${CHECK_SVG}</button>` : ''}
    <span class="pblock__body"><span class="todo__text"></span>${task ? '<button class="chip pblock__chip" type="button" hidden></button>' : ''}${heading ? '<span class="pblock__pct"></span>' : ''}</span>`;
  li.querySelector('.todo__text').textContent = item.text;
  paintProjectBlock(li, item);
  attachPressGestures(li, {
    inputSelector: '.todo__input',
    onLongPress: () => openBlockEditor(host, li),
    onClick: (e) => {
      if (!task) return;
      if (e.target.closest('.check')) toggleProjectBlock(host, li);
      else if (e.target.closest('.pblock__chip')) openDatePicker(host, li);
    },
    drag: () => ({ el: li, onDrop: (ids) => host.reposition(item.id, ids) }),
  });
  return li;
}

// What changes with checks and days: done, the chip, a section's %
function paintProjectBlock(li, item, stats = null) {
  if (item.type === 'task') {
    const done = Store.isPTaskDone(item);
    li.classList.toggle('is-done', done);
    li.classList.toggle('is-routine', !!item.repeat);
    li.querySelector('.check').setAttribute('aria-label', `${done ? 'Uncheck' : 'Check'} ${item.text}`);
    const chip = li.querySelector('.pblock__chip');
    const label = Projects.chipLabel(item, currentDay);
    chip.hidden = !label;
    chip.textContent = label || '';
    chip.classList.toggle('chip--dark', !item.repeat && !!item.due && item.due < currentDay && !item.doneOn);
    if (label) chip.setAttribute('aria-label', `${label}: change the date`);
  } else if (Projects.isHeading(item) && stats) {
    const section = stats.sections[item.id];
    li.querySelector('.pblock__pct').textContent = section && section.total ? ` · ${pct(section.pct)}` : '';
  }
}

function toggleProjectBlock(host, li) {
  const item = host.get(li.dataset.id);
  if (!item) return;
  Store.setPTaskDone(item.id, !Store.isPTaskDone(item));
  host.changed(COMPLETE_DELAY_MS);
}

// After any change in a project: sections, numbers, chips, the closed
// view, the To Do "Today" list; a project that got finished (or not)
// moves once the checkmark has been seen.
function projectChanged(li, delay = 0) {
  Store.resection(li.dataset.id);
  updateProject(li);
  renderTodoList('today');
  const finished = projectStats(li.dataset.id).finished;
  if (finished !== li._finished) {
    li._finished = finished;
    placeProject(li, delay);
  }
}

function placeProject(li, delay) {
  clearTimeout(li._placeTimer);
  li._placeTimer = setTimeout(() => {
    if (!li.isConnected) return;
    if (Drag.active || li.querySelector('.todo__input')) {
      placeProject(li, 300);
      return;
    }
    const project = Store.project(li.dataset.id);
    if (!project) return;
    const ul = projectList(project.kind);
    const byId = new Map([...ul.children].map((x) => [x.dataset.id, x]));
    const nodes = orderedProjects(project.kind).map((p) => byId.get(p.id)).filter(Boolean);
    flip(() => reorderChildren(ul, nodes), () => [...ul.children, ul.nextElementSibling]);
  }, delay);
}

function setMeter(meter, fraction) {
  meter.firstElementChild.style.width = `${Math.round(Math.min(1, fraction) * 1000) / 10}%`;
  meter.setAttribute('role', 'meter');
  meter.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
}

function updateProject(li) {
  const project = Store.project(li.dataset.id);
  if (!project) return;
  const blocks = Store.pblocks(project.id);
  const stats = Projects.stats(blocks, projectChecks, currentDay);
  const open = Store.isProjectOpen(project.id);
  li.classList.toggle('is-open', open);
  li.classList.toggle('is-finished', stats.finished);

  // Header: title, days left, IN GENERAL %
  li.querySelector('.project__title').textContent = project.name;
  const head = li.querySelector('.project__head');
  head.setAttribute('aria-expanded', String(open));
  head.setAttribute('aria-label', `${project.name}${stats.finished ? ', finished' : ''}`);
  const left = li.querySelector('.project__left');
  const deadline = Projects.deadlineLabel(project.deadline, currentDay);
  left.hidden = !deadline;
  left.textContent = deadline ? deadline.text : '';
  left.classList.toggle('is-overdue', !!(deadline && deadline.overdue));
  li.querySelector('.project__pct').textContent = pct(stats.general);
  const subtitle = li.querySelector('.project__subtitle');
  subtitle.textContent = project.subtitle || '';

  // Open: the blocks, then Routines and IN GENERAL
  for (const bLi of li._host.ul.querySelectorAll(':scope > .pblock[data-id]')) {
    const block = Store.pblock(bLi.dataset.id);
    if (block) paintProjectBlock(bLi, block, stats);
  }
  li.querySelector('.project__routines').hidden = !stats.routines.length;
  li.querySelector('.routine-list').replaceChildren(...stats.routines.map((r) => {
    const row = document.createElement('li');
    row.className = 'routine';
    row.innerHTML = `<p class="meter-row"><span class="meter-row__name"></span><span class="meter-row__pct"></span></p>
      <span class="meter"><span class="meter__fill"></span></span>`;
    row.querySelector('.meter-row__name').textContent = r.text;
    row.querySelector('.meter-row__pct').textContent = pct(r.pct);
    setMeter(row.querySelector('.meter'), r.pct);
    return row;
  }));
  li.querySelector('.meter-row--general .meter-row__pct').textContent = pct(stats.general);
  for (const meter of li.querySelectorAll('.project__general .meter, .project__closed .meter')) {
    setMeter(meter, stats.general);
  }

  // Closed: today's tasks, or else the next dated ones
  let tasks = Projects.tasksFor(blocks, projectChecks, currentDay);
  let when = 'Today';
  if (!tasks.length) {
    const next = Projects.nextTasks(blocks, currentDay);
    tasks = next ? next.blocks.map((block) => ({ block, done: false })) : [];
    when = next ? Projects.formatDate(next.due, currentDay) : null;
  }
  const whenEl = li.querySelector('.project__when');
  whenEl.hidden = !when;
  whenEl.textContent = when || '';
  li.querySelector('.project__today').replaceChildren(...tasks.map(({ block, done }) => {
    const row = document.createElement('li');
    row.className = `ptoday${done ? ' is-done' : ''}`;
    row.dataset.id = block.id;
    row.innerHTML = `<button class="check check--xs" type="button">${CHECK_SVG}</button><span class="todo__text"></span>`;
    row.querySelector('.todo__text').textContent = block.section ? `${block.text} // ${block.section}` : block.text;
    row.querySelector('.check').setAttribute('aria-label', `${done ? 'Uncheck' : 'Check'} ${block.text}`);
    return row;
  }));
}

/* ----- A project's tasks in the To Do "Today" list ----- */

// Every project's tasks for today: dated today, overdue (until done) and
// routines due today. at = when it was checked, for the order.
function projectTodayTasks() {
  const out = [];
  for (const kind of PROJECT_KINDS) {
    for (const project of Store.projects(kind)) {
      for (const t of Projects.tasksFor(Store.pblocks(project.id), projectChecks, currentDay, { withOverdue: true })) {
        const checks = projectChecks(t.block.id);
        const at = t.routine ? checks && checks[currentDay] : t.block.doneAt;
        out.push({ ...t, project, at: at || null });
      }
    }
  }
  return out;
}

function createProjectTodo(task) {
  const { block, project } = task;
  const li = document.createElement('li');
  li.className = `todo todo--project${task.done ? ' is-done' : ''}`;
  li.dataset.key = `p:${block.id}`;
  li.dataset.block = block.id;
  li.innerHTML = `
    <button class="check check--sm" type="button">${CHECK_SVG}</button>
    <span class="todo__body"><span class="todo__text"></span><span class="chips"></span></span>`;
  li.querySelector('.todo__text').textContent = block.text;
  const chips = [project.name, block.section].filter(Boolean).map((text) => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = text;
    return chip;
  });
  if (task.overdue) {
    const chip = document.createElement('span');
    chip.className = 'chip chip--dark';
    chip.textContent = Projects.formatDate(block.due, currentDay);
    chips.push(chip);
  }
  li.querySelector('.chips').replaceChildren(...chips);
  li.querySelector('.check').setAttribute('aria-label', `${task.done ? 'Uncheck' : 'Check'} ${block.text}`);
  li.querySelector('.check').addEventListener('click', () => toggleProjectTodo(li));
  return li;
}

// Checked here, checked in the project (and the other way round)
function toggleProjectTodo(li) {
  const block = Store.pblock(li.dataset.block);
  if (!block) return;
  const done = !Store.isPTaskDone(block);
  Store.setPTaskDone(block.id, done);
  li.classList.toggle('is-done', done);
  li.querySelector('.check').setAttribute('aria-label', `${done ? 'Uncheck' : 'Check'} ${block.text}`);
  const card = projectCard(block.projectId);
  if (card) {
    Store.resection(block.projectId);
    updateProject(card);
    const finished = projectStats(block.projectId).finished;
    if (finished !== card._finished) {
      card._finished = finished;
      placeProject(card, 0);
    }
  }
  const ul = todoUl('today');
  clearTimeout(ul._placeTimer);
  ul._placeTimer = setTimeout(() => placeTodos('today'), COMPLETE_DELAY_MS);
}

/* ----- Date chip: change or remove a task's date ----- */

function closeDatePicker() {
  const pop = document.querySelector('.date-pop');
  if (pop) pop.remove();
  document.removeEventListener('pointerdown', onDatePickerOutside, true);
}

function onDatePickerOutside(e) {
  if (!e.target.closest('.date-pop') && !e.target.closest('.pblock__chip')) closeDatePicker();
}

function openDatePicker(host, li) {
  closeDatePicker();
  const item = host.get(li.dataset.id);
  if (!item) return;
  const pop = document.createElement('div');
  pop.className = 'date-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', `Date of ${item.text}`);
  pop.innerHTML = `
    <label class="date-pop__btn">${item.repeat || !item.due ? 'Pick a date' : 'Change date'}
      <input class="date-pop__input" type="date"></label>
    <button class="date-pop__btn date-pop__btn--remove" type="button">${item.repeat ? 'Stop repeating' : 'Remove date'}</button>`;
  const input = pop.querySelector('input');
  input.value = item.due || currentDay;
  const apply = (fields) => {
    closeDatePicker();
    host.update(item.id, { ...item, ...fields });
    li.replaceWith(host.create(host.get(item.id)));
    host.changed();
  };
  input.addEventListener('change', () => {
    if (input.value) apply({ due: input.value, repeat: null });
    else apply({ due: null, repeat: null }); // cleared in the picker
  });
  pop.querySelector('.date-pop__btn--remove').addEventListener('click', () => apply({ due: null, repeat: null }));

  // Under the chip (above it near the bottom of the screen)
  document.body.appendChild(pop);
  const chip = li.querySelector('.pblock__chip').getBoundingClientRect();
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const below = chip.bottom + 6 + height < window.innerHeight - 60;
  pop.style.left = `${Math.max(8, Math.min(chip.left, window.innerWidth - width - 8))}px`;
  pop.style.top = `${below ? chip.bottom + 6 : chip.top - 6 - height}px`;
  document.addEventListener('pointerdown', onDatePickerOutside, true);
  // Straight to the calendar where the browser allows it (inside the tap)
  try {
    input.showPicker();
  } catch (err) { /* the "Change date" button opens it */ }
}

/* ----- Add / edit a project (a sheet over the screen) ----- */

const sheet = {
  el: document.querySelector('.sheet'),
  form: document.querySelector('.sheet__form'),
  kind: 'personal',
  id: null, // the project being edited; null = a new one
  armed: false, // "Delete" was tapped once
};

function openProjectSheet({ id = null, kind = 'personal' }) {
  const project = id && Store.project(id);
  const f = sheet.form;
  sheet.id = project ? project.id : null;
  sheet.kind = project ? project.kind : kind;
  sheet.armed = false;
  f.setAttribute('aria-label', project ? 'Edit project' : 'New project');
  f.elements.name.value = project ? project.name : '';
  f.elements.name.classList.remove('is-missing');
  updateSheetButton();
  f.elements.subtitle.value = project ? project.subtitle || '' : '';
  setSheetDeadline(project ? project.deadline : null);
  for (const el of f.querySelectorAll('[data-edit]')) el.hidden = !project;
  const select = f.elements.goal;
  select.replaceChildren(new Option('None', ''), ...orderedGoals().map((g) => new Option(g.text, g.id)));
  select.value = project && project.goalId && Store.todo('goals', project.goalId) ? project.goalId : '';
  const del = f.querySelector('.sheet__delete');
  del.textContent = 'Delete project';
  del.classList.remove('is-armed');
  sheet.el.hidden = false;
  if (!project) f.elements.name.focus(); // inside the tap, so iOS shows the keyboard
}

function closeProjectSheet() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  sheet.el.hidden = true;
}

// A new project's button shows the name being typed ("Surfing website");
// editing says "Save"
function updateSheetButton() {
  const name = sheet.form.elements.name.value.trim();
  sheet.form.querySelector('.sheet__save').textContent = sheet.id ? 'Save' : name || 'Add project';
}

// null = no deadline: the field shows "Deadline", like the others' placeholders
function setSheetDeadline(date) {
  const f = sheet.form;
  f.elements.deadline.value = date || '';
  f.querySelector('.sheet__date').classList.toggle('is-empty', !date);
  f.querySelector('.sheet__date-text').textContent = date ? Projects.formatDate(date, currentDay) : 'Deadline';
  f.querySelector('.sheet__clear').hidden = !date;
}

function saveProjectSheet() {
  const f = sheet.form;
  const name = f.elements.name.value.trim();
  if (!name) {
    f.elements.name.focus();
    f.elements.name.classList.add('is-missing');
    return;
  }
  const fields = {
    name,
    subtitle: f.elements.subtitle.value.trim(),
    deadline: f.elements.deadline.value || null,
  };
  if (sheet.id) {
    Store.updateProject(sheet.id, { ...fields, goalId: f.elements.goal.value || null });
    const card = projectCard(sheet.id);
    if (card) updateProject(card);
  } else {
    const project = Store.addProject(sheet.kind, fields);
    const ul = projectList(sheet.kind);
    // Before the finished ones at the end
    const firstFinished = [...ul.children].find((x) => x.classList.contains('is-finished'));
    ul.insertBefore(createProject(project), firstFinished || null);
  }
  closeProjectSheet();
  renderGoals(); // "SEE THE PROJECT" chips
  renderTodoList('today'); // project names on the chips
}

function deleteFromSheet() {
  const del = sheet.form.querySelector('.sheet__delete');
  if (!sheet.armed) {
    sheet.armed = true;
    del.textContent = 'Tap again to delete';
    del.classList.add('is-armed');
    return;
  }
  const card = projectCard(sheet.id);
  Store.removeProject(sheet.id);
  if (card) card.remove();
  closeProjectSheet();
  renderGoals();
  renderTodoList('today');
}

// "SEE THE PROJECT" on a goal: open the project and scroll to it
function showProject(id) {
  const project = Store.project(id);
  if (!project) return;
  showScreen('projects');
  showPageTab('projects', project.kind);
  Store.setProjectOpen(id, true);
  const card = projectCard(id);
  if (!card) return;
  updateProject(card);
  const screen = document.getElementById('projects');
  const top = card.getBoundingClientRect().top - screen.getBoundingClientRect().top + screen.scrollTop;
  screen.scrollTop = Math.max(0, top - 60);
}

function initProjects() {
  for (const kind of PROJECT_KINDS) {
    const addEl = document.querySelector(`.project-add[data-kind="${kind}"]`);
    renderAddButton(addEl);
    addEl.addEventListener('click', (e) => {
      if (e.target.closest('.todo-add__btn')) openProjectSheet({ kind });
    });
  }
  const f = sheet.form;
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    saveProjectSheet();
  });
  f.elements.name.addEventListener('input', () => {
    f.elements.name.classList.remove('is-missing');
    updateSheetButton();
  });
  // Enter in Name goes on to Subtitle; in Subtitle it saves (the form's submit)
  f.elements.name.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    f.elements.subtitle.focus();
  });
  f.elements.deadline.addEventListener('change', () => setSheetDeadline(f.elements.deadline.value || null));
  f.querySelector('.sheet__clear').addEventListener('click', () => setSheetDeadline(null));
  f.querySelector('.sheet__cancel').addEventListener('click', closeProjectSheet);
  f.querySelector('.sheet__delete').addEventListener('click', deleteFromSheet);
  sheet.el.addEventListener('click', (e) => {
    if (e.target === sheet.el) closeProjectSheet(); // the backdrop
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!sheet.el.hidden) closeProjectSheet();
    closeDatePicker();
  });
  // The screen scrolls under an open date picker: close it
  for (const screen of document.querySelectorAll('.screen')) screen.addEventListener('scroll', closeDatePicker, { passive: true });
}

/* ---------- Drag and drop ----------
   Long press, then move without lifting: the item lifts and follows the
   pointer while the items around it slide out of the way; releasing drops
   it there. The first `min` items (checked ones pinned at the top) and the
   items from `max` on (Must-Be's checked ones at the bottom) can't be
   passed. Near the top or bottom edge the screen scrolls along. Positions
   are kept in screen-content coordinates so scrolling mid-drag is fine. */

const DRAG_SCALE = 1.03;
const DRAG_SHIFT_MS = 200; // others making room
const DRAG_SETTLE_MS = 250; // the drop
const AUTOSCROLL_EDGE_PX = 80;
const AUTOSCROLL_MAX_PX = 12; // per frame, right at the edge

// clientY of a pointer or touch event
const eventY = (e) => (e.touches ? (e.touches[0] || e.changedTouches[0]).clientY : e.clientY);

const Drag = {
  active: null,

  // cfg: { el, min, max, onDrop(ids) } with ids = the new order from index
  // min up to max (default: to the end).
  // startY: where the press began, so the item stays under the finger.
  start(cfg, e, startY) {
    const { el } = cfg;
    if (!el.isConnected) return; // re-rendered meanwhile
    const siblings = [...el.parentElement.children];
    for (const s of siblings) s.getAnimations().forEach((a) => a.cancel());
    const scroller = el.closest('.screen');
    const scroll0 = scroller.scrollTop;
    const boxes = siblings.map((s) => {
      const r = s.getBoundingClientRect();
      return { top: r.top + scroll0, height: r.height };
    });
    const from = siblings.indexOf(el);
    this.active = {
      cfg, el, siblings, boxes, from, to: from, scroller, scroll0,
      min: Math.min(cfg.min || 0, from),
      max: Math.max(cfg.max === undefined ? siblings.length : cfg.max, from + 1),
      startY, y: eventY(e), frame: 0,
    };

    el.classList.add('is-lifted');
    el.style.transition = 'none';
    for (const s of siblings) if (s !== el) s.style.transition = `transform ${DRAG_SHIFT_MS}ms ${EASE_OUT}`;
    document.body.classList.add('is-dragging');

    // Window listeners: the pointer leaves the item. Touch events too, in
    // case the browser stops sending pointer events mid-gesture.
    this.onMove = (ev) => {
      if (ev.type === 'touchmove') ev.preventDefault(); // no scrolling
      this.active.y = eventY(ev);
      this.update();
    };
    this.onEnd = (ev) => {
      if (ev.type === 'pointercancel' && ev.pointerType === 'touch') return; // touchend follows
      this.drop();
    };
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('touchmove', this.onMove, { passive: false });
    for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) {
      window.addEventListener(type, this.onEnd);
    }
    this.update();
    this.scrollLoop();
  },

  update() {
    const a = this.active;
    const dy = a.y - a.startY + a.scroller.scrollTop - a.scroll0;
    a.el.style.transform = `translateY(${dy}px) scale(${DRAG_SCALE})`;

    const box = a.boxes[a.from];
    const center = box.top + dy + box.height / 2;
    const mid = (i) => a.boxes[i].top + a.boxes[i].height / 2;
    let to = a.from;
    while (to > a.min && center < mid(to - 1)) to--;
    while (to < a.max - 1 && center > mid(to + 1)) to++;
    if (to === a.to) return;
    a.to = to;

    a.siblings.forEach((s, i) => {
      if (s === a.el) return;
      let shift = 0;
      if (i > a.from && i <= to) shift = -box.height;
      else if (i < a.from && i >= to) shift = box.height;
      s.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  },

  // Faster the closer the pointer gets to the edge (the tab bar counts as edge)
  scrollLoop() {
    const a = this.active;
    if (!a) return;
    const r = a.scroller.getBoundingClientRect();
    const top = r.top + AUTOSCROLL_EDGE_PX;
    const bottom = r.bottom - document.querySelector('.tabbar').offsetHeight - AUTOSCROLL_EDGE_PX;
    const ratio = a.y < top ? (a.y - top) / AUTOSCROLL_EDGE_PX : a.y > bottom ? (a.y - bottom) / AUTOSCROLL_EDGE_PX : 0;
    if (ratio) {
      const before = a.scroller.scrollTop;
      a.scroller.scrollTop += Math.max(-1, Math.min(1, ratio)) * AUTOSCROLL_MAX_PX;
      if (a.scroller.scrollTop !== before) this.update();
    }
    a.frame = requestAnimationFrame(() => this.scrollLoop());
  },

  // Into the new order, then FLIP everything from where it's seen to its
  // real place: the dragged item settles, the others finish making room.
  drop() {
    const a = this.active;
    this.active = null;
    cancelAnimationFrame(a.frame);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('touchmove', this.onMove, { passive: false });
    for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) {
      window.removeEventListener(type, this.onEnd);
    }
    document.body.classList.remove('is-dragging');

    const order = a.siblings.filter((s) => s !== a.el);
    order.splice(a.to, 0, a.el);
    const center = (s) => {
      const r = s.getBoundingClientRect();
      return r.top + r.height / 2;
    };
    const before = new Map(a.siblings.map((s) => [s, center(s)]));
    for (const s of a.siblings) {
      s.style.transition = 'none';
      s.style.transform = '';
    }
    reorderChildren(a.el.parentElement, order);
    a.el.style.transition = `box-shadow ${DRAG_SETTLE_MS}ms ease, background-color ${DRAG_SETTLE_MS}ms ease`;
    a.el.classList.remove('is-lifted');

    for (const s of a.siblings) {
      const dy = before.get(s) - center(s);
      const scale = s === a.el ? ` scale(${DRAG_SCALE})` : '';
      if (Math.abs(dy) < 0.5 && !scale) continue;
      s.animate([{ transform: `translateY(${dy}px)${scale}` }, { transform: 'none' }],
        { duration: DRAG_SETTLE_MS, easing: EASE_OUT });
    }
    setTimeout(() => a.siblings.forEach((s) => { s.style.transition = ''; }), DRAG_SETTLE_MS);

    // Lines still being typed have no id yet and don't count
    if (a.to !== a.from) a.cfg.onDrop(order.slice(a.min, a.max).map((s) => s.dataset.id).filter(Boolean));
  },
};

/* ---------- Trackers ----------
   Sleep: one bar per day (the day of waking up) on a time axis running from
   18:00 at the top to 17:00 at the bottom. The bars sit in a horizontal
   scroller; pinching changes the day width (--pitch) between "about a
   week" and "the whole month". A bedtime can be saved alone: that open
   night is a fading bar until its wake-up is added. Mood: one square per
   day of the month, split diagonally (first / last mood) when a day has
   several entries.
   Each tracker has a card for today; tapping a past day picks it (orange
   outline) and the card edits that day instead. */

const HOUR_PX = 17; // one hour on the sleep chart
const CHART_HOURS = 24;
const DAYS_ZOOMED_IN = 7.5; // days in view at the widest zoom
const DAYS_DEFAULT = 15.7; // days in view at first, as in the mockup (22px a day)
const BAR_RATIO = 0.78; // bar width / day width
const BAR_NUMBER_MIN_PX = 14; // narrower bars hide their day number
const NUMBER_LINE_MIN = 9.5 * 60; // 03:30: where day numbers and "+" sit without data
const CARD_TOP_MIN = 17.25 * 60; // 11:15: the card's label line when over the chart
const DEFAULT_NIGHT = { bed: '23:00', wake: '07:00' };
const OPEN_SOLID = 0.55; // an open night's bar is solid down to here, then fades (styles.css)
const NO_TIME = '… …'; // an empty time on the sleep card

// The chips' rows, in order
const MOOD_ROWS = [['happy', 'okay', 'meh'], ['calm', 'sad', 'angry'], ['anxious', 'tired']];

const tracker = {
  sleep: { month: null, pick: null, draft: null, pitch: null, slot: null },
  mood: { month: null, pick: null, armed: null },
  clients: { month: null, pick: null },
};

const minToPx = (min) => (min / 60) * HOUR_PX;

function trackerEls(name) {
  const root = document.querySelector(`.tracker--${name}`);
  return {
    root,
    prev: root.querySelector('[data-step="-1"]'),
    next: root.querySelector('[data-step="1"]'),
    monthName: root.querySelector('.tracker__month-name'),
    label: root.querySelector('.tracker__label'),
    card: root.querySelector('.tracker-card'),
  };
}

// Back to the earliest data, and at least one month back. No future months,
// except one holding tonight's open night (Nov 30 evening -> Dec 1).
function trackerMonths(data) {
  let last = Stats.monthOf(currentDay);
  let first = Stats.addMonths(last, -1);
  for (const key of Object.keys(data)) {
    const month = Stats.monthOf(key);
    if (month < first) first = month;
    if (month > last) last = month;
  }
  return { first, last };
}

function renderTrackerHeader(t, state, data) {
  const { first, last } = trackerMonths(data);
  if (!state.month || state.month > last) state.month = last;
  if (state.month < first) state.month = first;
  t.monthName.textContent = monthLabel(state.month);
  t.prev.disabled = state.month <= first;
  t.next.disabled = state.month >= last;
  t.label.textContent = state.pick && state.pick !== currentDay ? shortDate(state.pick) : 'Today';
}

const monthKeys = (month) =>
  Array.from({ length: Trackers.daysInMonth(month) }, (_, i) => `${month}-${pad(i + 1)}`);

function renderTrackers({ scroll = false } = {}) {
  renderSleep({ scroll });
  renderMood();
  renderClients();
}

/* ----- Sleep ----- */

function sleepPitchRange() {
  const width = els.sleepScroll.clientWidth || 330;
  const days = Trackers.daysInMonth(tracker.sleep.month);
  const max = width / DAYS_ZOOMED_IN;
  return { min: Math.min(width / days, max), max };
}

function sleepPitch() {
  const { min, max } = sleepPitchRange();
  const p = tracker.sleep.pitch === null ? (els.sleepScroll.clientWidth || 330) / DAYS_DEFAULT : tracker.sleep.pitch;
  return Math.min(max, Math.max(min, p));
}

/* An open night (bedtime, no wake-up) is "tonight" for 24h after its
   bedtime: it's orange and today's card fills it in. After that it stays
   open (a pale bar to pick and finish or delete) but stops holding the card. */
function tonight() {
  let best = null;
  for (const [key, night] of Object.entries(Store.data.sleep)) {
    if (night.wake || (best && key < best)) continue;
    if (Trackers.openFor(key, night.bed, currentDay, nowTime()) <= Trackers.DAY_MIN) best = key;
  }
  return best;
}

// From 18:00 (the chart's top) today's card is for the coming night
const isEvening = () => Trackers.toMinutes(nowTime()) >= Trackers.CHART_START;

// What today's card is about: a picked day, tonight's open night, Done!
// (today's night is in, before the evening), or a new night: before the
// usual wake-up or in the evening it starts with only a bedtime.
function sleepSlot() {
  const state = tracker.sleep;
  if (state.pick) return `pick:${state.pick}`;
  const open = tonight();
  if (open) return `open:${open}`;
  const today = Store.data.sleep[currentDay];
  if (today && today.wake && !isEvening()) return 'done';
  const wake = (latestNight() || DEFAULT_NIGHT).wake;
  const asleep = isEvening() || Trackers.toMinutes(nowTime()) < Trackers.toMinutes(wake);
  return asleep ? 'new:night' : 'new:day';
}

// Day width only: everything inside the track is laid out from --pitch
function applySleepPitch(pitch) {
  const track = els.sleepTrack;
  track.style.setProperty('--pitch', `${pitch}px`);
  track.style.width = `${pitch * Trackers.daysInMonth(tracker.sleep.month)}px`;
  track.classList.toggle('is-narrow', pitch * BAR_RATIO < BAR_NUMBER_MIN_PX);
}

function renderSleep({ scroll = false } = {}) {
  const state = tracker.sleep;
  const t = els.sleep;
  renderTrackerHeader(t, state, Store.data.sleep);

  const sleep = Store.data.sleep;
  const today = sleep[currentDay];
  const open = tonight();
  els.sleepLast.textContent =
    `last night ${today && today.wake ? Trackers.formatDuration(Trackers.duration(today.bed, today.wake)) : '–'}`;
  const avg = Trackers.monthAverage(sleep, state.month);
  els.sleepAvg.textContent = `avg ${avg === null ? '–' : Trackers.formatDuration(avg)}`;

  // Bars
  const keys = monthKeys(state.month);
  const spans = keys.map((key) => sleep[key] && Trackers.span(sleep[key].bed, sleep[key].wake));
  const shown = spans.filter(Boolean);
  const closed = spans.filter((s, i) => s && sleep[keys[i]].wake);
  // Day numbers and "+" share one line: the middle of the month's nights
  const line = closed.length
    ? closed.reduce((sum, s) => sum + (Math.max(0, s.start) + Math.min(Trackers.DAY_MIN, s.end)) / 2, 0) / closed.length
    : NUMBER_LINE_MIN;

  const track = els.sleepTrack;
  track.textContent = '';
  keys.forEach((key, i) => {
    if (key > currentDay && !sleep[key]) return; // future days stay empty
    const s = spans[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.day = key;
    btn.style.setProperty('--i', i);
    if (s) {
      const top = minToPx(Math.max(0, s.start));
      const bottom = minToPx(Math.min(Trackers.DAY_MIN, s.end));
      const { bed, wake } = sleep[key];
      btn.className = wake ? 'sleep-bar' : 'sleep-bar is-open';
      btn.style.top = `${top}px`;
      btn.style.height = `${Math.max(bottom - top, 4)}px`;
      btn.setAttribute('aria-label', `${shortDate(key)}: ${bed}–${wake || '…'}`);
      const num = document.createElement('span');
      num.className = 'sleep-bar__day';
      num.textContent = String(i + 1);
      // An open bar fades out: its number stays in the solid top part
      const numBottom = wake ? bottom : top + (bottom - top) * OPEN_SOLID;
      num.style.top = `${Math.min(Math.max(minToPx(line), top + 8), numBottom - 8) - top}px`;
      if (bottom - top < 16) num.hidden = true;
      btn.append(num);
    } else {
      btn.className = 'sleep-plus';
      btn.style.top = `${minToPx(line)}px`;
      btn.textContent = '+';
      btn.setAttribute('aria-label', `Add ${shortDate(key)}`);
    }
    // Tonight's open night is the orange one while it lasts
    btn.classList.toggle('is-today', key === (open || currentDay));
    btn.classList.toggle('is-picked', key === state.pick);
    track.append(btn);
  });

  applySleepPitch(sleepPitch());

  // The card sits over the empty lower part of the chart, as in the mockup,
  // unless a night reaches down there (e.g. 4:00–17:00): then it goes below.
  const clear = shown.every((s) => s.end <= CARD_TOP_MIN - 30);
  t.root.classList.toggle('is-card-over', clear);

  if (scroll) scrollSleepToDay();
  renderSleepCard();
}

// Today or tonight (or the month's last day) near the right edge of the view
function scrollSleepToDay() {
  const sc = els.sleepScroll;
  // Hidden (another tab is open): showPageTab scrolls it later
  tracker.sleep.scrollPending = !sc.clientWidth;
  if (tracker.sleep.scrollPending) return;
  const keys = monthKeys(tracker.sleep.month);
  const day = tonight() || currentDay;
  const last = keys.includes(day) ? keys.indexOf(day) : keys.length - 1;
  const pitch = sleepPitch();
  sc.scrollLeft = Math.max(0, (last + 1.5) * pitch - sc.clientWidth);
}

/* The draft's day: a picked day or tonight's open night. A new night has
   no day until it's saved: with a wake-up it's today's night, with only a
   bedtime it's the night that bedtime starts (Trackers.nightDay). */
function renderSleepCard() {
  const state = tracker.sleep;
  const slot = sleepSlot();
  state.slot = slot;
  const done = slot === 'done';
  els.sleep.card.classList.toggle('is-done', done);
  if (done) {
    state.draft = null;
    return;
  }
  if (!state.draft || state.draft.slot !== slot) {
    const [kind, arg] = slot.split(':');
    const day = kind === 'new' ? null : arg;
    const night = day && Store.data.sleep[day];
    const latest = latestNight() || DEFAULT_NIGHT;
    if (night) state.draft = { slot, day, bed: night.bed, wake: night.wake };
    else state.draft = { slot, day, bed: latest.bed, wake: arg === 'night' ? null : latest.wake };
  }
  for (const name of ['bed', 'wake']) setSleepField(name, state.draft[name]);
  els.sleepError.textContent = '';
}

function setSleepField(name, time) {
  els.sleepValues[name].textContent = time ? Trackers.formatTime(time) : NO_TIME;
  els.sleepValues[name].classList.toggle('is-empty', !time);
  els.sleepInputs[name].value = time || '';
}

// The latest finished night, for the card's starting times
function latestNight() {
  const keys = Object.keys(Store.data.sleep).filter((k) => Store.data.sleep[k].wake).sort();
  return keys.length ? Store.data.sleep[keys[keys.length - 1]] : null;
}

function pickSleepDay(key) {
  const state = tracker.sleep;
  // Tapping the picked day again lets go (today's card goes back to Done!)
  state.pick = state.pick === key ? null : key;
  state.draft = null;
  renderSleep();
}

function saveSleep() {
  const state = tracker.sleep;
  if (!state.draft) return;
  const { day, bed, wake } = state.draft;
  let problem = null;
  if (!bed && !(day && !wake && Store.data.sleep[day])) problem = 'Add a bedtime';
  else if (bed && wake) problem = Trackers.problem(bed, wake);
  if (problem) {
    els.sleepError.textContent = problem;
    return;
  }
  if (!bed) Store.setSleep(day, null); // both cleared: delete the night
  else if (wake) Store.setSleep(day || currentDay, bed, wake);
  else Store.setSleep(day || Trackers.nightDay(bed, currentDay, nowTime()), bed, null);
  state.pick = null;
  state.draft = null;
  renderSleep();
}

// Two-finger pinch on the chart changes the day width around the point
// between the fingers. touch-action on the scroller stops the page zoom.
function initSleepPinch() {
  const sc = els.sleepScroll;
  let pinch = null;
  const gap = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const midX = (t) => (t[0].clientX + t[1].clientX) / 2 - sc.getBoundingClientRect().left;

  const zoom = (pitch, day, mid) => {
    const { min, max } = sleepPitchRange();
    const p = Math.min(max, Math.max(min, pitch));
    tracker.sleep.pitch = p;
    applySleepPitch(p);
    sc.scrollLeft = day * p - mid;
  };

  sc.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    const pitch = sleepPitch();
    pinch = { gap: gap(e.touches), pitch, day: (sc.scrollLeft + midX(e.touches)) / pitch };
  }, { passive: false });

  sc.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    zoom(pinch.pitch * (gap(e.touches) / pinch.gap), pinch.day, midX(e.touches));
  }, { passive: false });

  const end = (e) => {
    if (e.touches.length < 2) pinch = null;
  };
  sc.addEventListener('touchend', end);
  sc.addEventListener('touchcancel', end);
  // Safari's own pinch gesture events
  for (const type of ['gesturestart', 'gesturechange']) {
    sc.addEventListener(type, (e) => e.preventDefault());
  }

  // Trackpad pinch on a computer arrives as ctrl + wheel
  sc.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const old = sleepPitch();
    const mid = e.clientX - sc.getBoundingClientRect().left;
    zoom(old * Math.exp(-e.deltaY / 100), (sc.scrollLeft + mid) / old, mid);
  }, { passive: false });
}

function initSleep() {
  els.sleep = trackerEls('sleep');
  const root = els.sleep.root;
  els.sleepLast = $('#sleep-last');
  els.sleepAvg = $('#sleep-avg');
  els.sleepScroll = root.querySelector('.sleep-chart__scroll');
  els.sleepTrack = root.querySelector('.sleep-chart__track');
  els.sleepError = root.querySelector('.sleep-card__error');
  els.sleepInputs = {};
  els.sleepValues = {};
  for (const name of ['bed', 'wake']) {
    els.sleepInputs[name] = root.querySelector(`input[name="${name}"]`);
    els.sleepValues[name] = root.querySelector(`[data-for="${name}"]`);
  }

  // Hour labels: 18 … 23, 00, 1 … 17
  const hours = root.querySelector('.sleep-chart__hours');
  for (let i = 0; i < CHART_HOURS; i++) {
    const h = (18 + i) % 24;
    const label = document.createElement('span');
    label.textContent = h === 0 ? '00' : String(h);
    label.style.top = `${i * HOUR_PX}px`;
    hours.append(label);
  }

  for (const btn of [els.sleep.prev, els.sleep.next]) {
    btn.addEventListener('click', () => {
      tracker.sleep.month = Stats.addMonths(tracker.sleep.month, Number(btn.dataset.step));
      tracker.sleep.pick = null;
      tracker.sleep.draft = null;
      renderSleep({ scroll: true });
    });
  }

  els.sleepTrack.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-day]');
    if (btn) pickSleepDay(btn.dataset.day);
  });

  for (const [name, input] of Object.entries(els.sleepInputs)) {
    const update = () => {
      // No draft: the card shows Done!. Cleared in the picker: no time.
      if (!tracker.sleep.draft) return;
      const time = input.value ? input.value.slice(0, 5) : null;
      tracker.sleep.draft[name] = time;
      setSleepField(name, time);
      els.sleepError.textContent = '';
    };
    input.addEventListener('input', update);
    input.addEventListener('change', update);
    // A mouse click doesn't open the (invisible) input's picker by itself
    input.addEventListener('click', () => {
      if (matchMedia('(pointer: fine)').matches && input.showPicker) {
        try { input.showPicker(); } catch (err) { /* not allowed here */ }
      }
    });
  }

  root.querySelector('.tracker-save').addEventListener('click', saveSleep);
  initSleepPinch();
  window.addEventListener('resize', () => renderSleep());
}

/* ----- Mood ----- */

function renderMood() {
  const state = tracker.mood;
  const t = els.mood;
  renderTrackerHeader(t, state, Store.data.mood);

  // One mood fills the square; two or more split it diagonally: the first
  // of the day top left, the last bottom right
  const grid = els.moodGrid;
  grid.textContent = '';
  for (const key of monthKeys(state.month)) {
    const sq = document.createElement('button');
    sq.type = 'button';
    sq.className = 'mood-day';
    sq.dataset.day = key;
    const list = Store.data.mood[key] || [];
    if (list.length) sq.dataset.mood = list[0].mood;
    if (list.length > 1) sq.dataset.last = list[list.length - 1].mood;
    sq.disabled = key > currentDay;
    sq.classList.toggle('is-picked', key === state.pick);
    sq.setAttribute('aria-label',
      `${shortDate(key)}${list.length ? `: ${list.map((e) => e.mood).join(', ')}` : ''}`);
    grid.append(sq);
  }
  renderMoodEntries();
}

// "8:14 anxious · 21:30 calm" under the chips. A tap arms an entry
// ("delete?"), a second tap deletes it.
function renderMoodEntries() {
  const state = tracker.mood;
  const list = Store.data.mood[state.pick || currentDay] || [];
  const box = els.moodEntries;
  box.textContent = '';
  list.forEach((entry, i) => {
    if (i) box.append(' · ');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mood-entry';
    btn.dataset.id = entry.id;
    const armed = entry.id === state.armed;
    btn.classList.toggle('is-armed', armed);
    const time = entry.time ? `${Trackers.formatTime(entry.time)} ` : '';
    btn.textContent = armed ? `delete ${entry.mood}?` : `${time}${entry.mood}`;
    btn.setAttribute('aria-label', armed ? `Tap again to delete ${time}${entry.mood}` : `${time}${entry.mood}, tap to delete`);
    box.append(btn);
  });
  box.hidden = !list.length;
}

function initMood() {
  els.mood = trackerEls('mood');
  const root = els.mood.root;
  els.moodGrid = root.querySelector('.mood-grid');
  els.moodChips = root.querySelector('.mood-chips');
  els.moodEntries = root.querySelector('.mood-entries');

  for (const moods of MOOD_ROWS) {
    const row = document.createElement('div');
    row.className = 'mood-chips__row';
    for (const mood of moods) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'mood-chip';
      chip.dataset.mood = mood;
      chip.innerHTML = `<span>${mood}</span>`;
      row.append(chip);
    }
    els.moodChips.append(row);
  }

  for (const btn of [els.mood.prev, els.mood.next]) {
    btn.addEventListener('click', () => {
      tracker.mood.month = Stats.addMonths(tracker.mood.month, Number(btn.dataset.step));
      tracker.mood.pick = null;
      tracker.mood.armed = null;
      renderMood();
    });
  }

  // A past day picks it: the card shows and adds to that day. Tapping it
  // again, or today, goes back to today.
  els.moodGrid.addEventListener('click', (e) => {
    const sq = e.target.closest('.mood-day');
    if (!sq || sq.disabled) return;
    const state = tracker.mood;
    const day = sq.dataset.day;
    state.pick = state.pick === day || day === currentDay ? null : day;
    state.armed = null;
    renderMood();
  });

  // Every tap on a chip adds an entry, timed now
  els.moodChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.mood-chip');
    if (!chip) return;
    tracker.mood.armed = null;
    Store.addMood(tracker.mood.pick || currentDay, chip.dataset.mood, nowTime());
    renderMood();
  });

  els.moodEntries.addEventListener('click', (e) => {
    const btn = e.target.closest('.mood-entry');
    if (!btn) return;
    const state = tracker.mood;
    if (state.armed === btn.dataset.id) {
      Store.deleteMood(state.pick || currentDay, btn.dataset.id);
      state.armed = null;
      renderMood();
    } else {
      state.armed = btn.dataset.id;
      renderMoodEntries();
    }
  });

  // A tap anywhere else lets go of an armed entry
  document.addEventListener('click', (e) => {
    if (tracker.mood.armed && !e.target.closest('.mood-entry')) {
      tracker.mood.armed = null;
      renderMoodEntries();
    }
  });
}

/* ----- Clients ----- */

// The stats under the grids; a third ("became clients") goes here later
const OUTREACH_STATS = [
  { label: ['outreaches', 'out of plan'], value: (s) => s.ofPlan },
  { label: ['not ignored', 'ones'], value: (s) => s.notIgnored },
];
const SQUARE_LABELS = { empty: 'empty', sent: 'sent', replied: 'replied' };
const SQUARE_CHECK_SVG =
  '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7.5 15.5 13 21 24.5 9.5" ' +
  'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function outreachMonths() {
  // Back to the earliest data, at least one month back, never ahead
  const last = Stats.monthOf(currentDay);
  let first = Stats.addMonths(last, -1);
  for (const month of Object.keys(Store.data.outreach)) {
    if (month < first) first = month;
  }
  return { first, last };
}

function renderClients() {
  const state = tracker.clients;
  const { first, last } = outreachMonths();
  if (!state.month || state.month > last) state.month = last;
  if (state.month < first) state.month = first;
  els.clientsMonthName.textContent = monthLabel(state.month).toLowerCase();
  els.clientsPrev.disabled = state.month <= first;
  els.clientsNext.disabled = state.month >= last;

  const month = Store.data.outreach[state.month] || {};
  for (const grid of els.outreachGrids) {
    const squares = month[grid.dataset.grid] || {};
    const name = grid.dataset.grid;
    grid.textContent = '';
    for (let i = 0; i < Trackers.GRID_SIZE; i += 1) {
      const sq = document.createElement('button');
      sq.type = 'button';
      sq.className = 'outreach-square';
      sq.dataset.index = i;
      const value = squares[i] || 'empty';
      sq.dataset.state = value;
      if (value === 'replied') sq.innerHTML = SQUARE_CHECK_SVG;
      sq.setAttribute('aria-label', `${name} ${i + 1}: ${SQUARE_LABELS[value] || value}`);
      grid.append(sq);
    }
  }

  const stats = Trackers.outreachStats(month);
  els.outreachStats.textContent = '';
  for (const stat of OUTREACH_STATS) {
    const box = document.createElement('p');
    box.className = 'outreach-stat';
    box.innerHTML = `<span class="outreach-stat__value">${pct(stat.value(stats))}</span>` +
      `<span class="outreach-stat__label">${stat.label.join('<br>')}</span>`;
    els.outreachStats.append(box);
  }
}

function initClients() {
  const header = document.querySelector('#projects .app__header');
  els.clientsMonth = header.querySelector('.clients-month');
  els.clientsMonthName = header.querySelector('.clients-month__name');
  els.clientsPrev = header.querySelector('.clients-month__arrow[data-step="-1"]');
  els.clientsNext = header.querySelector('.clients-month__arrow[data-step="1"]');
  els.outreachGrids = [...document.querySelectorAll('.outreach-grid')];
  els.outreachStats = document.querySelector('.outreach-stats');

  for (const btn of [els.clientsPrev, els.clientsNext]) {
    btn.addEventListener('click', () => {
      tracker.clients.month = Stats.addMonths(tracker.clients.month, Number(btn.dataset.step));
      renderClients();
    });
  }

  for (const grid of els.outreachGrids) {
    grid.addEventListener('click', (e) => {
      const sq = e.target.closest('.outreach-square');
      if (!sq) return;
      const month = tracker.clients.month;
      Store.setSquare(month, grid.dataset.grid, Number(sq.dataset.index), Trackers.nextState(sq.dataset.state));
      renderClients();
    });
  }
}

function initTrackers() {
  initSleep();
  initMood();
  initClients();
}

/* ---------- Tabs at the top of a screen ----------
   To do list: To Do List · Trackers · Must-Be. Projects: Personal · Work.
   Each screen remembers its last tab on this device (Store.data.ui). */

const PAGE_TABS = {
  todo: { key: 'todoTab', names: ['todo', 'trackers', 'must'] },
  projects: { key: 'projectsTab', names: ['personal', 'work'] },
};

function showPageTab(screenId, name, { render = true } = {}) {
  const { key, names } = PAGE_TABS[screenId];
  if (!names.includes(name)) name = names[0];
  const screen = document.getElementById(screenId);
  if (Store.data.ui[key] !== name) {
    Store.data.ui[key] = name;
    Store.save();
  }
  for (const tab of screen.querySelectorAll('.page-tab')) {
    const active = tab.dataset.panel === name;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  for (const panel of screen.querySelectorAll('.page-panel')) {
    panel.hidden = panel.dataset.panel !== name;
  }
  if (screenId === 'projects') els.clientsMonth.hidden = name !== 'work';
  // The sleep chart is measured from its width, which is 0 while hidden:
  // lay it out again now (and scroll it, if that was skipped)
  if (name === 'trackers' && render) renderSleep({ scroll: !!tracker.sleep.scrollPending });
}

function initPageTabs() {
  for (const [screenId, { key }] of Object.entries(PAGE_TABS)) {
    const screen = document.getElementById(screenId);
    screen.querySelector('.page-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.page-tab');
      if (!tab || tab.classList.contains('is-active')) return;
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      showPageTab(screenId, tab.dataset.panel);
      screen.scrollTop = 0;
    });
    showPageTab(screenId, Store.data.ui[key], { render: false }); // renderAll follows
  }
}

/* ---------- Tabs ---------- */

function showScreen(name) {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  for (const screen of document.querySelectorAll('.screen')) {
    screen.classList.toggle('is-active', screen.id === name);
  }
  for (const tab of document.querySelectorAll('.tab')) {
    const active = tab.dataset.screen === name;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-pressed', String(active));
  }
}

function initTabs() {
  document.querySelector('.tabbar').addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (tab) showScreen(tab.dataset.screen);
  });
}

/* ---------- Login & sync ----------
   One-time login (no sign-up: the account is made in Supabase). The
   session is kept, so the phone stays logged in; the login screen only
   comes back if Supabase rejects the session. */

function refreshHabits() {
  HABITS = Store.data.habits
    .filter((h) => !h.archived)
    .sort((a, b) => a.position - b.position);
}

function showLogin(show) {
  els.login.hidden = !show;
  if (show) els.loginError.textContent = '';
}

function initLogin() {
  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = els.loginForm.email.value.trim();
    const password = els.loginForm.password.value;
    const button = els.loginForm.querySelector('button');
    button.disabled = true;
    els.loginError.textContent = '';
    try {
      await Auth.signIn(email, password);
      els.loginForm.password.value = '';
      document.activeElement.blur();
      showLogin(false);
      Sync.schedule(); // first login uploads the local data
    } catch (err) {
      els.loginError.textContent = navigator.onLine && err.status
        ? 'Wrong email or password'
        : 'No connection. Try again when online.';
    } finally {
      button.disabled = false;
    }
  });
}

// Pulled changes: re-render, but not under an open editor
function onRemoteChange() {
  const editing = document.activeElement && document.activeElement.matches('input, select');
  const pressing = Drag.active || document.querySelector('.is-held');
  if (editing || pressing || !els.login.hidden || !sheet.el.hidden || document.querySelector('.date-pop')) {
    setTimeout(onRemoteChange, 1000);
    return;
  }
  refreshHabits();
  renderToday();
  renderWeek();
  renderStats();
  renderTodos();
  renderProjects();
  renderTrackers();
}

/* ---------- Day change ---------- */

let midnightTimer = null;

function renderAll() {
  currentDay = todayKey();
  statsMonth = null; // back to the current month
  for (const state of Object.values(tracker)) {
    state.month = null;
    state.pick = null;
  }
  tracker.sleep.draft = null;
  renderToday();
  renderWeek();
  renderStats();
  renderTodos();
  renderProjects();
  renderTrackers({ scroll: true });
}

function checkDay() {
  if (todayKey() !== currentDay) renderAll();
  else if (sleepSlot() !== tracker.sleep.slot) renderSleep();
  scheduleMidnight();
}

function scheduleMidnight() {
  clearTimeout(midnightTimer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  midnightTimer = setTimeout(checkDay, next - now);
}

function initDayWatch() {
  scheduleMidnight();
  // Timers are unreliable while iOS has the app suspended, so re-check often
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkDay();
  });
  window.addEventListener('pageshow', checkDay);
  window.addEventListener('focus', checkDay);
  setInterval(checkDay, 60 * 1000);
}

/* ---------- Service worker ---------- */

// iOS only looks for a new version when the app is launched, so also ask
// whenever it comes back to the foreground. Once a new version has taken
// over, reload into it: right away, or when nothing is being typed.
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller; // not on the very first visit
  let reloadPending = false;
  const reloadWhenIdle = () => {
    if (!reloadPending) return;
    const typing = document.activeElement && document.activeElement.matches('input, textarea, select');
    if (typing || !document.querySelector('.sheet[hidden]') || Drag.active) return;
    reloadPending = false;
    location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    reloadPending = true;
    reloadWhenIdle();
  });
  document.addEventListener('focusout', () => setTimeout(reloadWhenIdle, 300));
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        reg.update().catch(() => { /* offline */ });
        reloadWhenIdle();
      });
    }).catch(() => { /* offline support unavailable */ });
  });
}

/* ---------- Boot ---------- */

Store.load();
refreshHabits();
Auth.load();
Sync.onChange = onRemoteChange;
Sync.onSignedOut = () => showLogin(true);
initWelcome();
initLogin();
showLogin(!Auth.session);
initGrid();
initStats();
initTodos();
initProjects();
initTrackers();
initPageTabs();
initTabs();
renderAll();
initDayWatch();
Sync.init();
Sync.schedule();
registerServiceWorker();
