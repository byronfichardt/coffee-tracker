# Coffee Tracker

A small installable web app (PWA) for keeping track of the coffees you buy and
dialling in espresso with them.

- **Add a coffee** by tapping **+** and photographing the front and back of the
  bag. The photos are read by a vision model through OpenRouter and the details
  (name, roaster, origin, process, roast date, tasting notes and so on) are
  filled in for you to check.
- **Log brews** for each coffee: beans in, grind size, extraction time, optional
  yield, a 1 to 10 rating and an optional note. A new brew starts from the
  settings of your last one, and the best-rated recipe stays pinned at the top.
  The extraction time has a stopwatch, and the number can also be typed in or
  corrected by hand. When the coffee has a roast date, each brew also shows how
  many days off roast it was pulled ("Day 9"). A brew sheet with something in it
  (a running stopwatch included) asks before it is closed by a tap outside it,
  Escape or the back gesture, so a shot is not lost to a stray tap.
- **Get a suggestion for the next brew.** From the second brew on, each coffee
  shows a "Try next" recipe that changes one thing (grind first, then yield) in
  the direction your ratings point, with the reason. It is worked out from the
  brews you have logged, however you started them, so a shot counts as tried
  whether or not you tapped the button on the suggestion, and a yield a gram or
  so off still counts. The suggestion goes away when there is nothing new to
  try: after a 10, or once your last shot is already the dialled-in recipe. It
  comes back if that recipe later rates lower or you brew something else. It is
  worked out on the phone; see `public/suggest.js` for the rules. Settings
  has two facts about your grinder that the suggestion relies on: whether a
  higher number grinds coarser or finer, and how big one step on the dial is
  (it starts at "coarser" and steps of 1).
- **Tag how a brew tasted** (sour, bitter, balanced, weak, harsh). The tags are
  optional, show in the brew list and are part of the backup. Saving a sour,
  bitter, harsh or weak brew shows a one-line hint, and the tags on your best
  shot steer the suggestion: sour points to a finer grind or a longer shot,
  bitter or harsh to a coarser grind or a shorter one.
- **Mark a bag as finished** from its page when it is empty. It stays in the
  list with its brews, below the coffees still in use, and can be reopened.
- **Add a coffee you have had before** without photographing it again: on the
  new-coffee screen choose "Bought it before?" and pick it, or use "Bought it
  again?" on a finished coffee. The details and photos are copied to a new bag,
  you set the new roast date, and the first brew of the new bag starts from the
  best recipe of the last one. Each bag keeps its own brews and roast date.
- **Your data stays on your phone.** Coffees, brews and photos live in the
  browser's storage (IndexedDB). There are no accounts and no database. Settings
  has an export/import backup.

## Run it

```bash
cp .env.example .env      # add your OpenRouter key and an app password
docker compose up -d --build
```

The app is then on <http://localhost:8080>.

Or without compose:

```bash
docker build -t coffee-tracker .
docker run -d --name coffee-tracker -p 8080:80 \
  -e OPENROUTER_API_KEY=sk-or-... \
  -e APP_PASSWORD=something-long \
  -v coffee-tracker-storage:/storage \
  coffee-tracker
```

### HTTPS

Put it behind HTTPS on your server. Browsers only allow installing a PWA and
running its offline support on a secure origin (`localhost` is the one
exception).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | none | Enables reading bag photos. Without it the app works, but you type the details in. |
| `OPENROUTER_MODEL` | `google/gemini-3.5-flash-lite` | Any OpenRouter model that accepts image input. |
| `APP_PASSWORD` | none | Each device is asked for it once before the server will read photos, so nobody else can spend your OpenRouter credit. Photo reading stays off until it is set. Make it long and do not reuse one from elsewhere. |
| `ALLOW_NO_PASSWORD` | off | Set to `1` to read photos with no password. Only for a server nobody else can reach, such as your own machine; `npm run dev` sets it. |
| `DAILY_READ_LIMIT` | `100` | The most photo readings in any 24 hours, by everyone together. It bounds what a leaked password can cost. `0` means no limit. |
| `TRUSTED_PROXIES` | `0` | How many reverse proxies of your own are in front of the app: `1` behind kamal-proxy or another single HTTPS proxy, `0` when the app is reached directly. It decides where the app takes a visitor's address from. See [Rate limits and the visitor's address](#rate-limits-and-the-visitors-address). |
| `PORT` | `80` | Port the server listens on inside the container. |
| `STORAGE_DIR` | `/storage` | Where the optional `config.json` is looked up. |

The same keys can instead be placed in `/storage/config.json`, which is handy
when the host does not let you set environment variables. Environment variables
win when both are present.

```json
{
  "OPENROUTER_API_KEY": "sk-or-...",
  "APP_PASSWORD": "something-long"
}
```

Settings in the app shows whether photo reading is on and which model is used.
Every response carries a `Strict-Transport-Security` header, so a browser that
has reached the app over HTTPS once will not go back to plain HTTP for a year.
If the model id is wrong, adding a coffee shows OpenRouter's error message and
you can still fill the form in by hand.

### Rate limits and the visitor's address

The server reads at most 30 sets of photos per visitor in ten minutes, and locks
a visitor out for ten minutes after 10 wrong passwords. For that it has to know
which visitor is which.

- **Before version 1.3.0** the app identified each visitor by an address that
  the visitor's own device could make up. Someone guessing the app password
  could send a different fake address with every guess, so the "10 wrong guesses
  and you're locked out" rule never triggered for them.
- **Now**, with `TRUSTED_PROXIES=1`, the app takes the visitor's address from
  the proxy in front of it, which reports the real one and can't be faked by the
  visitor. Ten wrong guesses from the same person locks that person out,
  whatever they send. The Kamal deploy sets this in `config/deploy.yml`.
- With `0`, the default, the app uses the address of the connection itself.
  That is right when the app is reached directly. Behind a proxy every
  connection comes from the proxy, so all visitors would be counted as one.

Two more rules cover someone who has many addresses to guess from:

- An IPv6 address is counted by its /64, the block one home or server normally
  gets, so hopping between addresses inside it does not help.
- Wrong passwords from all addresses together are capped at 100 in ten minutes.
  Past that, every password is refused until the ten minutes are over, the right
  one included. So a sustained attack can keep you from reading bag photos while
  it lasts (the rest of the app is not affected), but it cannot guess faster
  than that.

Three more things protect the OpenRouter credit:

- **No password, no reading.** With a key but no `APP_PASSWORD` the server does
  not read photos at all, and says so in its log and in Settings.
- **A daily cap.** At most `DAILY_READ_LIMIT` readings (100 unless you change
  it) are sent to OpenRouter in any 24 hours, whoever asks. After that the app
  says so and you fill the details in by hand.
- **A limit on the key itself.** Give the OpenRouter key its own credit limit in
  your OpenRouter account. That holds even if everything here fails.

The counters live in the server's memory, so a restart or a deploy sets them
back to zero.

**With a CDN in front as well** (Cloudflare or similar, proxying to
kamal-proxy), two things have to change together, or every visitor is counted
as the CDN: set `forward_headers: true` under `proxy` in `config/deploy.yml`, so
kamal-proxy keeps the address the CDN reports, and set `TRUSTED_PROXIES` to `2`.
This setup has not been tried with this app.

## Deploying with Kamal

The app is deployed with [Kamal](https://kamal-deploy.org); the setup is in
`config/deploy.yml`. Kamal builds the image, pushes it to `ghcr.io`, and runs it
on the server behind kamal-proxy, which terminates HTTPS for the host named
under `proxy.host` (Let's Encrypt certificate) and checks `/up`.

It needs three secrets, which Kamal reads from `.kamal/secrets`. That file is
not committed; create it locally:

| Secret | What it is |
| --- | --- |
| `KAMAL_REGISTRY_PASSWORD` | A GitHub token that may write packages, for pushing the image to `ghcr.io`. |
| `OPENROUTER_API_KEY` | The OpenRouter key for reading bag photos. |
| `APP_PASSWORD` | The password each device is asked for before the server reads photos. |

```bash
# .kamal/secrets - take the values from your shell, a password manager, or an untracked env file
KAMAL_REGISTRY_PASSWORD=$KAMAL_REGISTRY_PASSWORD
OPENROUTER_API_KEY=$OPENROUTER_API_KEY
APP_PASSWORD=$APP_PASSWORD
```

Then, from the repository:

```bash
kamal setup     # first time on a server: installs Docker and the proxy, then deploys
```

```bash
kamal deploy    # every later release
```

The plain settings (`PORT`, `STORAGE_DIR`, `TRUSTED_PROXIES=1` for kamal-proxy)
are in `config/deploy.yml` under `env.clear`. No volume is mounted: the server
keeps no data, everything is on the phones. To deploy somewhere else, change
`servers`, `proxy.host`, `image` and the registry user in that file.

## Deploying with ONCE

The image also follows the ONCE conventions: it serves HTTP on port 80, answers
the health check at `/up`, and keeps its only persistent file in `/storage`.
Because ONCE passes a fixed set of environment variables, use
`/storage/config.json` for the OpenRouter key, the app password and
`TRUSTED_PROXIES` (`1`, as ONCE also puts a proxy in front).

## How it is built

- `server.js` is a dependency-free Node server. It serves `public/` and exposes
  `POST /api/extract`, which forwards one or two photos to OpenRouter and returns
  the extracted fields. The API key never reaches the browser. The endpoint is
  rate limited per IP, and wrong passwords lock an IP out for a while; see
  `TRUSTED_PROXIES` above for where that IP comes from.
- `public/` is the app: plain HTML, CSS and ES modules, no build step. Photos
  are downscaled on the phone before they are stored or sent.
- `public/sw.js` caches the app shell so it opens offline. Adding a coffee from
  photos needs a connection; everything else works without one.

## Development

```bash
OPENROUTER_API_KEY=sk-or-... npm run dev   # http://localhost:8080
npm test
```

Needs Node 20 or newer. There is nothing to install for running the app or
`npm test`, which covers the server and the suggestion and date rules.

The browser tests in `e2e/` drive the app itself in headless Chromium at phone
width: the brew sheet (closing with unsaved work, failed saves, double taps),
days off roast, the backup date in Settings, finished bags and adding a coffee
bought before. They are the only thing with a dependency, Playwright:

```bash
npm install
```

```bash
npx playwright install chromium   # once
```

```bash
npm run test:e2e
```

Run them after changing anything in `public/`.

## Backups

Browsers can clear a site's storage, most often on iPhones when a site that has
not been added to the home screen goes unused for a few weeks. Install the app
to the home screen and use **Settings → Export backup** occasionally. Settings
shows when a backup was last exported from the device and nudges you when that
is more than four weeks ago (or never). If the browser has not marked the
storage as persistent, Settings also has a button to ask it to; browsers mostly
agree once the app is installed. Importing a backup merges it into whatever is
already on the device.
