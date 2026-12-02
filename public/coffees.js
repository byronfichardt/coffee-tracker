// Small rules about coffees and their dates. Pure functions, no DOM, so this
// file is also loaded by the tests.

/** "YYYY-MM-DD" is parsed as local midnight, not UTC. */
export const localDate = (ymd) => new Date(`${ymd}T00:00:00`);

/** Whole calendar days from one moment to another, in local time. */
export function daysBetween(from, to) {
  const a = new Date(from);
  const b = new Date(to);
  return Math.round(
    (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000,
  );
}

/**
 * How many days after roasting a brew was made: 0 on the roast day itself.
 * null when the coffee has no usable roast date or the brew is dated before it.
 */
export function daysOffRoast(roastDate, brewedAt) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(roastDate || '')) return null;
  const days = daysBetween(localDate(roastDate), brewedAt);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

/**
 * Coffees in list order: the ones still in use first, finished ones after
 * them, and within each group the most recently used on top.
 * `lastUsed(coffee)` gives an ISO timestamp.
 */
export function sortCoffees(coffees, lastUsed) {
  return [...coffees].sort((a, b) => {
    if (Boolean(a.finished) !== Boolean(b.finished)) return a.finished ? 1 : -1;
    const [usedA, usedB] = [lastUsed(a), lastUsed(b)];
    return usedA === usedB ? 0 : usedA < usedB ? 1 : -1;
  });
}

const sameCoffeeKey = (coffee) =>
  [coffee.name, coffee.roaster].map((part) => String(part || '').trim().toLowerCase()).join('\n');

/**
 * Coffees to offer when a bag that was bought before is added again: one entry
 * per name and roaster (the newest bag of each), newest first.
 */
export function previousCoffees(coffees) {
  const newest = new Map();
  for (const coffee of coffees) {
    const key = sameCoffeeKey(coffee);
    const seen = newest.get(key);
    if (!seen || (coffee.createdAt || '') > (seen.createdAt || '')) newest.set(key, coffee);
  }
  return [...newest.values()].sort((a, b) => ((a.createdAt || '') < (b.createdAt || '') ? 1 : -1));
}
