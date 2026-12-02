import test from 'node:test';
import assert from 'node:assert/strict';
import { daysBetween, daysOffRoast, sortCoffees, previousCoffees } from '../public/coffees.js';

/** A local time on a given day, as the ISO string a brew stores. */
const at = (ymd, time = '08:30') => new Date(`${ymd}T${time}:00`).toISOString();

test('days off roast count calendar days from the roast date to the brew', () => {
  assert.equal(daysOffRoast('2026-11-01', at('2026-11-01')), 0);
  assert.equal(daysOffRoast('2026-11-01', at('2026-11-10')), 9);
  // The time of day does not matter, only the date.
  assert.equal(daysOffRoast('2026-11-01', at('2026-11-02', '00:05')), 1);
  assert.equal(daysOffRoast('2026-11-01', at('2026-11-02', '23:55')), 1);
  // Across a month end and a clock change.
  assert.equal(daysOffRoast('2026-10-20', at('2026-11-03')), 14);
  assert.equal(daysOffRoast('2026-12-28', at('2027-01-04')), 7);
});

test('days off roast are left out when they cannot be worked out', () => {
  assert.equal(daysOffRoast('', at('2026-11-10')), null);
  assert.equal(daysOffRoast(undefined, at('2026-11-10')), null);
  assert.equal(daysOffRoast('last week', at('2026-11-10')), null);
  assert.equal(daysOffRoast('2026-11-01', 'not a date'), null);
  // A brew dated before the roast date is a typo somewhere, not "day -3".
  assert.equal(daysOffRoast('2026-11-10', at('2026-11-07')), null);
});

test('daysBetween is signed', () => {
  assert.equal(daysBetween(at('2026-11-10'), at('2026-11-07')), -3);
});

test('finished coffees sort below the ones in use, each group newest first', () => {
  const coffees = [
    { id: 'old', used: '2026-10-01' },
    { id: 'done-recent', used: '2026-11-30', finished: true },
    { id: 'new', used: '2026-11-20' },
    { id: 'done-old', used: '2026-09-01', finished: true },
  ];
  const sorted = sortCoffees(coffees, (c) => c.used);
  assert.deepEqual(sorted.map((c) => c.id), ['new', 'old', 'done-recent', 'done-old']);
  assert.equal(coffees[0].id, 'old'); // the list passed in is left alone
});

test('previous coffees list each coffee once, as its newest bag', () => {
  const picks = previousCoffees([
    { id: 'a1', name: 'La Esperanza', roaster: 'Friedhats', createdAt: '2026-08-01' },
    { id: 'b1', name: 'Halo', roaster: 'Dak', createdAt: '2026-09-01' },
    { id: 'a2', name: ' la esperanza ', roaster: 'FRIEDHATS', createdAt: '2026-10-01' },
    { id: 'c1', name: 'La Esperanza', roaster: 'Manhattan', createdAt: '2026-07-01' },
  ]);
  assert.deepEqual(picks.map((c) => c.id), ['a2', 'b1', 'c1']);
});
