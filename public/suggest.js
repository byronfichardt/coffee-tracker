// Suggests the next brew to try for a coffee, from the brews logged so far.
//
// It works like dialling in by hand: start from the grind that has rated best,
// change one thing, and move towards whatever the ratings say is better.
//   1. Grind, following the ratings: keep going past the best setting if only one
//      side of it has been tried, otherwise try the untested setting next to it.
//   2. Grind, following the shot time, when only one setting has been tried and
//      the shot ran clearly fast or slow.
//   3. Yield, the same way, once the grind has a worse-rated setting on both sides.
//   4. Otherwise repeat the best recipe.
// Pure functions, no DOM, so this file is also loaded by the tests.

/** Shots outside this many seconds are treated as running fast or slow. */
const FAST = 22;
const SLOW = 32;

const fmt = (n) => String(Math.round(n * 100) / 100);
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

function parseGrind(text) {
  const raw = String(text ?? '').trim().replace(',', '.');
  const value = Number(raw);
  return raw !== '' && Number.isFinite(value) ? value : null;
}

/** "rated 8" for one brew, "averaged 7.5" for several. */
function score(group) {
  return group.brews.length > 1 ? `averaged ${fmt(Math.round(group.rating * 10) / 10)}` : `rated ${fmt(group.rating)}`;
}

function groupByGrind(brews) {
  const groups = new Map();
  for (const brew of brews) {
    const value = parseGrind(brew.grind);
    const key = value === null ? String(brew.grind ?? '').trim().toLowerCase() : String(value);
    const group = groups.get(key) || { key, value, brews: [] };
    group.brews.push(brew);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    rating: mean(group.brews.map((b) => b.rating)),
    latest: group.brews.reduce((latest, b) => (b.brewedAt > latest ? b.brewedAt : latest), ''),
  }));
}

/** The coarsest step that every grind value used so far is a multiple of. */
function resolution(values) {
  const steps = [1, 0.5, 0.25, 0.1, 0.05];
  return steps.find((step) => values.every((v) => Math.abs(v / step - Math.round(v / step)) < 1e-6)) ?? 0.01;
}

const snap = (value, step) => Number((Math.round(value / step) * step).toFixed(2));

/**
 * Which way the grinder's numbers run. Worked out from the logged shot times
 * (a finer grind runs slower); assumed to be "higher is coarser" until the
 * brews show otherwise.
 */
function grinderScale(brews) {
  const points = brews
    .map((b) => [parseGrind(b.grind), b.time])
    .filter(([grind, time]) => grind !== null && isNum(time));
  let trend = 0;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      trend += Math.sign((points[i][0] - points[j][0]) * (points[i][1] - points[j][1]));
    }
  }
  return { higherIsCoarser: trend <= 0, known: trend !== 0 };
}

function grindSuggestion(ctx, target, reason) {
  const { base, top, scale } = ctx;
  const coarser = (target > top.value) === scale.higherIsCoarser;
  return {
    kind: 'grind',
    changed: 'grind',
    headline: `Grind ${coarser ? 'coarser' : 'finer'}: ${fmt(top.value)} → ${fmt(target)}`,
    reason: `${reason} Keep the dose${isNum(base.yield) ? ' and yield' : ''} the same and expect the shot to run ${coarser ? 'faster' : 'slower'}.`,
    recipe: { dose: base.dose, grind: fmt(target), yield: base.yield ?? null },
    base,
  };
}

/** Follow the ratings across the grind settings tried so far. */
function grindFromRatings(ctx) {
  const { top, numeric, step, scale } = ctx;
  if (top.value === null || numeric.length < 2) return null;
  const below = numeric.filter((g) => g.value < top.value).sort((a, b) => b.value - a.value)[0];
  const above = numeric.filter((g) => g.value > top.value).sort((a, b) => a.value - b.value)[0];

  if (below && above) {
    // Tried on both sides: look for an untested setting next to the best one.
    const gap = (g) => Math.abs(g.value - top.value);
    const open = [below, above].filter((g) => gap(g) > step * 1.5);
    if (open.length === 0) {
      ctx.grindSettled = true;
      return null;
    }
    const toward = open.sort((a, b) => b.rating - a.rating || gap(b) - gap(a))[0];
    return grindSuggestion(ctx, snap((top.value + toward.value) / 2, step),
      `Grind ${fmt(top.value)} is your best so far (${score(top)}), and you have not tried anything between it and ${fmt(toward.value)} (${score(toward)}).`);
  }

  // Only one side tried: keep going in the direction that has been better.
  const neighbour = below || above;
  const target = snap(top.value + (below ? step : -step), step);
  if (target < 0) return null;
  const further = (target > top.value) === scale.higherIsCoarser ? 'coarser' : 'finer';
  return grindSuggestion(ctx, target,
    `Grind ${fmt(top.value)} is your best so far (${score(top)}, against ${fmt(Math.round(neighbour.rating * 10) / 10)} at ${fmt(neighbour.value)}), and you have not gone ${further} than that yet.`);
}

/** With one grind setting tried, a clearly fast or slow shot says which way to go. */
function grindFromTime(ctx, { explore = false } = {}) {
  const { base, top, numeric, step, scale } = ctx;
  if (ctx.grindSettled || numeric.length > 1 || !isNum(base.time)) return null;
  let finer;
  let why;
  if (base.time < FAST) {
    finer = true;
    why = `Your best shot ran in ${fmt(base.time)} s, which is fast for espresso (most land between 25 and 30 s). Grinding finer slows it down and usually adds sweetness and body.`;
  } else if (base.time > SLOW) {
    finer = false;
    why = `Your best shot took ${fmt(base.time)} s, which is slow for espresso (most land between 25 and 30 s). Grinding coarser speeds it up and usually takes the harsh edge off.`;
  } else if (explore && top.value !== null) {
    finer = base.time <= 27;
    why = `You have only tried one grind setting, so there is nothing to compare it with yet. Your shot ran in ${fmt(base.time)} s, so the ${finer ? 'finer' : 'coarser'} side is the better one to try first.`;
  } else {
    return null;
  }

  if (top.value === null) {
    // A grind such as "3B" cannot be stepped, so only the direction is given.
    return {
      kind: 'grind',
      changed: 'grind',
      headline: `Grind a little ${finer ? 'finer' : 'coarser'} than ${base.grind}`,
      reason: `${why} Keep the dose${isNum(base.yield) ? ' and yield' : ''} the same.`,
      recipe: { dose: base.dose, grind: base.grind, yield: base.yield ?? null },
      base,
    };
  }
  const target = snap(top.value + (finer === scale.higherIsCoarser ? -step : step), step);
  if (target < 0) return null;
  const assumed = scale.known ? '' : ' This assumes lower numbers are finer on your grinder.';
  return grindSuggestion(ctx, target, why + assumed);
}

/** Tune the yield at the best grind. */
function yieldFromRatings(ctx) {
  const { base, top } = ctx;
  if (!isNum(base.yield) || !isNum(base.dose) || base.dose <= 0 || base.yield <= 0) return null;
  const ratioOf = (b) => b.yield / b.dose;
  const ratio = ratioOf(base);
  const peers = top.brews.filter((b) => b !== base && isNum(b.yield) && isNum(b.dose) && b.dose > 0);
  const shorter = peers.filter((b) => ratioOf(b) < ratio - 0.05);
  const longer = peers.filter((b) => ratioOf(b) > ratio + 0.05);
  if (shorter.length && longer.length) {
    ctx.yieldSettled = true;
    return null;
  }

  const stepG = Math.max(1, Math.round(base.dose * 0.1));
  const nearest = (list) => list.reduce((a, b) => (Math.abs(ratioOf(b) - ratio) < Math.abs(ratioOf(a) - ratio) ? b : a));
  let more;
  let why;
  if (shorter.length || longer.length) {
    more = shorter.length > 0;
    const other = nearest(more ? shorter : longer);
    why = `At this grind your ${more ? 'longer' : 'shorter'} shot has rated best (${fmt(base.yield)} g out rated ${fmt(base.rating)}, against ${fmt(other.rating)} at ${fmt(other.yield)} g), and you have not gone ${more ? 'longer' : 'shorter'} than that yet.`;
  } else {
    more = ratio < 2.3;
    const lead = ctx.grindSettled
      ? 'Your grind is settled: the settings either side of it rated lower.'
      : 'Your shot time is in a good range.';
    why = `${lead} The yield is the other thing to tune, and you have only pulled about 1:${ratio.toFixed(1)} at this grind.`;
  }
  const target = base.yield + (more ? stepG : -stepG);
  if (target <= 0) return null;
  return {
    kind: 'yield',
    changed: 'yield',
    headline: `${more ? 'Longer' : 'Shorter'} shot: ${fmt(base.yield)} g → ${fmt(target)} g out`,
    reason: `${why} Keep the dose and grind the same and stop the shot at ${fmt(target)} g. ${more ? 'A longer shot is usually milder and less sour.' : 'A shorter shot is usually stronger and less bitter.'}`,
    recipe: { dose: base.dose, grind: base.grind, yield: target },
    base,
  };
}

function repeat(ctx) {
  const { base } = ctx;
  const dialled = ctx.grindSettled && ctx.yieldSettled;
  let reason;
  if (dialled) {
    reason = 'You have tried a finer and a coarser grind and a shorter and a longer shot, and none of them rated higher. This one is dialled in. If it starts running faster as the beans age, go one step finer.';
  } else if (!isNum(base.yield)) {
    reason = 'Nothing rated higher than this. Weigh the shot and log the yield next time, and there will be more to go on for tuning it.';
  } else {
    reason = 'Nothing you have tried around this recipe rated higher, so pull it again.';
  }
  return {
    kind: 'repeat',
    changed: null,
    headline: 'Repeat your best recipe',
    reason,
    recipe: { dose: base.dose, grind: base.grind, yield: base.yield ?? null },
    base,
  };
}

/**
 * @param brews every brew of one coffee: { dose, grind, time, yield, rating, brewedAt }
 * @returns null with fewer than two rated brews, otherwise
 *   { kind, changed, headline, reason, recipe: { dose, grind, yield }, base }
 */
export function suggestNext(brews) {
  const rated = (brews || []).filter((b) => isNum(b.rating));
  if (rated.length < 2) return null;

  const groups = groupByGrind(rated);
  // The best grind is the one with the best average, so one lucky shot does not decide it.
  const top = groups.reduce((a, b) => (b.rating > a.rating || (b.rating === a.rating && b.latest > a.latest) ? b : a));
  const base = top.brews.reduce((a, b) => (b.rating > a.rating || (b.rating === a.rating && b.brewedAt > a.brewedAt) ? b : a));
  const numeric = groups.filter((g) => g.value !== null);
  const ctx = {
    top,
    base,
    numeric,
    step: resolution(numeric.map((g) => g.value)),
    scale: grinderScale(rated),
    grindSettled: false,
    yieldSettled: false,
  };

  return grindFromRatings(ctx)
    || grindFromTime(ctx)
    || yieldFromRatings(ctx)
    || grindFromTime(ctx, { explore: true })
    || repeat(ctx);
}
