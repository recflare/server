# api

Game API Worker served on the `api` subdomain. A Hono app serving the game's
API surface. Database-backed queries and on-disk JSON files are stubbed for now
— no real bindings yet.

## Behavior

- **Auth-gated routes** validate the Bearer JWT issued by the `auth` worker
  (same dev secret, see `src/jwt.ts`) and 401 when it's missing/invalid.
- **API-owned uploads** enforce `MAX_API_UPLOAD_BYTES` (`RECFLARE_MAX_API_UPLOAD_BYTES` in `.env`) per file (64 MiB
  by default) before copying a parsed file into an `ArrayBuffer` or writing it to R2.
- **Static data** is served verbatim:
  - `src/default-avatar-items.ts` → `GET /api/avatar/v4/items`
  - `src/default-settings.ts` → `GET /api/settings/v2`
- **DB-backed reads** return empty collections / not-found.
- **File-backed reads** return empty placeholders, each marked `TODO: hydrate`
  in `src/api.app.ts` (Workers have no filesystem — these will move to a binding
  or inline JSON later).

## TODO before production

- Wire a DB binding (D1/DO) for rooms, avatars, settings, gifts, balances, etc.
- Hydrate the `TODO: hydrate` endpoints with real config/JSON.
- Move the JWT secret to a shared secret binding (shared with `auth`).
- Persist uploads from `POST /api/images/v4/uploadsaved` (e.g. R2).

## 2026 DormRoom exit

For build `20260323.14`, the game-config response directs the DormRoom exit to
`^RecCenter` and supplies both the sign text and the interaction label. Older
builds keep their archived catalogs.

On a server dedicated to this build, optionally set the API Worker variable
`RECFLARE_BOOTSTRAP_GAME_CONFIG_BUILD` to `20260323`. This also supplies the 2026
catalog before login, when the dorm-exit controller can initialize and retain
its initial defaults. A valid token's build takes precedence. Unset or unsupported
values retain the legacy pre-login catalog; no deployment setting is enabled by
default. This setting selects configuration only and does not grant login access.
