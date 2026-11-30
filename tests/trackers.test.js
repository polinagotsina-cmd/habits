'use strict';

// Run with: node --test tests/trackers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../trackers.js');

test('duration crosses midnight', () => {
  assert.equal(T.duration('23:15', '07:30'), 8 * 60 + 15);
  assert.equal(T.duration('00:40', '08:10'), 7 * 60 + 30);
  assert.equal(T.duration('04:00', '17:00'), 13 * 60);
  assert.equal(T.duration('07:00', '07:00'), 0);
});

test('problem rejects zero and over 20h', () => {
  assert.equal(T.problem('23:00', '07:00'), null);
  assert.ok(T.problem('07:00', '07:00'));
  assert.ok(T.problem('08:00', '05:00')); // 21h
  assert.equal(T.problem('08:00', '04:00'), null); // exactly 20h
});

test('span is measured from 18:00', () => {
  assert.deepEqual(T.span('23:15', '07:30'), { start: 315, end: 810 });
  assert.deepEqual(T.span('04:00', '17:00'), { start: 600, end: 1380 });
  assert.deepEqual(T.span('18:00', '02:00'), { start: 0, end: 480 });
  // Bedtime just before 18:00 starts above the top, not past the bottom
  assert.deepEqual(T.span('17:30', '01:00'), { start: -30, end: 420 });
  // Open night: 6.5h from bedtime
  assert.deepEqual(T.span('23:15', null), { start: 315, end: 705 });
});

test('nightDay: a night belongs to the day of waking up', () => {
  assert.equal(T.nightDay('23:15', '2026-11-07', '23:15'), '2026-11-08');
  assert.equal(T.nightDay('01:30', '2026-11-08', '01:30'), '2026-11-08');
  // typed a little after the fact, across midnight
  assert.equal(T.nightDay('23:50', '2026-11-08', '00:30'), '2026-11-08');
  // typed ahead of time
  assert.equal(T.nightDay('00:30', '2026-11-07', '23:00'), '2026-11-08');
  assert.equal(T.nightDay('23:00', '2026-11-07', '13:00'), '2026-11-08');
  // last night's bedtime typed in the morning
  assert.equal(T.nightDay('23:30', '2026-11-08', '08:00'), '2026-11-08');
  // across months
  assert.equal(T.nightDay('22:00', '2026-11-30', '22:05'), '2026-12-01');
});

test('openFor counts minutes since bedtime', () => {
  assert.equal(T.openFor('2026-11-08', '23:15', '2026-11-07', '23:45'), 30);
  assert.equal(T.openFor('2026-11-08', '23:15', '2026-11-08', '07:15'), 8 * 60);
  assert.equal(T.openFor('2026-11-08', '01:30', '2026-11-09', '02:30'), 25 * 60);
  assert.ok(T.openFor('2026-11-08', '23:15', '2026-11-07', '22:00') < 0);
});

test('sortMoods: by time, untimed first', () => {
  const list = [
    { id: 'b', time: '21:30', mood: 'calm' },
    { id: 'a', time: '08:14', mood: 'anxious' },
    { id: '2026-11-07', time: null, mood: 'sad' },
  ];
  assert.deepEqual(T.sortMoods(list).map((e) => e.mood), ['sad', 'anxious', 'calm']);
});

test('formatting', () => {
  assert.equal(T.formatDuration(495), '8h 15m');
  assert.equal(T.formatDuration(480), '8h');
  assert.equal(T.formatDuration(399.6), '6h 40m');
  assert.equal(T.formatTime('07:30'), '7:30');
  assert.equal(T.formatTime('00:05'), '0:05');
  assert.equal(T.formatTime('23:15'), '23:15');
});

test('monthAverage only counts that month', () => {
  const sleep = {
    '2026-11-01': { bed: '23:00', wake: '07:00' },
    '2026-11-02': { bed: '01:00', wake: '06:00' },
    '2026-10-31': { bed: '20:00', wake: '10:00' },
    '2026-11-03': { bed: '23:00', wake: null }, // open: not counted
  };
  assert.equal(T.monthAverage(sleep, '2026-11'), 390);
  assert.equal(T.monthAverage(sleep, '2026-12'), null);
});

test('daysInMonth', () => {
  assert.equal(T.daysInMonth('2026-11'), 30);
  assert.equal(T.daysInMonth('2026-02'), 28);
  assert.equal(T.daysInMonth('2028-02'), 29);
  assert.equal(T.daysInMonth('2026-12'), 31);
});

test('clients: a tap cycles empty -> sent -> replied -> empty', () => {
  assert.equal(T.nextState('empty'), 'sent');
  assert.equal(T.nextState(undefined), 'sent');
  assert.equal(T.nextState('sent'), 'replied');
  assert.equal(T.nextState('replied'), 'empty');
});

test('clients: stats over both grids', () => {
  assert.deepEqual(T.outreachStats(undefined), { sent: 0, answered: 0, ofPlan: 0, notIgnored: 0 });
  // The mockup: offers sent, replied, sent, replied; responses replied, sent
  const month = {
    offers: { 0: 'sent', 1: 'replied', 2: 'sent', 3: 'replied' },
    responses: { 0: 'replied', 1: 'sent' },
  };
  const s = T.outreachStats(month);
  assert.equal(s.sent, 6);
  assert.equal(s.answered, 3);
  assert.equal(s.ofPlan, 6 / 60);
  assert.equal(s.notIgnored, 0.5);
  assert.equal(T.outreachStats({ offers: { 5: 'sent' } }).notIgnored, 0);
});
