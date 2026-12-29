# Deploying

These are the instructions for deploying the RecFlare infrastructure to Cloudflare.

## Why Cloudflare?

- **Makes it easy to mirror RecNet**
  Rec Room's backend is (was) a set of independent microservices, not one big monolith.
  Modeling each service as its own isolated Worker keeps RecFlare's structure close to
  the real thing — services scale,
  fail, and deploy independently — instead of collapsing everything into a single
  giant server.
- **It's free/cheap to run a lot of services.**
  Cloudflare Workers' free tier is keyed
  to usage, not to the number of Workers — so whether you deploy 1 service or all
  36, the baseline cost is the same. You only start paying once usage crosses the
  free-tier limits. Additionally for development or maybe a private instance, the cost
  is near zero when not in use.
- **Bundled Cloud CDN/Storage/SQL**
  Cloudflare offers several cloud services we can rely on so the microservices can remain
  stateless (effectively read-only). They are also scalable by default so we don't need to worry
  about adding more disk space or upgrading services. If we start outgrowing the limits of these,
  well, we'll cross that bridge when we get to it.
  - D1 (a SQLite-compatible distributed database)
  - R2 (service like S3 for mass file hosting)
  - KV (service to distributed offer key/value stores)
  - Durable Objects (for a notifications hub)

## Do I have to use Cloudflare?

Short answer, no. The services are plain [Hono](https://hono.dev) apps, so the request-handling
code isn't tied to Cloudflare and can be deployed to other hosting providers —
AWS, Vercel, Netlify, Fly.io, a plain Node/Bun server, and so on.

Long answer: the catch is everything _around_ the code. RecFlare leans on Cloudflare for the
deployment (Wrangler) and infrastructure layer — custom-domain routing per service, plus the
storage bindings (D1, KV, R2, Durable Objects) the workers use. On another
provider you'll need to provide equivalents (per-service routing, databases,
object storage, a pub/sub or WebSocket layer) and wire up the deployment yourself.

So for example if you wanted to run on Vercel, you'd have to swap out KV for Redis, which are very similar
services but would require small code changes.

## Prerequisites

**You must have all these requirements or RecFlare will not work!**

- node 24 (https://nodejs.org)
- pnpm (install with `npm install -g pnpm`)
- bun (https://bun.sh)
- jq/awk/sed (on Windows try `winget jq` etc.)
- A Cloudflare account with a zone (domain) you control, for deploying
- **For 2023:** A Photon Cloud Realtime and Voice account OR a custom Photon server (Luxon, OpenPhoton)
- **For 2025:** A Photon Cloud Realtime account AND a Tachyon server, which is a custom fork of Dissonance voice that Rec Room developed. See https://discord.com/channels/1524485206550118460/1544055485336915979
  If you don't provide a Tachyon server address during deployment, your server will still work but without voice.
- **For 2026:** A Tachyon server is required (`RECFLARE_TACHYON_HOST_PORT` in `.env`).

Cloudflare's free plan is good enough for testing (100k worker requests/day) but the
Rec Room client is very chatty. Frequent testing may exhaust that quota. The $5/month
Worker plan includes 10M requests/month.

See https://developers.cloudflare.com/workers/platform/pricing/#workers

## Getting Started

**WSL** is preferred for deploying if you are on Windows. Only Linux has been fully tested.

**Install dependencies:**

We use [Just](https://github.com/casey/just) for convenience. This will install all dependencies across the microservices.

```bash
just install
```

You do not have to use `just` but then you will have to run things manually with `pnpm`/`bun`.

**Configure your custom domain:**

Create a new .env file from the template:

```bash
cp .env.example .env
```

Edit `.env` and set `RECFLARE_DOMAIN` to your domain (or declare it with `export RECFLARE_DOMAIN=rec.example.com`)

Go through the rest of the file and set the variables as needed.

(Optional) - per-service subdomain overrides come from `RECFLARE_SUBDOMAINS`, a JSON
object keyed by each service's default subdomain (see `SERVICES.md`), e.g.
`'{"playersettings":"settings"}'`. A single entry both decides which host `just deploy`
puts that worker on and which host the `ns` discovery document advertises to the client,
so the two can't drift apart.

This is also how you merge two services together: `'{"moderation":"api"}'` points the
client's Moderation calls at the `api` worker (which is where the `/api/PlayerReporting/…`
routes already live) without deploying anything on `moderation.<domain>`. Redeploy `ns`
after changing it — `just deploy -F ns`.

**Create the storage resources:**

The workers bind Cloudflare storage primitives. Create them once against your
Cloudflare account, then record the IDs in `.env`. The committed `wrangler.jsonc`
files carry `"local"` placeholders; the real IDs are spliced in at deploy time, so
nothing in version control needs editing. Authenticate wrangler first
(`wrangler login`).

```bash
wrangler d1 create recflare
wrangler kv namespace create RECFLARE_MATCH_PRESENCE
wrangler kv namespace create RECFLARE_PLAYER_SETTINGS
wrangler secrets-store store create recflare --scopes workers
```

Take the IDs output from the commands and put them into `.env`. (or with CI: `RECFLARE_KV='{"RECFLARE_MATCH_PRESENCE":"<id>","RECFLARE_PLAYER_SETTINGS":"<id>"}'`)

The secrets store holds the shared `JWT_SECRET` HS256 signing key — every worker
binds it so tokens signed by `auth` verify everywhere. Record its id in `.env` as
`RECFLARE_SECRETS_STORE`, then set the key value once (all workers share it):

```bash
wrangler secrets-store secret create <store-id> --name JWT_SECRET --scopes workers --remote
```

The same store also holds `META_APP_SECRET`, the app secret from your app's page in
the Meta developer dashboard (developers.meta.com). Only the `auth` worker binds it,
and only to authenticate itself to Meta when validating a headset login's nonce —
unlike Steam's ticket, which verifies offline, a Meta login cannot be checked without
it. Create it too:

```bash
wrangler secrets-store secret create <store-id> --name META_APP_SECRET --scopes workers --remote
```

> ⚠️ Both secrets must **exist** in the store or `just deploy` fails on the `auth`
> worker — a binding to a missing secret is a deploy error. If you have no Meta app,
> create `META_APP_SECRET` with any placeholder value: Meta sign-ins then fail with a
> 500 ("Meta platform verification is not configured") and nothing else is affected.
> Steam and password sign-ins are unaffected either way. Put the real value in later
> with `wrangler secrets-store secret update` — no redeploy needed, the worker reads
> the secret per request.

`auth` also binds `STEAM_WEB_API_KEY`, a Steam Web API key (steamcommunity.com/dev/apikey).
It asks Steam when a Steam account was made, so a new account can't be created from a
Steam account younger than 30 days (`RECFLARE_MIN_PLATFORM_ACCOUNT_AGE_DAYS`). Same rule:
it must exist for `auth` to deploy. Any value that isn't a 32-hex-digit key, such as
`off`, leaves the Steam half of that check off. The Discord half needs no key.

```bash
wrangler secrets-store secret create <store-id> --name STEAM_WEB_API_KEY --scopes workers --remote
```

The `studio` worker binds one more, `CLOUD_BUILD_KEY`: the credential the Rec Room
Studio cloud-building host ([recflare/cloud-building](https://github.com/recflare/cloud-building),
its `STUDIO_WORKER_KEY`) presents to claim queued builds. Same rule — it must exist for
`studio` to deploy. Create it as the literal `off` to run without cloud builds; put a
long random string in later when you set up a build host, and give that host the same
string.

```bash
wrangler secrets-store secret create <store-id> --name CLOUD_BUILD_KEY --scopes workers --remote
```

The `ai` worker binds `ROOMIE_KEY_ENCRYPTION_KEY`, the key that seals each player's own
OpenAI API key for Roomie (saved from the account page; Roomie's voice conversation then
runs on it, billed to that player). Only `ai` binds it, so no other worker holds the key at
runtime, and a copy of the database alone reveals nothing usable. That is a convention of
the worker configs, not an access control: the secret sits in the store every worker
already binds, so any worker given the binding could open a stored key — don't add it to
another. Same rule — it must exist for `ai` to deploy. Give it 32 random bytes,
base64-encoded:

```bash
openssl rand -base64 32   # the value to paste
wrangler secrets-store secret create <store-id> --name ROOMIE_KEY_ENCRYPTION_KEY --scopes workers --remote
```

Any value that is not 32 base64 bytes (the literal `off`, say) switches the feature off:
players can't save keys and Roomie stays in its companion mode, with nothing else affected.

The value is a keyring, `<version>:<base64>` entries separated by commas, the first being
the one new keys are sealed with; a bare base64 value is version 1. To rotate it (after a
suspected leak, say), put a new entry FIRST and keep the old ones — `2:<new>,1:<old>` —
then drop the old entry once every stored key has been re-sealed: each is re-sealed under
the current version the next time its player starts Roomie. Losing an entry while rows
still use it makes those keys unreadable; their players just save them again.

The OpenAI Realtime model is not configured here: the game names it in each session
request, and the session token is minted for that model.

**Enable Email Sending** for the domain, so the workers can send the two emails they have:
`auth`'s password-recovery code ("Forgot password" in the game sends a six-digit code to
the address on the account, with a link to `www.<domain>/reset-password`) and `accounts`'
email-change confirmation (changing the address on an account sends a code to the current
address to approve it and then one to the new address to confirm it, each with a link to
`www.<domain>/confirm-email`).
Both workers bind Cloudflare Email Sending (`send_email` in their `wrangler.jsonc`, nothing
to splice in), but Cloudflare only delivers from a domain that has been onboarded — once
per account:

```bash
wrangler email sending enable <domain>
```

Emails come from `no-reply@<domain>`; set `RECFLARE_EMAIL_FROM` in `.env` to send from a
different mailbox or domain (that one must be enabled instead). Without this step the
workers still deploy and everything else works; a recovery request or an email change is
answered with "the email could not be sent", and the failure is logged.

Then apply the schema. `just migrate` will set up the database and populate it with data. This runs non-interactively, so be careful!

```bash
just migrate                 # migrate every worker that owns migrations
just migrate -F rooms        # or scope to one worker
```

### Using Turso instead of D1

The workers can run on a [Turso](https://turso.tech) (libSQL) database instead of D1,
with nothing else changing: same schema, same migrations, same workers. D1 stays the
default, so this is a switch, not a migration of the code. While it is on, `just deploy`
leaves the D1 binding off the workers — only the Turso database is attached, and the D1
database sits untouched in your account until you switch back or delete it. The
switch is two settings — the URL in `.env`, and the auth token in `.env.local`:

```bash
turso db create recflare
turso db show recflare --url          # -> .env:       RECFLARE_LIBSQL_DB_URL=libsql://...
turso db tokens create recflare       # -> .env.local: RECFLARE_LIBSQL_DB_AUTH_TOKEN=...
```

The token is a secret and `.env` is not the place for one: `.env.local` sits beside it at
the repo root, is gitignored, is read after `.env`, and stays on your machine when `.env`
is passed around (in CI, export the token as a secret instead). Whoever runs
`just deploy`, `just migrate` or a `--remote` operator command needs it.

With both set, `just migrate` applies the workers' migrations to that database (with
the same per-worker history tables wrangler keeps on D1), `just deploy` hands every
worker the URL as a var and the token as an encrypted worker secret, and the
`--remote` operator commands (`just admin`, `just catalog`) act on it. Local dev and
the tests keep using the local D1 regardless.

To carry an existing D1 database across, export it and load the dump before the
first `just migrate` — the dump includes the migration history, so nothing is
re-applied:

```bash
wrangler d1 export recflare --remote --output recflare.sql   # from any D1-backed app dir
turso db shell recflare < recflare.sql
```

To go back to D1, unset (or comment out) the URL and run `just deploy`, which binds D1
again (`RECFLARE_D1` must still be set). D1 holds whatever it held when you left it:
anything written to Turso since has to be carried back the same way it came. The
token secret is left on the workers and ignored without a URL; remove it with
`wrangler secret delete LIBSQL_DB_AUTH_TOKEN` per worker if you want it gone.

> ⚠️ The URL is one switch for the whole deployment. Deploy every worker after
> changing it: a worker left on the old database would be reading and writing
> different data from the rest.

### R2 and Durable Objects

You only have to create the buckets:

```bash
wrangler r2 bucket create recflare-cdn
wrangler r2 bucket create recflare-img
```

### Durable Objects

Nothing manual to do here. The object is created manually.

**Run the development microservices:**

> ⚠️ **Note:** This runs, but the name-server document still advertises the deployed
> hosts, not your local instances — so service discovery won't resolve locally.
> You can still call each service directly; each Wrangler instance runs on its own
> port. Maybe we can get this working somehow. @todo

```bash
just dev
```

## Deploy or upgrade all workers

This will deploy or upgrade all workers to respective endpoints (*.example.com)

It will additionally run any necessary DB migrations.

Deploying requires `wrangler` to be authenticated against your Cloudflare
account (`wrangler login`, or `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`
in the environment).

It requires the storage to be set up above, otherwise, deployments may fail.

You can always re-run it as often as you wish. DB migrations will only run once.

```bash
just install # Makes sure dependencies are up to date
just migrate # Runs DB migrations
just deploy # Deploy code
```

Optionally if you know there was only a change to a single service, you can use `just [migrate|deploy] -F econ` for example to only deploy the `econ` microservice.

## Tuning your server

A few gameplay/policy values are knobs rather than hardcoded constants, and they live in
the same `.env` you already created. `.env.example` carries each one commented out, set to
its built-in default: copy the lines you want to change into your `.env`, uncomment them,
edit the value, then re-deploy the worker that reads them.

| `.env` variable                          | Read by   | Default    | What it does                                                                 |
| ---------------------------------------- | --------- | ---------- | ---------------------------------------------------------------------------- |
| `RECFLARE_MAX_ACCOUNTS_PER_PLATFORM_ID`  | `auth`    | `3`        | Accounts one Steam-verified identity may create. `0` disables.               |
| `RECFLARE_MAX_ACCOUNTS_PER_IP`           | `auth`    | `3`        | Accounts one signup IP may create. `0` disables.                             |
| `RECFLARE_MIN_PLATFORM_ACCOUNT_AGE_DAYS` | `auth`    | `30`       | Minimum age of the Steam/Discord account behind a new account. `0` disables. |
| `RECFLARE_STEAM_PRIVATE_PROFILE_SIGNUP`  | `auth`    | `off`      | Whether a private Steam profile (no visible age) may sign up.                |
| `RECFLARE_STARTING_TOKENS`               | `econ`    | `10000`    | RecCenterTokens a new player is granted.                                     |
| `RECFLARE_MAX_UPLOAD_BYTES`              | `storage` | `67108864` | Maximum binary upload size; larger files receive HTTP 413.                   |
| `RECFLARE_ROOM_REDIRECTS`                | `match`   | unset      | Rooms to switch out on matchmake, e.g. `2=MyHub`.                            |
| `RECFLARE_PHOTON_REALTIME_APP_ID`        | `match`   | empty      | Your Photon Realtime app id. No app ships with recflare.                     |
| `RECFLARE_PHOTON_VOICE_APP_ID`           | `match`   | empty      | Your Photon Voice app id.                                                    |
| `RECFLARE_PHOTON_CHAT_APP_ID`            | `match`   | empty      | Your Photon Chat app id.                                                     |
| `RECFLARE_PHOTON_REGION`                 | `match`   | `us`       | Photon region every session is pinned to.                                    |

Then deploy just the worker that reads it:

```bash
just deploy -F auth
```

A line you leave out of `.env` keeps its default, so only copy over what you actually want
to change — and deleting a line you'd set restores the default on the next deploy. The same
`.env` feeds `just dev`, so a knob is configured once and behaves the same locally as it
does deployed.

Adding a knob of your own takes no changes to the deploy tooling. Every `RECFLARE_*` in
`.env` is handed to the workers as a variable under its unprefixed name — `RECFLARE_STARTING_TOKENS`
arrives as `STARTING_TOKENS` — so a new one only needs declaring in that worker's
`src/context.ts` and reading in its code. Every worker receives every knob and ignores the
ones it doesn't read, which is also how two services can share a value. (The domain and the
resource ids above are the exception: those configure the deploy itself and are never
passed to a worker.)

Both account caps are enforced on signup only, never on login — an existing account always
stays reachable no matter how many its owner has accumulated. The per-IP cap is the coarse
one: households, NAT and shared campus/mobile networks put many legitimate players behind a
single address, so raise it (or set it to `0`) if real players report being locked out.

> **Don't set these as Worker variables in the Cloudflare dashboard.** A deploy replaces a
> worker's variables wholesale, so a dashboard-set value is wiped by your next
> `just deploy`. `.env` is the durable place. Real secrets don't belong there either — they
> go in the Cloudflare Secrets Store, like the shared `JWT_SECRET` above.

### Signing up on the website (Turnstile)

Players get an account by launching the game, which needs no setup. The website can create
one too — that path has no platform identity behind it, so it runs behind a
[Turnstile](https://developers.cloudflare.com/turnstile/) bot check and is **closed until
you configure one**. Two steps, both one-time:

1. Create the widget: Cloudflare dashboard → **Turnstile** → **Add widget**, mode
   **Managed**, hostnames your domain (add `localhost` if you want it in `just dev` against
   real keys). It gives you a **site key** and a **secret key**.
2. Put both in the same Secrets Store the shared `JWT_SECRET` lives in — they're the switch
   that opens signup, and store values survive deploys:

   ```bash
   wrangler secrets-store secret create <store-id> --name TURNSTILE_SITE_KEY \
     --scopes workers --remote
   wrangler secrets-store secret create <store-id> --name TURNSTILE_SECRET_KEY \
     --scopes workers --remote
   ```

Then `just deploy -F www`. The site key is public — the browser needs it to render the
widget, and gets it from `GET /api/config` — but it lives next to its secret so signup is
configured in one place. The secret key never leaves the worker: `/api/signup` verifies the
token against Turnstile server-side before it calls `auth`.

Signup opens only when **both** resolve. With either missing, `/api/config` reports signup
closed (the site shows sign-in only) and `POST /api/signup` refuses — a missed step costs
you the signup form, never an unprotected one. That is also how you turn signup back off:
`wrangler secrets-store secret delete <store-id> --name TURNSTILE_SECRET_KEY --remote`,
then redeploy `www` (values are cached per isolate, so a warm worker keeps the old one
until fresh isolates start). For local dev, seed the same two names into the local store
from `apps/www` — Turnstile's documented always-passes test keypair
(`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`) works there without a
widget:

```bash
cd apps/www
printf '1x00000000000000000000AA' |
  wrangler secrets-store secret create local --name TURNSTILE_SITE_KEY --scopes workers
printf '1x0000000000000000000000000000000AA' |
  wrangler secrets-store secret create local --name TURNSTILE_SECRET_KEY --scopes workers
```

Both `auth` account caps above still apply on top of the bot check, and the per-IP one is
the only cap that can see a web signup.

`www` reaches `auth` through a **service binding**, not over `auth.<DOMAIN>`, so that the
player's real IP survives the hop: a Worker subrequest to the public hostname re-enters
the Cloudflare edge, which rewrites `CF-Connecting-IP` to Cloudflare's own address, and
`auth` would then record one shared `signupIp` for every web account and cap the whole
internet at three. Two consequences: **deploy `auth` before `www`** on a fresh account
(the binding refuses to resolve otherwise), and web accounts created before this change
carry that shared address as their permanent `signupIp` — harmless, but they are not
counted against any real network.

## Repository Structure

- `apps/` - The service workers, one deployable Worker per subdirectory. Each has
  its own `README.md`, `wrangler.jsonc`, `src/`, and tests.
- `packages/` - Shared libraries and configuration used across the workers.
  - `@repo/hono-helpers` - Hono framework utilities (logging, error handling).
  - `@repo/tools` - The `runx` CLI and the `bin/` scripts each worker's
    package.json delegates to, so build/test/deploy stays consistent.
  - `@repo/typescript-config`, `@repo/oxlint-config` - Shared TS and lint config.
- `turbo/generators/` - `turbo gen` templates for scaffolding new workers/packages.
- `Justfile` - Convenient aliases for common development tasks.

## Available Commands

This repository uses a `Justfile`. Run `just` (or `just --list`) to see every
command. Some key ones:

- `just install` - Install all dependencies.
- `just dev` - Start the dev server (context-aware: runs `bun runx dev`).
- `just build` - Build all workers.
- `just test` - Run tests (vitest).
- `just check` - Check code quality: deps, lint, types, format.
- `just fix` - Fix code issues: deps, lint, format, workers-types.
- `just deploy` - Deploy all workers to your domain.
- `just new-worker` (alias: `just gen`) - Scaffold a new service worker.
- `just new-package` - Scaffold a new shared package.
- `just update deps` - Update dependencies across the monorepo with syncpack.

For a single worker, scope with -F, e.g. `just deploy -F playersettings`.
