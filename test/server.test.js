import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, clientIp, limitKey, loadConfig, parseModelJson, normaliseCoffee } from '../server.js';

const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

/** A stand-in for OpenRouter that records what it was sent. */
async function fakeOpenRouter(reply, status = 200) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });
  return { url: await listen(server), seen, close: () => server.close() };
}

async function start(config) {
  const server = createApp({ apiKey: '', model: 'test/model', baseUrl: '', appPassword: '', ...config });
  return { url: await listen(server), close: () => server.close() };
}

const post = (url, body, headers = {}) => fetch(`${url}/api/extract`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('health check and static files', async (t) => {
  const app = await start();
  t.after(app.close);

  const up = await fetch(`${app.url}/up`);
  assert.equal(up.status, 200);

  const index = await fetch(`${app.url}/`);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Coffee Tracker/);

  const manifest = await fetch(`${app.url}/manifest.webmanifest`);
  assert.match(manifest.headers.get('content-type'), /manifest\+json/);

  assert.equal((await fetch(`${app.url}/nope.js`)).status, 404);
  // Raw request so the client cannot normalise the path away.
  const traversal = await new Promise((resolve) => {
    http.get(`${app.url}/..%2f..%2fserver.js`, (res) => resolve(res.statusCode));
  });
  assert.equal(traversal, 404);
});

test('config reports whether photo reading is available, never the key', async (t) => {
  const off = await start();
  const on = await start({ apiKey: 'sk-secret', appPassword: 'pw' });
  t.after(off.close);
  t.after(on.close);

  assert.deepEqual(await (await fetch(`${off.url}/api/config`)).json(), { ai: false, model: '', passwordRequired: false });
  const body = await (await fetch(`${on.url}/api/config`)).text();
  assert.deepEqual(JSON.parse(body), { ai: true, model: 'test/model', passwordRequired: true });
  assert.doesNotMatch(body, /sk-secret|pw/);
});

test('extract sends the photos to OpenRouter and returns clean fields', async (t) => {
  const upstream = await fakeOpenRouter({
    choices: [{ message: { content: '```json\n{"name":"La Esperanza","roaster":"April","origin":"Colombia","tastingNotes":["plum","cocoa"],"roastDate":"2026-11-02","weight":null,"extra":"x"}\n```' } }],
  });
  const app = await start({ apiKey: 'sk-secret', baseUrl: upstream.url });
  t.after(upstream.close);
  t.after(app.close);

  const res = await post(app.url, { images: [PHOTO, PHOTO] });
  assert.equal(res.status, 200);
  const { coffee } = await res.json();
  assert.equal(coffee.name, 'La Esperanza');
  assert.equal(coffee.tastingNotes, 'plum, cocoa');
  assert.equal(coffee.roastDate, '2026-11-02');
  assert.equal(coffee.weight, '');
  assert.equal(coffee.extra, undefined);

  const [call] = upstream.seen;
  assert.equal(call.url, '/chat/completions');
  assert.equal(call.auth, 'Bearer sk-secret');
  assert.equal(call.body.model, 'test/model');
  assert.equal(call.body.messages[1].content.filter((part) => part.type === 'image_url').length, 2);
});

test('extract refuses when it should', async (t) => {
  const upstream = await fakeOpenRouter({ error: { message: 'No such model' } }, 400);
  const off = await start();
  const locked = await start({ apiKey: 'k', baseUrl: upstream.url, appPassword: 'beans' });
  t.after(upstream.close);
  t.after(off.close);
  t.after(locked.close);

  assert.equal((await post(off.url, { images: [PHOTO] })).status, 503);
  assert.equal((await post(locked.url, { images: [PHOTO] })).status, 401);
  assert.equal((await post(locked.url, { images: [PHOTO] }, { 'X-App-Password': 'wrong' })).status, 401);

  const ok = { 'X-App-Password': 'beans' };
  assert.equal((await post(locked.url, 'not json', ok)).status, 400);
  assert.equal((await post(locked.url, { images: [] }, ok)).status, 400);
  assert.equal((await post(locked.url, { images: ['https://example.com/a.jpg'] }, ok)).status, 400);
  assert.equal((await post(locked.url, { images: [PHOTO, PHOTO, PHOTO] }, ok)).status, 400);
  assert.equal(upstream.seen.length, 0, 'nothing reaches OpenRouter until a request is valid');

  const failed = await post(locked.url, { images: [PHOTO] }, ok);
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /No such model/);
});

test('model replies are parsed leniently and normalised strictly', () => {
  assert.deepEqual(parseModelJson('Here you go: {"name":"A"} hope that helps'), { name: 'A' });
  assert.throws(() => parseModelJson('no json here'));
  const clean = normaliseCoffee({ name: '  Kii  ', roastDate: '02/11/2026', origin: { a: 1 }, variety: ['SL28', 'SL34'] });
  assert.equal(clean.name, 'Kii');
  assert.equal(clean.roastDate, '');
  assert.equal(clean.origin, '');
  assert.equal(clean.variety, 'SL28, SL34');
});

test('repeated wrong passwords get blocked, even for the right password', async (t) => {
  const locked = await start({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1', appPassword: 'beans' });
  t.after(locked.close);

  for (let i = 0; i < 10; i++) {
    assert.equal((await post(locked.url, { images: [PHOTO] }, { 'X-App-Password': `guess${i}` })).status, 401);
  }
  assert.equal((await post(locked.url, { images: [PHOTO] }, { 'X-App-Password': 'guess11' })).status, 429);
  assert.equal((await post(locked.url, { images: [PHOTO] }, { 'X-App-Password': 'beans' })).status, 429);
});

test('a made-up X-Forwarded-For does not get a fresh failed-password counter', async (t) => {
  // No trusted proxy: the header is ignored altogether.
  const direct = await start({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1', appPassword: 'beans' });
  t.after(direct.close);
  for (let i = 0; i < 10; i++) {
    const res = await post(direct.url, { images: [PHOTO] }, { 'X-App-Password': 'guess', 'X-Forwarded-For': `10.0.0.${i}` });
    assert.equal(res.status, 401);
  }
  const spoofed = await post(direct.url, { images: [PHOTO] }, { 'X-App-Password': 'beans', 'X-Forwarded-For': '10.9.9.9' });
  assert.equal(spoofed.status, 429);

  // One trusted proxy: only the entry it appended counts, whatever the client put in front of it.
  const proxied = await start({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1', appPassword: 'beans', trustedProxies: 1 });
  t.after(proxied.close);
  for (let i = 0; i < 10; i++) {
    const res = await post(proxied.url, { images: [PHOTO] }, { 'X-App-Password': 'guess', 'X-Forwarded-For': `10.0.0.${i}, 203.0.113.7` });
    assert.equal(res.status, 401);
  }
  const sameClient = await post(proxied.url, { images: [PHOTO] }, { 'X-App-Password': 'guess', 'X-Forwarded-For': '10.9.9.9, 203.0.113.7' });
  assert.equal(sameClient.status, 429);
  // A different real client behind the same proxy is not locked out with them.
  const otherClient = await post(proxied.url, { images: [PHOTO] }, { 'X-App-Password': 'guess', 'X-Forwarded-For': '203.0.113.8' });
  assert.equal(otherClient.status, 401);
});

test('a made-up X-Forwarded-For does not get a fresh request counter', async (t) => {
  const app = await start({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1' });
  t.after(app.close);
  for (let i = 0; i < 30; i++) {
    const res = await post(app.url, { images: [] }, { 'X-Forwarded-For': `10.0.0.${i}` });
    assert.equal(res.status, 400);
  }
  assert.equal((await post(app.url, { images: [] }, { 'X-Forwarded-For': '10.9.9.9' })).status, 429);
});

test('the client address comes from the trusted end of X-Forwarded-For', () => {
  const req = (header) => ({ headers: header ? { 'x-forwarded-for': header } : {}, socket: { remoteAddress: '172.18.0.2' } });
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2')), '172.18.0.2');
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2'), 1), '2.2.2.2');
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2, 3.3.3.3'), 2), '2.2.2.2');
  assert.equal(clientIp(req('3.3.3.3'), 2), '172.18.0.2'); // shorter than the proxy chain: not trusted
  assert.equal(clientIp(req(''), 1), '172.18.0.2');

  assert.equal(loadConfig({ STORAGE_DIR: '/nonexistent' }).trustedProxies, 0);
  assert.equal(loadConfig({ STORAGE_DIR: '/nonexistent', TRUSTED_PROXIES: '1' }).trustedProxies, 1);
  assert.equal(loadConfig({ STORAGE_DIR: '/nonexistent', TRUSTED_PROXIES: 'lots' }).trustedProxies, 0);
});

test('IPv6 addresses are counted by their /64, IPv4 addresses one by one', () => {
  assert.equal(limitKey('203.0.113.7'), '203.0.113.7');
  assert.equal(limitKey('::ffff:203.0.113.7'), '203.0.113.7'); // IPv4 through an IPv6 socket
  assert.equal(limitKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(limitKey('2001:0DB8:0001:0002::1'), '2001:db8:1:2::/64');
  assert.equal(limitKey('2001:db8:1:3::1'), '2001:db8:1:3::/64');
  assert.equal(limitKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(limitKey('::1'), '0:0:0:0::/64');
  assert.equal(limitKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(limitKey('64:ff9b::203.0.113.7'), '64:ff9b:0:0::/64');
  assert.equal(limitKey('not an address'), 'not an address');
  assert.equal(limitKey(undefined), '');
});

test('moving around inside one IPv6 /64 does not get a fresh failed-password counter', async (t) => {
  const app = await start({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1', appPassword: 'beans', trustedProxies: 1 });
  t.after(app.close);
  const guess = (address, password = 'guess') =>
    post(app.url, { images: [PHOTO] }, { 'X-App-Password': password, 'X-Forwarded-For': address });
  for (let i = 0; i < 10; i++) assert.equal((await guess(`2001:db8:1:2::${(i + 1).toString(16)}`)).status, 401);
  assert.equal((await guess('2001:db8:1:2:ffff:ffff:ffff:ffff', 'beans')).status, 429);
  // The /64 next door is somebody else.
  assert.equal((await guess('2001:db8:1:3::1')).status, 401);
});

test('wrong passwords from many addresses add up to a lockout for everyone', async (t) => {
  const app = await start({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1', appPassword: 'beans', trustedProxies: 1 });
  t.after(app.close);
  const guess = (address, password = 'guess') =>
    post(app.url, { images: [PHOTO] }, { 'X-App-Password': password, 'X-Forwarded-For': address });
  // One guess each from 100 addresses: none of them is near its own limit of 10.
  for (let i = 0; i < 100; i++) assert.equal((await guess(`198.51.${Math.floor(i / 250)}.${i % 250}`)).status, 401);
  assert.equal((await guess('192.0.2.1')).status, 429);
  assert.equal((await guess('192.0.2.2', 'beans')).status, 429); // the right password too, until the window passes
});
