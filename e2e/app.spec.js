// Browser tests: the app is driven in headless Chromium at phone width.
// Run with `npm run test:e2e` (needs `npm install` and a Playwright Chromium).
// Each test gets its own browser context, so its own empty IndexedDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import http from 'node:http';
import { createApp } from '../server.js';

let server;
let browser;
let base;

test.before(async () => {
  server = createApp({ apiKey: '', model: '', baseUrl: '', appPassword: '', trustedProxies: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

test.after(async () => {
  await browser?.close();
  server?.close();
});

/** A local time `days` ago, as a Date. */
function daysAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(8, 30, 0, 0);
  return date;
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Two coffees: "esperanza" has a roast date 12 days back and two brews, "halo" has neither date nor recent use. */
function seed() {
  const stamp = (days) => daysAgo(days).toISOString();
  return {
    app: 'coffee-tracker',
    version: 1,
    coffees: [
      { id: 'esperanza', name: 'La Esperanza', roaster: 'Friedhats', origin: 'Colombia', roastDate: ymd(daysAgo(12)), weight: '250 g', createdAt: stamp(10), updatedAt: stamp(10) },
      { id: 'halo', name: 'Halo', roaster: 'Dak', origin: 'Ethiopia', createdAt: stamp(30), updatedAt: stamp(30) },
    ],
    brews: [
      { id: 'b1', coffeeId: 'esperanza', dose: 18, grind: '12', time: 27, yield: 36, rating: 8, tastes: ['balanced'], note: '', brewedAt: stamp(3) },
      { id: 'b2', coffeeId: 'esperanza', dose: 18, grind: '13', time: 22, yield: 36, rating: 5, tastes: ['sour'], note: 'thin', brewedAt: stamp(1) },
      { id: 'b3', coffeeId: 'halo', dose: 17, grind: '10', time: 30, yield: 40, rating: 7, tastes: [], note: '', brewedAt: stamp(20) },
    ],
    photos: [],
  };
}

/** Opens the app in a fresh context with `data` (a backup) already on the device. */
async function open(t, data = seed(), origin = base) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, [], 'the page threw'));
  await page.goto(origin);
  await page.waitForSelector('.view');
  if (data) await page.evaluate(async (backup) => (await import('/db.js')).importAll(backup), data);
  return page;
}

async function goto(page, hash, selector) {
  await page.goto(`${base}/${hash}`);
  await page.waitForSelector(selector);
}

const sheets = (page) => page.locator('dialog[open]');
const sheetTitled = (page, title) => page.locator('dialog[open] h2', { hasText: title });

/** The toast's text if it is really painted on top at its own centre, otherwise null. */
function toastOnTop(page) {
  return page.evaluate(() => {
    const el = document.getElementById('toast');
    if (!el || el.hidden) return null;
    const box = el.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === el ? el.textContent : null;
  });
}

/** Makes one IndexedDB operation throw until the returned function is called. */
async function breakStorage(page, method) {
  await page.evaluate((name) => {
    window.__original = IDBObjectStore.prototype[name];
    IDBObjectStore.prototype[name] = function broken() { throw new Error('storage is full'); };
  }, method);
  return () => page.evaluate((name) => { IDBObjectStore.prototype[name] = window.__original; }, method);
}

async function fillBrew(page, { seconds = '28', rating = 9 } = {}) {
  await page.locator('dialog .stopwatch-time').fill(seconds);
  await page.locator('dialog .rate', { hasText: new RegExp(`^${rating}$`) }).click();
}

test('an untouched brew sheet closes at once', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza', '.brews');
  await page.locator('.fab').click();
  await page.mouse.click(195, 10); // beside the sheet
  await assert.doesNotReject(page.waitForFunction(() => !document.querySelector('dialog[open]')));

  await page.locator('.fab').click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
});

test('a brew sheet with unsaved work asks before closing, however it is closed', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza', '.brews');
  await page.locator('.fab').click();
  await page.locator('dialog .stopwatch .btn.primary').click(); // start the stopwatch
  await page.waitForTimeout(300);

  await page.mouse.click(195, 10);
  await sheetTitled(page, 'Discard this brew?').waitFor();
  await page.locator('dialog[open] button', { hasText: 'Keep editing' }).click();
  await sheetTitled(page, 'Discard this brew?').waitFor({ state: 'detached' });
  assert.equal(await sheets(page).count(), 1);

  // The stopwatch ran on while the question was up.
  const before = Number(await page.locator('dialog .stopwatch-time').inputValue());
  await page.waitForTimeout(300);
  assert.ok(Number(await page.locator('dialog .stopwatch-time').inputValue()) > before);

  await page.keyboard.press('Escape');
  await sheetTitled(page, 'Discard this brew?').waitFor();
  await page.locator('dialog[open] button', { hasText: 'Keep editing' }).click();
  await sheetTitled(page, 'Discard this brew?').waitFor({ state: 'detached' });

  await page.locator('dialog[open] .sheet-head .icon-btn').click();
  await sheetTitled(page, 'Discard this brew?').waitFor();
  await page.locator('dialog[open] button.danger', { hasText: 'Discard' }).click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  assert.equal(await page.locator('.brew').count(), 2, 'nothing was saved');
});

test('an edited brew asks before closing too', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza', '.brews');
  await page.locator('.brew').first().click();
  await page.locator('dialog .rate', { hasText: /^10$/ }).click();
  await page.keyboard.press('Escape');
  await sheetTitled(page, 'Discard your changes?').waitFor();
});

test('a failed save says so on top of the sheet and keeps the brew', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza', '.brews');
  await page.locator('.fab').click();
  await fillBrew(page);

  const repair = await breakStorage(page, 'put');
  await page.locator('dialog button[type=submit]').click();
  await page.waitForFunction(() => !document.getElementById('toast').hidden);
  assert.match(await toastOnTop(page) || '', /Could not save/);
  assert.equal(await sheets(page).count(), 1);
  assert.equal(await page.locator('dialog .stopwatch-time').inputValue(), '28.0');
  assert.equal(await page.locator('dialog button[type=submit]').isDisabled(), false);

  // Once storage works again, tapping Save several times makes one brew.
  await repair();
  await page.evaluate(() => {
    const form = document.querySelector('dialog[open] form');
    form.requestSubmit();
    form.requestSubmit();
    form.requestSubmit();
  });
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await page.waitForFunction(() => document.querySelectorAll('.brew').length === 3);
  // The toast left the sheet with it and still works on the page.
  assert.ok(await page.evaluate(() => document.getElementById('toast')?.parentNode === document.body));
});

test('a failed brew delete says so on top of the sheet', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza', '.brews');
  await page.locator('.brew').first().click();
  await breakStorage(page, 'delete');
  const remove = page.locator('dialog button.danger-ghost');
  await remove.click(); // arms
  await remove.click(); // deletes
  await page.waitForFunction(() => !document.getElementById('toast').hidden);
  assert.match(await toastOnTop(page) || '', /Could not delete/);
  assert.equal(await sheets(page).count(), 1);
});

test('a failed coffee delete says so and stays on the edit page', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza/edit', '.danger-zone');
  await breakStorage(page, 'delete');
  await page.locator('.danger-zone button').click();
  await page.locator('dialog[open] button.danger').click();
  await page.waitForFunction(() => !document.getElementById('toast').hidden);
  assert.match(await toastOnTop(page) || '', /Could not delete the coffee/);
  assert.match(page.url(), /\/edit$/);
});

test('brews show their days off roast when the coffee has a roast date', async (t) => {
  const page = await open(t);
  await goto(page, '#/coffee/esperanza', '.brews');
  assert.deepEqual(await page.locator('.brew-age').allTextContents(), ['Day 11', 'Day 9']);
  await page.locator('.fab').click();
  await page.locator('dialog .field-hint', { hasText: 'Day 12 off roast' }).waitFor();

  await goto(page, '#/coffee/halo', '.brews');
  assert.equal(await page.locator('.brew-age').count(), 0);
});

test('settings keeps track of the last backup and offers persistent storage', async (t) => {
  const page = await open(t);
  await goto(page, '#/settings', 'text=Your data');
  await page.locator('.notice.warn', { hasText: 'No backup has been exported' }).waitFor();

  const persist = page.locator('button', { hasText: 'Ask the browser to keep this data' });
  if (await persist.count()) { // not offered where the browser already granted it
    await persist.click();
    await page.waitForFunction(() => !document.getElementById('toast').hidden);
    assert.match(await toastOnTop(page) || '', /browser/);
  }

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button', { hasText: 'Export backup' }).click(),
  ]);
  assert.match(download.suggestedFilename(), /^coffee-tracker-\d{4}-\d{2}-\d{2}\.json$/);
  await page.waitForSelector('text=Last backup exported today');
  assert.equal(await page.locator('.notice.warn').count(), 0);

  // Forty days later the nudge is back.
  await page.evaluate(() => localStorage.setItem('coffee-tracker:last-backup', new Date(Date.now() - 40 * 86_400_000).toISOString()));
  await page.reload();
  await page.locator('.notice.warn', { hasText: '40 days ago' }).waitFor();
});

test('a failed export says so and can be tried again', async (t) => {
  const page = await open(t);
  await goto(page, '#/settings', 'text=Your data');
  await breakStorage(page, 'getAll');
  await page.locator('button', { hasText: 'Export backup' }).click();
  await page.waitForFunction(() => !document.getElementById('toast').hidden);
  assert.match(await toastOnTop(page) || '', /backup could not be made/);
  assert.equal(await page.locator('button', { hasText: 'Export backup' }).isDisabled(), false);
});

test('settings does not nag about backups when there is nothing to back up', async (t) => {
  const page = await open(t, null);
  await goto(page, '#/settings', 'text=Your data');
  await page.waitForSelector('text=No backup has been exported');
  assert.equal(await page.locator('.notice.warn').count(), 0);
});

test('a finished bag moves below the coffees in use and can be reopened', async (t) => {
  const page = await open(t);
  await goto(page, '#/', '.cards');
  assert.deepEqual(await page.locator('.coffee-card-name').allTextContents(), ['La Esperanza', 'Halo']);

  await goto(page, '#/coffee/esperanza', '.bag-actions');
  await page.locator('button', { hasText: 'Mark this bag as finished' }).click();
  await page.waitForSelector('.badge');
  assert.equal(await page.locator('.brew').count(), 2, 'its brews are still there');

  await goto(page, '#/', '.cards');
  assert.deepEqual(await page.locator('.coffee-card-name').allTextContents(), ['Halo', 'La Esperanza']);
  assert.equal(await page.locator('.list-label', { hasText: 'Finished' }).count(), 1);

  const exported = await page.evaluate(async () => (await import('/db.js')).exportAll());
  assert.equal(exported.coffees.find((c) => c.id === 'esperanza').finished, true, 'the backup carries the flag');

  await goto(page, '#/coffee/esperanza', '.bag-actions');
  await page.locator('button', { hasText: 'Not finished after all' }).click();
  await page.locator('button', { hasText: 'Mark this bag as finished' }).waitFor();
  assert.equal(await page.locator('.badge').count(), 0);
});

test('a coffee bought before can be picked when adding a coffee', async (t) => {
  const page = await open(t);
  await goto(page, '#/new', '.slots');
  await page.locator('button', { hasText: 'Bought it before?' }).click();
  await page.locator('dialog[open] .coffee-card', { hasText: 'La Esperanza' }).click();
  await page.waitForSelector('form.form');
  assert.equal(await page.locator('input[name=name]').inputValue(), 'La Esperanza');
  assert.equal(await page.locator('input[name=roaster]').inputValue(), 'Friedhats');
  assert.equal(await page.locator('input[name=weight]').inputValue(), '250 g');
  assert.equal(await page.locator('input[name=roastDate]').inputValue(), '', 'the roast date is for the new bag');

  await page.locator('input[name=roastDate]').fill(ymd(daysAgo(2)));
  await page.locator('form.form button[type=submit]').click();
  await page.locator('.best-head', { hasText: 'Best on your last bag' }).waitFor();
  assert.doesNotMatch(page.url(), /esperanza/, 'it is a new coffee, not the old one');

  // The first brew of the new bag starts from the old bag's best recipe.
  await page.locator('.fab').click();
  assert.equal(await page.locator('dialog input[type=number]').first().inputValue(), '18');
  assert.equal(await page.locator('dialog input[type=text]').first().inputValue(), '12');
  assert.match(await page.locator('dialog .sheet-sub').textContent(), /best recipe from the last bag/);
  await page.keyboard.press('Escape'); // pre-filled is not the same as edited
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));

  // The old bag kept its brews; the list has both.
  await goto(page, '#/', '.cards');
  assert.deepEqual(await page.locator('.coffee-card-name').allTextContents(), ['La Esperanza', 'La Esperanza', 'Halo']);
  const exported = await page.evaluate(async () => (await import('/db.js')).exportAll());
  assert.equal(exported.coffees.filter((c) => c.previousId === 'esperanza').length, 1);
  assert.equal(exported.brews.filter((b) => b.coffeeId === 'esperanza').length, 2);
});

test('a finished coffee offers a new bag, and an unbrewed bag is skipped for the recipe', async (t) => {
  const data = seed();
  const now = new Date().toISOString();
  data.coffees.push(
    { id: 'halo-2', name: 'Halo', roaster: 'Dak', previousId: 'halo', finished: true, createdAt: now, updatedAt: now },
    { id: 'halo-3', name: 'Halo', roaster: 'Dak', previousId: 'halo-2', createdAt: now, updatedAt: now },
  );
  const page = await open(t, data);

  await goto(page, '#/coffee/halo-3', '.hero-name');
  await page.locator('.best-head', { hasText: 'Best on your last bag' }).waitFor();
  assert.match(await page.locator('.best .recipe-value').first().textContent(), /^17/); // from the first bag

  await goto(page, '#/coffee/halo-2', '.bag-actions');
  await page.locator('button', { hasText: 'Bought it again?' }).click();
  await page.waitForSelector('form.form');
  assert.equal(await page.locator('input[name=name]').inputValue(), 'Halo');
});

test('reading a bag again from copied photos does not bring the old roast date back', async (t) => {
  // A server with photo reading on, and a stand-in for OpenRouter that reads the old bag.
  const oldRoastDate = ymd(daysAgo(40));
  const model = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ name: 'La Esperanza', roastDate: oldRoastDate, process: 'Washed' }) } }] }));
    });
  });
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
  const reading = createApp({ apiKey: 'k', model: 'test/model', baseUrl: `http://127.0.0.1:${model.address().port}`, appPassword: '', allowNoPassword: true, trustedProxies: 0 });
  await new Promise((resolve) => reading.listen(0, '127.0.0.1', resolve));
  t.after(() => { model.close(); reading.close(); });
  const origin = `http://127.0.0.1:${reading.address().port}`;

  const data = seed();
  const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  data.photos.push(
    { id: 'esperanza:front', coffeeId: 'esperanza', side: 'front', data: photo },
    { id: 'esperanza:back', coffeeId: 'esperanza', side: 'back', data: photo },
  );
  const page = await open(t, data, origin);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('coffee-tracker:server-config') || '{}').ai === true);

  await page.goto(`${origin}/#/new`);
  await page.locator('button', { hasText: 'Bought it before?' }).click();
  await page.locator('dialog[open] .coffee-card', { hasText: 'La Esperanza' }).click();
  await page.locator('button', { hasText: 'Change photos' }).click();
  await page.locator('button', { hasText: 'Read the bag' }).click();
  await page.waitForSelector('text=Filled in from your photos');
  assert.equal(await page.locator('input[name=process]').inputValue(), 'Washed', 'the rest of the reading is used');
  assert.equal(await page.locator('input[name=roastDate]').inputValue(), '');
});
