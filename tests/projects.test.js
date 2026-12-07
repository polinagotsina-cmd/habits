'use strict';

// Run with: node --test tests/projects.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../projects.js');

const MON = '2026-12-07'; // a Monday (Wed 9 Dec, as in the mockup)

test('weekday and week', () => {
  assert.equal(P.weekday(MON), 'mon');
  assert.equal(P.weekday('2026-12-09'), 'wed');
  assert.deepEqual(P.weekOf('2026-12-13'), P.weekOf(MON)); // Sunday is the week's last day
  assert.equal(P.weekOf('2026-12-10')[0], MON);
  assert.equal(P.weekOf(MON)[6], '2026-12-13');
});

test('one-off dates', () => {
  assert.deepEqual(P.parseSpec('today', MON), { due: MON });
  assert.deepEqual(P.parseSpec('Tomorrow', MON), { due: '2026-12-08' });
  assert.deepEqual(P.parseSpec('wed', MON), { due: '2026-12-09' });
  assert.deepEqual(P.parseSpec('sunday', MON), { due: '2026-12-13' });
  assert.deepEqual(P.parseSpec('mon', MON), { due: '2026-12-14' }); // the next Monday, not today
  assert.deepEqual(P.parseSpec('9.12', MON), { due: '2026-12-09' });
  assert.deepEqual(P.parseSpec('9/12', MON), { due: '2026-12-09' });
  assert.deepEqual(P.parseSpec('9 dec', MON), { due: '2026-12-09' });
  assert.deepEqual(P.parseSpec('9 December', MON), { due: '2026-12-09' });
  assert.deepEqual(P.parseSpec('dec 9', MON), { due: '2026-12-09' });
  // Already past this year: next year
  assert.deepEqual(P.parseSpec('3.12', MON), { due: '2027-12-03' });
  assert.deepEqual(P.parseSpec('5 jan', MON), { due: '2027-01-05' });
  // Explicit year
  assert.deepEqual(P.parseSpec('3.12.2026', MON), { due: '2026-12-03' });
  assert.deepEqual(P.parseSpec('9 dec 2027', MON), { due: '2027-12-09' });
  // Not dates
  assert.equal(P.parseSpec('31.02', MON), null);
  assert.equal(P.parseSpec('home', MON), null);
  assert.equal(P.parseSpec('9 ma', MON), null);
  assert.equal(P.parseSpec('', MON), null);
});

test('repeats', () => {
  assert.deepEqual(P.parseSpec('daily', MON), { repeat: 'daily' });
  assert.deepEqual(P.parseSpec('everyday', MON), { repeat: 'daily' });
  assert.deepEqual(P.parseSpec('every day', MON), { repeat: 'daily' });
  assert.deepEqual(P.parseSpec('mon fri', MON), { repeat: 'mon,fri' });
  assert.deepEqual(P.parseSpec('fri mon', MON), { repeat: 'mon,fri' });
  assert.deepEqual(P.parseSpec('mon wed fri', MON), { repeat: 'mon,wed,fri' });
  assert.deepEqual(P.parseSpec('mon/fri', MON), { repeat: 'mon,fri' });
  assert.deepEqual(P.parseSpec('every mon', MON), { repeat: 'mon' });
  assert.deepEqual(P.parseSpec('weekdays', MON), { repeat: 'mon,tue,wed,thu,fri' });
  assert.deepEqual(P.parseSpec('mon tue wed thu fri sat sun', MON), { repeat: 'daily' });
});

test('splitDate takes the date off the end of a task', () => {
  assert.deepEqual(P.splitDate('Health @today', MON), { text: 'Health', due: MON, repeat: null, spec: 'today' });
  assert.deepEqual(P.splitDate('Task 2: opinion essay @9 dec', MON),
    { text: 'Task 2: opinion essay', due: '2026-12-09', repeat: null, spec: '9 dec' });
  assert.deepEqual(P.splitDate('Training practice @mon fri', MON),
    { text: 'Training practice', due: null, repeat: 'mon,fri', spec: 'mon fri' });
  // Not a date: left as typed
  assert.deepEqual(P.splitDate('Email me@home', MON), { text: 'Email me@home', due: null, repeat: null, spec: null });
  assert.deepEqual(P.splitDate('Meet @ the cafe', MON), { text: 'Meet @ the cafe', due: null, repeat: null, spec: null });
});

test('dateSource parses back to the same date', () => {
  for (const spec of ['today', 'tomorrow', 'wed', '9 dec', '3.12', 'daily', 'mon fri', '5 jan']) {
    const { due, repeat } = P.parseSpec(spec, MON);
    const source = P.dateSource({ due, repeat }, MON);
    const back = P.parseSpec(source.slice(1), MON);
    assert.deepEqual({ due: back.due || null, repeat: back.repeat || null }, { due: due || null, repeat: repeat || null }, spec);
  }
  assert.equal(P.dateSource({ due: '2026-12-09' }, MON), '@9 dec');
  assert.equal(P.dateSource({ due: '2027-01-05' }, MON), '@5 jan 2027');
  assert.equal(P.dateSource({ repeat: 'mon,fri' }, MON), '@mon fri');
  assert.equal(P.dateSource({}, MON), '');
});

test('chip labels', () => {
  assert.equal(P.chipLabel({ due: MON }, MON), 'Today');
  assert.equal(P.chipLabel({ due: '2026-12-09' }, MON), 'Wed, 9 Dec');
  assert.equal(P.chipLabel({ due: '2027-01-05' }, MON), 'Tue, 5 Jan 2027');
  assert.equal(P.chipLabel({ repeat: 'daily' }, MON), 'Everyday');
  assert.equal(P.chipLabel({ repeat: 'mon,fri' }, MON), 'Every Mon/Fri');
  assert.equal(P.chipLabel({}, MON), null);
  assert.equal(P.formatDate('2026-12-07'), 'Mon, 7 Dec');
});

test('routine week: done / scheduled, Mon..Sun', () => {
  // "@mon fri": done Monday = 50%, Friday too = 100%
  assert.deepEqual(P.routineWeek('mon,fri', { [MON]: 't' }, '2026-12-09'), { done: 1, scheduled: 2 });
  assert.deepEqual(P.routineWeek('mon,fri', { [MON]: 't', '2026-12-11': 't' }, '2026-12-13'), { done: 2, scheduled: 2 });
  // Daily: done days / 7
  assert.deepEqual(P.routineWeek('daily', { [MON]: 't', '2026-12-08': 't' }, '2026-12-08'), { done: 2, scheduled: 7 });
  // Resets on Monday: last week's checks don't count
  assert.deepEqual(P.routineWeek('daily', { '2026-12-06': 't' }, MON), { done: 0, scheduled: 7 });
  // Done on an unscheduled day still counts, never above 100%
  assert.deepEqual(P.routineWeek('mon', { '2026-12-08': 't', '2026-12-09': 't' }, MON), { done: 1, scheduled: 1 });
});

// The mockup's IELTS project
const blocks = [
  { id: 'h1', type: 'text', weight: 'regular', text: 'Vocabulary' },
  { id: 'a', type: 'task', text: 'Environment', doneOn: '2026-12-01' },
  { id: 'b', type: 'task', text: 'Technology', doneOn: '2026-12-02' },
  { id: 'c', type: 'task', text: 'Education', due: MON, doneOn: MON },
  { id: 'd', type: 'task', text: 'Health', due: MON },
  { id: 'e', type: 'task', text: 'Work & careers', due: '2026-12-09' },
  { id: 'f', type: 'task', text: 'Travel & tourism' },
  { id: 'r1', type: 'task', text: 'Watch smth in English', repeat: 'daily' },
  { id: 'h2', type: 'text', weight: 'regular', text: 'Writing' },
  { id: 'g', type: 'task', text: 'Task 1: line graph', doneOn: '2026-12-03' },
  { id: 'h', type: 'task', text: 'Task 1: bar chart' },
  { id: 'i', type: 'task', text: 'Task 2: opinion essay', due: '2026-12-09' },
  { id: 'j', type: 'task', text: 'Task 2: problem & solution' },
  { id: 'r2', type: 'task', text: 'Training practice', repeat: 'mon,fri' },
  { id: 't', type: 'text', weight: 'thin', text: 'Check essays with Claude' },
];

test('project stats: sections, routines, in general', () => {
  const checks = {
    r1: { '2026-12-07': 'x', '2026-12-08': 'x', '2026-12-09': 'x' },
    r2: { '2026-12-07': 'x' },
  };
  const s = P.stats(blocks, (id) => checks[id], '2026-12-09');
  assert.equal(s.sections.h1.pct, 0.5); // 3 of 6, routines left out
  assert.equal(s.sections.h2.pct, 0.25); // 1 of 4
  assert.deepEqual(s.routines.map((r) => [r.id, r.done, r.scheduled]), [['r1', 3, 7], ['r2', 1, 2]]);
  assert.equal(s.general, 4 / 9); // all routines together
  assert.equal(s.plan, 4 / 10);
  assert.equal(s.finished, false);
});

test('project without routines: in general is the plan; finished when all done', () => {
  const plan = [{ id: 'a', type: 'task', text: 'A', doneOn: MON }, { id: 'b', type: 'task', text: 'B' }];
  assert.equal(P.stats(plan, () => null, MON).general, 0.5);
  assert.equal(P.stats(plan, () => null, MON).finished, false);
  plan[1].doneOn = MON;
  assert.equal(P.stats(plan, () => null, MON).finished, true);
  assert.equal(P.stats([], () => null, MON).finished, false);
  assert.equal(P.stats([], () => null, MON).general, 0);
});

test('sections of blocks', () => {
  const s = P.sectionsOf(blocks);
  assert.equal(s.a, 'Vocabulary');
  assert.equal(s.r1, 'Vocabulary');
  assert.equal(s.j, 'Writing');
  assert.equal(P.sectionsOf([{ id: 'x', type: 'task', text: 'X' }]).x, null);
});

test('deadline label', () => {
  assert.deepEqual(P.deadlineLabel('2027-01-02', MON), { text: '26 days left', overdue: false });
  assert.deepEqual(P.deadlineLabel('2026-12-08', MON), { text: '1 day left', overdue: false });
  assert.deepEqual(P.deadlineLabel(MON, MON), { text: 'Today', overdue: false });
  assert.deepEqual(P.deadlineLabel('2026-12-06', MON), { text: 'overdue', overdue: true });
  assert.equal(P.deadlineLabel(null, MON), null);
});

test('tasks for a day, overdue, and the next ones', () => {
  const checks = { r1: { [MON]: 'x' } };
  const today = P.tasksFor(blocks, (id) => checks[id], MON);
  assert.deepEqual(today.map((t) => [t.block.id, t.done]), [['c', true], ['d', false], ['r1', true], ['r2', false]]);
  // On Tuesday, Health (Monday, not done) is overdue; Education was done
  const tue = P.tasksFor(blocks, () => null, '2026-12-08', { withOverdue: true });
  assert.deepEqual(tue.map((t) => [t.block.id, t.overdue]), [['d', true], ['r1', false]]);
  // Checked on a later day: still listed that day, done
  const late = blocks.map((b) => (b.id === 'd' ? { ...b, doneOn: '2026-12-08' } : b));
  assert.deepEqual(P.tasksFor(late, () => null, '2026-12-08', { withOverdue: true }).map((t) => [t.block.id, t.done]),
    [['d', true], ['r1', false]]);
  assert.equal(P.tasksFor(late, () => null, '2026-12-09', { withOverdue: true }).some((t) => t.block.id === 'd'), false);
  // Nothing today: the nearest later date
  const next = P.nextTasks(blocks, MON);
  assert.equal(next.due, '2026-12-09');
  assert.deepEqual(next.blocks.map((b) => b.id), ['e', 'i']);
  assert.equal(P.nextTasks(blocks, '2026-12-10'), null);
});
