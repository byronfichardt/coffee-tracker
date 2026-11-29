import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestNext } from '../public/suggest.js';

let day = 0;
/** brew(grind, time, rating, overrides) - logged one day after the previous one. */
function brew(grind, time, rating, extra = {}) {
  day += 1;
  return {
    dose: 18, yield: 36, grind: String(grind), time, rating,
    brewedAt: `2026-11-${String(day).padStart(2, '0')}T07:00:00.000Z`,
    ...extra,
  };
}
test.beforeEach(() => { day = 0; });

test('needs two rated brews', () => {
  assert.equal(suggestNext([]), null);
  assert.equal(suggestNext([brew(12, 24, 6)]), null);
  assert.equal(suggestNext([brew(12, 24, 6), brew(11, 28, null)]), null);
});

test('keeps going past the best grind when only one side has been tried', () => {
  const s = suggestNext([brew(12, 22, 5), brew(11, 26, 7)]);
  assert.equal(s.changed, 'grind');
  assert.equal(s.recipe.grind, '10');
  assert.deepEqual([s.recipe.dose, s.recipe.yield], [18, 36]);
  assert.match(s.headline, /finer: 11 → 10/);
  assert.match(s.reason, /against 5 at 12/);

  const up = suggestNext([brew(10, 38, 4), brew(11, 33, 7)]);
  assert.equal(up.recipe.grind, '12');
  assert.match(up.headline, /coarser: 11 → 12/);
});

test('turns back when going further rated worse, and tries the gap', () => {
  // 10 was worse than 12, so the best is bracketed; 11 is the untested setting.
  const s = suggestNext([brew(14, 20, 5), brew(12, 27, 8), brew(10, 36, 6)]);
  assert.equal(s.recipe.grind, '11');
  assert.match(s.reason, /between it and 10/);
});

test('uses the average for a grind setting, not one lucky shot', () => {
  const s = suggestNext([brew(12, 25, 9), brew(12, 25, 4), brew(11, 29, 8)]);
  assert.equal(s.base.grind, '11');
  assert.equal(s.recipe.grind, '10');
});

test('learns which way the grinder numbers run from the shot times', () => {
  // On this grinder a higher number is finer: 6 ran slower than 5.
  const s = suggestNext([brew(5, 20, 5), brew(6, 27, 8)]);
  assert.equal(s.recipe.grind, '7');
  assert.match(s.headline, /finer: 6 → 7/);
});

test('steps in the smallest increment the grinder has been set to', () => {
  const s = suggestNext([brew('2.5', 22, 5), brew('2', 27, 7)]);
  assert.equal(s.recipe.grind, '1.5');
});

test('with one grind setting, a fast or slow shot decides the direction', () => {
  const fast = suggestNext([brew(12, 17, 5), brew(12, 18, 6)]);
  assert.equal(fast.recipe.grind, '11');
  assert.match(fast.reason, /fast for espresso/);
  assert.match(fast.reason, /assumes lower numbers are finer/);

  const slow = suggestNext([brew(12, 41, 5), brew(12, 40, 6)]);
  assert.equal(slow.recipe.grind, '13');

  const named = suggestNext([brew('3B', 17, 5), brew('3B', 18, 6)]);
  assert.equal(named.recipe.grind, '3B');
  assert.match(named.headline, /a little finer than 3B/);
});

test('tunes the yield once the grind is settled', () => {
  const settled = [brew(13, 22, 5), brew(12, 27, 8), brew(11, 33, 6)];
  const first = suggestNext(settled);
  assert.equal(first.changed, 'yield');
  assert.equal(first.recipe.grind, '12');
  assert.equal(first.recipe.yield, 38);
  assert.match(first.reason, /grind is settled/);

  // The longer shot rated higher, so go longer again.
  const second = suggestNext([...settled, brew(12, 29, 9, { yield: 38 })]);
  assert.equal(second.recipe.yield, 40);
  assert.match(second.reason, /against 8 at 36 g/);

  // 40 g was worse: both sides of 38 g are now tried, so it is dialled in.
  const done = suggestNext([...settled, brew(12, 29, 9, { yield: 38 }), brew(12, 31, 7, { yield: 40 })]);
  assert.equal(done.kind, 'repeat');
  assert.equal(done.changed, null);
  assert.deepEqual(done.recipe, { dose: 18, grind: '12', yield: 38 });
  assert.match(done.reason, /dialled in/);
});

test('with a good shot time and one grind setting, tries the yield then the grind', () => {
  const same = [brew(12, 27, 6), brew(12, 28, 7)];
  assert.equal(suggestNext(same).changed, 'yield');

  const noYield = same.map((b) => ({ ...b, yield: null }));
  const s = suggestNext(noYield);
  assert.equal(s.changed, 'grind');
  assert.equal(s.recipe.yield, null);
  assert.match(s.reason, /only tried one grind setting/);
});
