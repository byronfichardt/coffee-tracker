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
// Taste tags on the best shot steer these steps: sour reads as under-extracted
// (finer, or a longer shot), bitter or harsh as over-extracted (coarser, or a
// shorter shot). Ratings across settings still come first; taste picks the
// direction where the ratings leave it open, and stops a step that would make
// the tagged fault worse.
// Pure functions, no DOM, so this file is also loaded by the tests.

/** Shots outside this many seconds are treated as running fast or slow. */
const FAST = 22;
const SLOW = 32;

/** Taste tags a brew can carry, in display order. */
export const TASTES = ['sour', 'bitter', 'balanced', 'weak', 'harsh'];

const fmt = (n) => String(Math.round(n * 100) / 100);
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

/** The known taste tags on a brew. Brews logged before tags existed have none. */
export function tastesOf(brew) {
  const tags = Array.isArray(brew?.tastes) ? brew.tastes : [];
  return TASTES.filter((taste) => tags.includes(taste));
}

/** One line of advice for the tags on a brew, or null when they call for no change. */
export function tasteHint(tastes) {
  const has = (taste) => (tastes || []).includes(taste);
  if (has('sour') && has('bitter')) {
    return 'Sour and bitter together usually means the water ran unevenly through the puck. Look at distribution and tamping before changing the grind.';
  }
  if (has('sour')) return 'Sour usually means under-extracted: grind finer or pull a longer shot.';
  if (has('bitter')) return 'Bitter usually means over-extracted: grind coarser or pull a shorter shot.';
  if (has('harsh')) return 'Harsh usually means over-extracted: grind coarser or pull a shorter shot.';
  if (has('weak')) return 'Weak usually means too much water for the coffee: pull a shorter shot.';
  return null;
}

/** -1 when a brew tasted under-extracted, 1 when over-extracted, 0 when the tags do not say. */
function leanOf(brew) {
  const tags = tastesOf(brew);
  const sour = tags.includes('sour');
  const bitter = tags.includes('bitter');
  if (sour) return bitter ? 0 : -1;
  return bitter || tags.includes('harsh') ? 1 : 0;
}

/**
 * What the taste tags at the best grind say: { lean: 'under' | 'over', word }.
 * The best brew's own tags decide; if it has none, the other brews at that grind do.
 */
function tasteAt(top, base) {
  const lean = leanOf(base) || Math.sign(top.brews.reduce((sum, b) => sum + leanOf(b), 0));
  if (lean === 0) return null;
  if (lean < 0) return { lean: 'under', word: 'sour' };
  const bitter = top.brews.some((b) => leanOf(b) > 0 && tastesOf(b).includes('bitter'));
  return { lean: 'over', word: bitter ? 'bitter' : 'harsh' };
}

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
  const { top, numeric, step, scale, taste } = ctx;
  if (top.value === null || numeric.length < 2) return null;
  const isFiner = (value) => (value > top.value) !== scale.higherIsCoarser;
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
    // The side the taste points to goes first, then the better-rated one.
    const wanted = (g) => (taste && scale.known && isFiner(g.value) === (taste.lean === 'under') ? 1 : 0);
    const toward = open.sort((a, b) => wanted(b) - wanted(a) || b.rating - a.rating || gap(b) - gap(a))[0];
    const tasted = wanted(toward) ? ` Your best shot tasted ${taste.word}, so the ${isFiner(toward.value) ? 'finer' : 'coarser'} side is the one to try.` : '';
    return grindSuggestion(ctx, snap((top.value + toward.value) / 2, step),
      `Grind ${fmt(top.value)} is your best so far (${score(top)}), and you have not tried anything between it and ${fmt(toward.value)} (${score(toward)}).${tasted}`);
  }

  // Only one side tried: keep going in the direction that has been better.
  const neighbour = below || above;
  const target = snap(top.value + (below ? step : -step), step);
  if (target < 0) return null;
  const further = isFiner(target) ? 'finer' : 'coarser';
  let tasted = '';
  if (taste && scale.known) {
    if (isFiner(target) !== (taste.lean === 'under')) {
      // Going further would make the tagged fault worse, so leave the grind and tune the yield.
      ctx.grindHeld = `Grind ${fmt(top.value)} is your best so far (${score(top)}), but it tasted ${taste.word}, so going ${further} is unlikely to help.`;
      return null;
    }
    tasted = ` It tasted ${taste.word}, which points the same way.`;
  }
  return grindSuggestion(ctx, target,
    `Grind ${fmt(top.value)} is your best so far (${score(top)}, against ${fmt(Math.round(neighbour.rating * 10) / 10)} at ${fmt(neighbour.value)}), and you have not gone ${further} than that yet.${tasted}`);
}

/** One grind step finer or coarser than the best setting, with the reason given. */
function stepGrind(ctx, finer, why) {
  const { base, top, step, scale } = ctx;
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

/** With one grind setting tried, a sour or bitter best shot says which way to go. */
function grindFromTaste(ctx) {
  const { base, numeric, taste } = ctx;
  if (!taste || ctx.grindSettled || numeric.length > 1) return null;
  const finer = taste.lean === 'under';
  if (isNum(base.time) && (finer ? base.time > SLOW : base.time < FAST)) {
    // Sour but already slow, or bitter but already fast: the grind is not the lever.
    ctx.grindHeld = finer
      ? `Your best shot tasted sour but already took ${fmt(base.time)} s, so grinding finer would only slow it down more.`
      : `Your best shot tasted ${taste.word} but ran in only ${fmt(base.time)} s, so grinding coarser would only speed it up more.`;
    return null;
  }
  return stepGrind(ctx, finer, finer
    ? `Your best shot (rated ${fmt(base.rating)}) tasted sour, which usually means it is under-extracted. Grinding finer slows the shot down and brings out more sweetness.`
    : `Your best shot (rated ${fmt(base.rating)}) tasted ${taste.word}, which usually means it is over-extracted. Grinding coarser speeds the shot up and takes the edge off.`);
}

/** With one grind setting tried, a clearly fast or slow shot says which way to go. */
function grindFromTime(ctx, { explore = false } = {}) {
  const { base, top, numeric } = ctx;
  if (ctx.grindSettled || ctx.grindHeld || numeric.length > 1 || !isNum(base.time)) return null;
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
  return stepGrind(ctx, finer, why);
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
    // Nothing to compare yet: the taste of the best shot picks the direction, if it has one.
    const { taste } = ctx;
    const weak = !taste && tastesOf(base).includes('weak');
    more = taste ? taste.lean === 'under' : weak ? false : ratio < 2.3;
    let lead = ctx.grindHeld;
    if (!lead) {
      lead = ctx.grindSettled
        ? 'Your grind is settled: the settings either side of it rated lower.'
        : 'Your shot time is in a good range.';
      if (taste) lead += ` Your best shot still tasted ${taste.word}.`;
      else if (weak) lead += ' Your best shot tasted weak.';
    }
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
    taste: tasteAt(top, base),
    grindSettled: false,
    grindHeld: null, // set to the reason when taste rules out the next grind step
    yieldSettled: false,
  };

  return grindFromRatings(ctx)
    || grindFromTaste(ctx)
    || grindFromTime(ctx)
    || yieldFromRatings(ctx)
    || grindFromTime(ctx, { explore: true })
    || repeat(ctx);
}
