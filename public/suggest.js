// Suggests the next brew to try for a coffee, from the brews logged so far.
//
// It works like dialling in by hand: start from the grind that has rated best,
// change one thing, and move towards whatever the ratings say is better.
//   1. Grind, following the ratings: keep going past the best setting if only one
//      side of it has been tried, otherwise try the untested setting next to it.
//   2. Grind, following the shot time, when only one setting has been tried and
//      the shot ran clearly fast or slow.
//   3. Yield, the same way, once the grind has a worse-rated setting on both sides.
//   4. Otherwise go back to the best recipe, if the last shot was something else.
// A suggestion is something new to try. Once the last shot is already the best
// recipe and nothing is left to change, or a shot got a 10, there is none.
// Taste tags on the best shot steer these steps: sour reads as under-extracted
// (finer, or a longer shot), bitter or harsh as over-extracted (coarser, or a
// shorter shot). Ratings across settings still come first; taste picks the
// direction where the ratings leave it open, and stops a step that would make
// the tagged fault worse.
// Pure functions, no DOM, so this file is also loaded by the tests.

/** Shots outside this many seconds are treated as running fast or slow. */
const FAST = 22;
const SLOW = 32;

/** The top rating. A recipe that gets it has nothing left to tune. */
const PERFECT = 10;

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

/** One key per grind setting, so "12", "12.0" and "12,0" are the same setting. */
function grindKey(brew) {
  const value = parseGrind(brew.grind);
  return value === null ? String(brew.grind ?? '').trim().toLowerCase() : String(value);
}

/** One yield step for a dose, in grams: about a tenth of the dose. */
const yieldStep = (dose) => Math.max(1, Math.round(dose * 0.1));

/**
 * Whether two brews are the same recipe: the same grind and dose, and yields
 * less than `slack` yield steps apart, because a shot never stops on the exact
 * gram. Half a step tells a repeat from a shorter or longer shot; anything
 * short of a whole step is still close enough to count as being on the recipe.
 */
function sameRecipe(a, b, slack = 0.5) {
  if (grindKey(a) !== grindKey(b)) return false;
  if (!isNum(a.dose) || !isNum(b.dose)) return true;
  if (Math.abs(a.dose - b.dose) > 0.5) return false;
  if (!isNum(a.yield) || !isNum(b.yield)) return true;
  return Math.abs(a.yield - b.yield) < yieldStep(b.dose) * slack;
}

function groupByGrind(brews) {
  const groups = new Map();
  for (const brew of brews) {
    const value = parseGrind(brew.grind);
    const key = grindKey(brew);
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

const snap = (value, step) => Number((Math.round(value / step) * step).toFixed(2));

/** Dial steps a grinder can be set to move in. */
export const GRINDER_STEPS = [1, 0.5, 0.1];

/**
 * The grinder as the user has described it in Settings: which way its numbers
 * run and how far one step on the dial is. Neither is worked out from the
 * brews: a few uneven shots or one mistyped grind would flip the answer.
 */
export function grinderOf(settings) {
  return {
    higherIsCoarser: settings?.higherIsCoarser !== false,
    step: GRINDER_STEPS.includes(settings?.step) ? settings.step : 1,
  };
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
    const wanted = (g) => (taste && isFiner(g.value) === (taste.lean === 'under') ? 1 : 0);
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
  if (taste) {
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
  return grindSuggestion(ctx, target, why);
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
  const stepG = yieldStep(base.dose);
  // Half a step or more away counts as a shorter or longer shot; closer is the same shot again.
  const apart = stepG / 2 / base.dose - 1e-9;
  const peers = top.brews.filter((b) => b !== base && isNum(b.yield) && isNum(b.dose) && b.dose > 0);
  const shorter = peers.filter((b) => ratioOf(b) <= ratio - apart);
  const longer = peers.filter((b) => ratioOf(b) >= ratio + apart);
  if (shorter.length && longer.length) {
    ctx.yieldSettled = true;
    return null;
  }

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

/** Nothing left to change: point back at the best recipe, unless the last shot already was it. */
function repeat(ctx) {
  const { base } = ctx;
  if (sameRecipe(ctx.newest, base, 1)) return null;
  const dialled = ctx.grindSettled && ctx.yieldSettled;
  let reason;
  if (dialled) {
    reason = 'You have tried a finer and a coarser grind and a shorter and a longer shot, and none of them rated higher. This one is dialled in. If it starts running faster as the beans age, go one step finer.';
  } else if (!isNum(base.yield)) {
    reason = 'Nothing rated higher than this. Weigh the shot and log the yield next time, and there will be more to go on for tuning it.';
  } else {
    reason = 'Nothing you have tried around this recipe rated higher, so pull it again.';
  }
  return goBack(base, reason);
}

function goBack(base, reason) {
  return {
    kind: 'repeat',
    changed: null,
    headline: 'Go back to your best recipe',
    reason,
    recipe: { dose: base.dose, grind: base.grind, yield: base.yield ?? null },
    base,
  };
}

/**
 * A 10 cannot be improved on, so it ends the search: no suggestion while it is
 * the last shot, and a pointer back to it after a shot of anything else. It
 * stops counting once the same recipe has been pulled again and rated lower.
 * @returns undefined when no 10 stands, otherwise the suggestion or null
 */
function fromPerfect(rated) {
  const newestOf = (list) => list.reduce((a, b) => (b.brewedAt > a.brewedAt ? b : a));
  const tens = rated.filter((b) => b.rating >= PERFECT);
  if (tens.length === 0) return undefined;
  const ten = newestOf(tens);
  const since = rated.filter((b) => b.brewedAt > ten.brewedAt);
  if (since.some((b) => sameRecipe(b, ten))) return undefined;
  if (sameRecipe(newestOf(rated), ten, 1)) return null;
  return goBack(ten, `You rated this recipe ${PERFECT} and your last shot was a different one. There is nothing to improve on a ${PERFECT}, so go back to it.`);
}

/**
 * @param brews every brew of one coffee: { dose, grind, time, yield, rating, tastes, brewedAt }
 * @param grinder the grinder settings, see grinderOf(); defaults to higher is coarser, steps of 1
 * @returns null with fewer than two rated brews or when there is nothing new to
 *   try (a 10, or the last shot already is the dialled-in recipe), otherwise
 *   { kind, changed, headline, reason, recipe: { dose, grind, yield }, base }
 */
export function suggestNext(brews, grinder) {
  const { step, higherIsCoarser } = grinderOf(grinder);
  const rated = (brews || []).filter((b) => isNum(b.rating));
  if (rated.length < 2) return null;
  const perfect = fromPerfect(rated);
  if (perfect !== undefined) return perfect;

  const groups = groupByGrind(rated);
  // The best grind is the one with the best average, so one lucky shot does not decide it.
  const top = groups.reduce((a, b) => (b.rating > a.rating || (b.rating === a.rating && b.latest > a.latest) ? b : a));
  const base = top.brews.reduce((a, b) => (b.rating > a.rating || (b.rating === a.rating && b.brewedAt > a.brewedAt) ? b : a));
  const numeric = groups.filter((g) => g.value !== null);
  const ctx = {
    top,
    base,
    numeric,
    newest: rated.reduce((a, b) => (b.brewedAt > a.brewedAt ? b : a)),
    step,
    scale: { higherIsCoarser },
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
