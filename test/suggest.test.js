import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestNext, TASTES, tastesOf, tasteHint, grinderOf } from '../public/suggest.js';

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

test('takes the grinder direction from the settings, never from the shot times', () => {
  // 6 ran slower than 5, which looks like "higher is finer". The setting still decides.
  const brews = () => [brew(5, 20, 5), brew(6, 27, 8)];
  assert.match(suggestNext(brews()).headline, /coarser: 6 → 7/);
  assert.match(suggestNext(brews(), { higherIsCoarser: true }).headline, /coarser: 6 → 7/);
  assert.match(suggestNext(brews(), { higherIsCoarser: false }).headline, /finer: 6 → 7/);
});

test('steps by the grinder step from the settings, whatever decimals were logged', () => {
  const half = suggestNext([brew('2.5', 22, 5), brew('2', 27, 7)], { step: 0.5 });
  assert.equal(half.recipe.grind, '1.5');

  // A whole-number grinder with one decimal entry in the log still gets whole numbers.
  const whole = suggestNext([brew('15.1', 22, 5), brew('15', 27, 7)]);
  assert.equal(whole.recipe.grind, '14');
  assert.match(whole.headline, /finer: 15 → 14/);

  const bitter = suggestNext([brew(15, 27, 6), brew(15, 28, 7, { tastes: ['bitter'] })]);
  assert.match(bitter.headline, /coarser: 15 → 16/);
});

test('grinder settings fall back to higher is coarser and steps of 1', () => {
  assert.deepEqual(grinderOf(), { higherIsCoarser: true, step: 1 });
  assert.deepEqual(grinderOf({ step: 0.3, higherIsCoarser: 'no' }), { higherIsCoarser: true, step: 1 });
  assert.deepEqual(grinderOf({ step: 0.1, higherIsCoarser: false }), { higherIsCoarser: false, step: 0.1 });
});

test('with one grind setting, a fast or slow shot decides the direction', () => {
  const fast = suggestNext([brew(12, 17, 5), brew(12, 18, 6)]);
  assert.equal(fast.recipe.grind, '11');
  assert.match(fast.reason, /fast for espresso/);
  assert.doesNotMatch(fast.reason, /assumes/);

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

/* ---------- taste tags ---------- */

test('reads taste tags leniently and turns them into a hint', () => {
  assert.deepEqual(tastesOf({}), []);
  assert.deepEqual(tastesOf({ tastes: 'sour' }), []);
  assert.deepEqual(tastesOf({ tastes: ['harsh', 'nonsense', 'sour'] }), ['sour', 'harsh']);
  assert.deepEqual(TASTES, ['sour', 'bitter', 'balanced', 'weak', 'harsh']);

  assert.match(tasteHint(['sour']), /grind finer or pull a longer shot/);
  assert.match(tasteHint(['bitter']), /grind coarser or pull a shorter shot/);
  assert.match(tasteHint(['harsh']), /grind coarser/);
  assert.match(tasteHint(['weak']), /shorter shot/);
  assert.match(tasteHint(['sour', 'bitter']), /unevenly/);
  assert.equal(tasteHint(['balanced']), null);
  assert.equal(tasteHint([]), null);
});

test('with one grind setting, a sour or bitter best shot decides the direction', () => {
  // Without tags this recipe goes to the yield (see the test above).
  const sour = suggestNext([brew(12, 27, 6), brew(12, 28, 7, { tastes: ['sour'] })]);
  assert.equal(sour.changed, 'grind');
  assert.equal(sour.recipe.grind, '11');
  assert.match(sour.reason, /tasted sour, which usually means it is under-extracted/);

  const bitter = suggestNext([brew(12, 27, 6), brew(12, 28, 7, { tastes: ['bitter'] })]);
  assert.equal(bitter.recipe.grind, '13');
  assert.match(bitter.headline, /coarser: 12 → 13/);

  const harsh = suggestNext([brew('3B', 27, 6), brew('3B', 28, 7, { tastes: ['harsh'] })]);
  assert.match(harsh.headline, /a little coarser than 3B/);
  assert.match(harsh.reason, /tasted harsh/);

  // Tags on another brew at the same grind count when the best brew has none.
  const other = suggestNext([brew(12, 27, 6, { tastes: ['sour'] }), brew(12, 28, 7)]);
  assert.equal(other.recipe.grind, '11');
});

test('a sour shot that already ran slow goes to the yield, not a finer grind', () => {
  const s = suggestNext([brew(12, 36, 5), brew(12, 35, 6, { tastes: ['sour'] })]);
  assert.equal(s.changed, 'yield');
  assert.equal(s.recipe.grind, '12');
  assert.equal(s.recipe.yield, 38);
  assert.match(s.reason, /tasted sour but already took 35 s/);

  const fast = suggestNext([brew(12, 18, 5), brew(12, 19, 6, { tastes: ['bitter'] })]);
  assert.equal(fast.changed, 'yield');
  assert.equal(fast.recipe.yield, 34);
  assert.match(fast.reason, /tasted bitter but ran in only 19 s/);
});

test('taste stops a grind step that would make the fault worse', () => {
  // 11 beat 12, so the ratings say go finer; a bitter 11 says finer will not help.
  const held = suggestNext([brew(12, 22, 5), brew(11, 26, 7, { tastes: ['bitter'] })]);
  assert.equal(held.changed, 'yield');
  assert.equal(held.recipe.grind, '11');
  assert.equal(held.recipe.yield, 34);
  assert.match(held.reason, /tasted bitter, so going finer is unlikely to help/);

  const agrees = suggestNext([brew(12, 22, 5), brew(11, 26, 7, { tastes: ['sour'] })]);
  assert.equal(agrees.recipe.grind, '10');
  assert.match(agrees.reason, /tasted sour, which points the same way/);
});

test('taste picks the side of the best grind to fill in first', () => {
  // Untagged, the gap towards the better-rated 10 is tried first (11).
  const s = suggestNext([brew(14, 20, 5), brew(12, 27, 8, { tastes: ['bitter'] }), brew(10, 36, 6)]);
  assert.equal(s.recipe.grind, '13');
  assert.match(s.reason, /tasted bitter, so the coarser side/);
});

test('taste picks the yield direction once the grind is settled', () => {
  // Untagged, a 1:2 shot goes longer (38 g).
  const bitter = suggestNext([brew(13, 22, 5), brew(12, 27, 8, { tastes: ['bitter'] }), brew(11, 33, 6)]);
  assert.equal(bitter.changed, 'yield');
  assert.equal(bitter.recipe.yield, 34);
  assert.match(bitter.reason, /grind is settled.*still tasted bitter/);

  const weak = suggestNext([brew(12, 27, 6), brew(12, 28, 7, { tastes: ['weak'] })]);
  assert.equal(weak.changed, 'yield');
  assert.equal(weak.recipe.yield, 34);
  assert.match(weak.reason, /tasted weak/);
});

test('balanced, or sour and bitter together, changes nothing', () => {
  const plain = suggestNext([brew(12, 27, 6), brew(12, 28, 7)]);
  day = 0;
  const balanced = suggestNext([brew(12, 27, 6), brew(12, 28, 7, { tastes: ['balanced'] })]);
  day = 0;
  const mixed = suggestNext([brew(12, 27, 6), brew(12, 28, 7, { tastes: ['sour', 'bitter'] })]);
  assert.deepEqual([balanced.headline, balanced.reason], [plain.headline, plain.reason]);
  assert.deepEqual([mixed.headline, mixed.reason], [plain.headline, plain.reason]);
});
