'use strict';

/* ==========================================================================
   Jade! — project math (Projects > Personal / Work)
   Pure functions, so tests/projects.test.js can run them in Node. Dates are
   "YYYY-MM-DD" (local calendar days).

   A project's blocks are, in position order:
     a section heading  { type: 'text', weight: 'regular', text }
     a plain line       { type: 'text', weight: 'thin', text }
     a task             { type: 'task', text, due, repeat, doneOn }
   A task with a repeat rule is a ROUTINE; one without is a one-off task
   (with or without a date). repeat is 'daily' or weekdays such as
   'mon,fri' (always in Mon..Sun order). Routine completions are kept per
   day: checks = { 'YYYY-MM-DD': doneAt }.

   Typed dates ("@" at the end of a task line):
     @today  @tomorrow  @mon … @sun (the next such day, never today)
     @9.12  @9/12  @9 dec  @dec 9  (this year; next year if already past)
     @9.12.2027  @9 dec 2027
     @daily  @everyday  @weekdays  @weekends
     @mon fri  @mon wed fri  @every mon   -> a routine on those days
   ========================================================================== */

const Projects = (() => {
  const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const WEEK_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const DAY_WORDS = {
    sun: 'sun', sunday: 'sun',
    mon: 'mon', monday: 'mon',
    tue: 'tue', tues: 'tue', tuesday: 'tue',
    wed: 'wed', weds: 'wed', wednesday: 'wed',
    thu: 'thu', thur: 'thu', thurs: 'thu', thursday: 'thu',
    fri: 'fri', friday: 'fri',
    sat: 'sat', saturday: 'sat',
  };
  const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const title = (s) => s[0].toUpperCase() + s.slice(1);

  /* ----- Days ----- */

  const pad = (n) => String(n).padStart(2, '0');
  const keyOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

  function parts(key) {
    const [y, m, d] = key.split('-').map(Number);
    return { y, m, d };
  }

  function addDays(key, n) {
    const { y, m, d } = parts(key);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }

  // 'mon'..'sun'
  function weekday(key) {
    const { y, m, d } = parts(key);
    return DAY_KEYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  }

  const dayNumber = (key) => Date.parse(`${key}T00:00:00Z`) / 86400000;
  const daysBetween = (from, to) => Math.round(dayNumber(to) - dayNumber(from));

  // Monday..Sunday of the week holding `key`
  function weekOf(key) {
    const monday = addDays(key, -WEEK_ORDER.indexOf(weekday(key)));
    return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  }

  function validDate(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const key = keyOf(y, m, d);
    return addDays(key, 0) === key ? key : null; // 31.02 rolls over: rejected
  }

  /* ----- "@" dates ----- */

  const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
    'september', 'october', 'november', 'december'];

  // "dec", "december", "sept" -> 12, 12, 9; 0 if not a month
  function monthNumber(word) {
    if (word.length < 3) return 0;
    return MONTH_NAMES.findIndex((full) => full.startsWith(word)) + 1;
  }

  // A day and month without a year: this year, or next year once it's past
  function upcoming(today, m, d, year) {
    const { y } = parts(today);
    if (year) return validDate(year < 100 ? 2000 + year : year, m, d);
    const key = validDate(y, m, d);
    if (key && key >= today) return key;
    return validDate(y + 1, m, d);
  }

  // The text after "@": { due } or { repeat }, or null when it isn't a date
  function parseSpec(spec, today) {
    let s = spec.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!s) return null;
    if (s === 'today' || s === 'tod') return { due: today };
    if (s === 'tomorrow' || s === 'tmrw' || s === 'tmr') return { due: addDays(today, 1) };
    if (['daily', 'everyday', 'every day', 'each day'].includes(s)) return { repeat: 'daily' };
    if (s === 'weekdays' || s === 'every weekday') return { repeat: 'mon,tue,wed,thu,fri' };
    if (s === 'weekends' || s === 'every weekend') return { repeat: 'sat,sun' };

    let every = false;
    if (s.startsWith('every ')) {
      every = true;
      s = s.slice(6);
    }
    const words = s.split(/[\s,/+&]+/).filter((w) => w && w !== 'and');
    if (words.length && words.every((w) => DAY_WORDS[w.replace(/\.$/, '')])) {
      const days = new Set(words.map((w) => DAY_WORDS[w.replace(/\.$/, '')]));
      if (days.size === 1 && !every) {
        // The next such day, a week ahead if it's today
        const target = [...days][0];
        for (let i = 1; i <= 7; i++) {
          const key = addDays(today, i);
          if (weekday(key) === target) return { due: key };
        }
      }
      return { repeat: repeatOf(days) };
    }
    if (every) return null;

    let m = s.match(/^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2}|\d{4}))?$/);
    if (m) {
      const due = upcoming(today, Number(m[2]), Number(m[1]), m[3] && Number(m[3]));
      return due ? { due } : null;
    }
    m = s.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?: (\d{4}))?$/) ||
      s.match(/^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/);
    if (m) {
      const [day, word] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
      const month = monthNumber(word);
      if (!month) return null;
      const due = upcoming(today, month, Number(day), m[3] && Number(m[3]));
      return due ? { due } : null;
    }
    return null;
  }

  // A set of 'mon'.. -> 'daily' or 'mon,fri'
  function repeatOf(days) {
    const list = WEEK_ORDER.filter((d) => days.has(d));
    return list.length === 7 ? 'daily' : list.join(',');
  }

  const repeatDays = (repeat) => (repeat === 'daily' ? WEEK_ORDER : repeat.split(','));

  // A task line's text with its "@…" date taken off the end:
  // { text, due, repeat, spec } (spec = what was typed after "@", or null)
  function splitDate(text, today) {
    const m = text.match(/(^|\s)@([^@]*)$/);
    if (m) {
      const parsed = parseSpec(m[2], today);
      if (parsed) {
        return {
          text: text.slice(0, m.index).trim(),
          due: parsed.due || null,
          repeat: parsed.repeat || null,
          spec: m[2].trim(),
        };
      }
    }
    return { text: text.trim(), due: null, repeat: null, spec: null };
  }

  // The "@…" a task is edited with; parses back to the same date
  function dateSource(task, today) {
    if (task.repeat) return task.repeat === 'daily' ? '@daily' : `@${task.repeat.replace(/,/g, ' ')}`;
    if (!task.due) return '';
    if (task.due === today) return '@today';
    const { y, m, d } = parts(task.due);
    return `@${d} ${MONTH_KEYS[m - 1]}${y !== parts(today).y ? ` ${y}` : ''}`;
  }

  // "Wed, 9 Dec" (and the year when it isn't this year's)
  function formatDate(key, today) {
    const { y, m, d } = parts(key);
    const year = today && y !== parts(today).y ? ` ${y}` : '';
    return `${title(weekday(key))}, ${d} ${title(MONTH_KEYS[m - 1])}${year}`;
  }

  // The chip after a task: "Today", "Wed, 9 Dec", "Everyday", "Every Mon/Fri"
  function chipLabel(task, today) {
    if (task.repeat) {
      if (task.repeat === 'daily') return 'Everyday';
      return `Every ${repeatDays(task.repeat).map(title).join('/')}`;
    }
    if (!task.due) return null;
    return task.due === today ? 'Today' : formatDate(task.due, today);
  }

  const isScheduled = (repeat, key) => !!repeat && repeatDays(repeat).includes(weekday(key));

  /* ----- Progress ----- */

  // A routine this week (Mon..Sun): times scheduled, and times done (days
  // checked this week, on any day, but never more than scheduled)
  function routineWeek(repeat, checks, today) {
    const week = weekOf(today);
    const scheduled = week.filter((k) => isScheduled(repeat, k)).length;
    const doneDays = week.filter((k) => checks && checks[k]).length;
    return { done: Math.min(doneDays, scheduled), scheduled };
  }

  const ratio = (n, of) => (of ? n / of : 0);
  const isHeading = (b) => b.type === 'text' && b.weight === 'regular';

  // Everything shown as a percentage, for blocks in position order and
  // checksOf(blockId) -> that routine's checks.
  //   sections: { headingId: { done, total, pct } } (one-off tasks only)
  //   routines: [{ id, text, done, scheduled, pct }]
  //   plan:     done one-off tasks / all one-off tasks
  //   general:  all routines together this week (done / scheduled);
  //             the plan when there are no routines
  //   finished: has one-off tasks, all done, and no routines
  function stats(blocks, checksOf, today) {
    const sections = {};
    const routines = [];
    let section = null;
    let total = 0;
    let done = 0;
    for (const b of blocks) {
      if (isHeading(b)) {
        section = sections[b.id] = { done: 0, total: 0, pct: 0 };
        continue;
      }
      if (b.type !== 'task') continue;
      if (b.repeat) {
        const week = routineWeek(b.repeat, checksOf(b.id), today);
        routines.push({ id: b.id, text: b.text, ...week, pct: ratio(week.done, week.scheduled) });
        continue;
      }
      total += 1;
      if (b.doneOn) done += 1;
      if (section) {
        section.total += 1;
        if (b.doneOn) section.done += 1;
      }
    }
    for (const s of Object.values(sections)) s.pct = ratio(s.done, s.total);
    const plan = ratio(done, total);
    const sum = (key) => routines.reduce((n, r) => n + r[key], 0);
    return {
      sections,
      routines,
      plan,
      planDone: done,
      planTotal: total,
      general: routines.length ? ratio(sum('done'), sum('scheduled')) : plan,
      finished: !routines.length && total > 0 && done === total,
    };
  }

  // The heading each block sits under (its section): { blockId: text | null }
  function sectionsOf(blocks) {
    const out = {};
    let current = null;
    for (const b of blocks) {
      if (isHeading(b)) current = b.text;
      else out[b.id] = current;
    }
    return out;
  }

  // "26 days left", "Today", "overdue"; null without a deadline
  function deadlineLabel(deadline, today) {
    if (!deadline) return null;
    const n = daysBetween(today, deadline);
    if (n < 0) return { text: 'overdue', overdue: true };
    if (n === 0) return { text: 'Today', overdue: false };
    return { text: `${n} day${n === 1 ? '' : 's'} left`, overdue: false };
  }

  // A project's tasks for day `today`, in position order:
  //   { block, routine, done, overdue }
  // - one-off tasks dated today;
  // - one-off tasks dated earlier and not done (or done today), with
  //   overdue: true, if withOverdue;
  // - routines scheduled today (done = checked today).
  function tasksFor(blocks, checksOf, today, { withOverdue = false } = {}) {
    const out = [];
    for (const b of blocks) {
      if (b.type !== 'task') continue;
      if (b.repeat) {
        if (isScheduled(b.repeat, today)) {
          const checks = checksOf(b.id);
          out.push({ block: b, routine: true, done: !!(checks && checks[today]), overdue: false });
        }
      } else if (b.due === today) {
        out.push({ block: b, routine: false, done: !!b.doneOn, overdue: false });
      } else if (withOverdue && b.due && b.due < today && (!b.doneOn || b.doneOn === today)) {
        out.push({ block: b, routine: false, done: !!b.doneOn, overdue: true });
      }
    }
    return out;
  }

  // Nothing due today: the open one-off tasks on the nearest later date
  function nextTasks(blocks, today) {
    const open = blocks.filter((b) => b.type === 'task' && !b.repeat && b.due && b.due > today && !b.doneOn);
    if (!open.length) return null;
    const due = open.reduce((min, b) => (b.due < min ? b.due : min), open[0].due);
    return { due, blocks: open.filter((b) => b.due === due) };
  }

  return {
    WEEK_ORDER, addDays, weekday, weekOf, daysBetween,
    parseSpec, splitDate, dateSource, formatDate, chipLabel, repeatDays, isScheduled,
    routineWeek, stats, sectionsOf, deadlineLabel, tasksFor, nextTasks, isHeading,
  };
})();

if (typeof module !== 'undefined') module.exports = Projects;
