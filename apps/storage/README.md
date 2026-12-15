# storage

A Cloudflare Workers application using Hono

## Development

### Run in dev mode

```sh
pnpm dev
```

### Run tests

```sh
pnpm test
```

### Deploy

```sh
pnpm turbo deploy
```

## Studio uploads

Studio uploads need Studio access: a token carrying `betastudio`, which `auth` stamps
for an account holding that role or a Discord role named in `RECFLARE_STUDIO_ROLLOUT`.
That covers `POST /upload/unityassets` and the Studio types on `POST /upload`
(RoomUnityAsset 9, UnityAsset 10, Avatar 13, AvatarUnityAsset 14); anyone else gets a 403. Staff
roles do not imply it.

An Image (FileType 3) on `POST /upload` — the website's picture upload — is also held to
`RECFLARE_MAX_API_UPLOAD_BYTES`, the image limit `api` enforces on game photos, and gets a
413 above it (never above `RECFLARE_MAX_UPLOAD_BYTES`; staff are exempt, as from that one).

A caller a ban reaches — its own, or by the evasion matching `BAN_EVASION_MATCH` leaves
on — is refused every upload on both routes with a 403, before the body is read.

`POST /upload/unityassets` accepts authenticated repeated multipart file parts,
including the gzip-compressed multipart requests sent by Studio. It returns one
`{ Filename, Hash }` per part in request order. `Hash` is base64 SHA-256;
`Filename` matches the SDK's content-addressed source manifest: unsigned
little-endian SHA-256 encoded as base36, padded to 50 characters and truncated to
its first 40. Retrying identical content therefore returns the same names.
Source bytes are stored under `unityasset/<Filename>` for CDN GET/HEAD readback.

`POST /upload` also decodes gzip multipart bodies for Studio manifests and room
saves. Malformed compression/forms return 400; unsupported encodings return 415.
Expanded request bodies are bounded before form parsing (with 64 KiB for the
multipart envelope), then the configured file-size limit is checked. Existing
staff size exemptions on the single-file route are preserved.

## The `file` table

Every upload stored through this worker is a row on the `file` table
(`apps/storage/migrations/`): the object key, the account that uploaded it, the name
they gave it, its content type and size. `kind` is the folder it landed in (`room`, `image`,
`invention`, `unityasset`, `video`, …). `POST /upload` and `POST /upload/unityassets` write the row
after the object is stored; if that write fails the upload still succeeds and the failure is
logged. A row is an upload, not an object: a Studio source file is named by its hash, so the same bytes
uploaded again — by anyone — write the same key and get a row each (`key` is indexed, not unique). Files stored before this was added have no row.

## Developer video uploads

`POST /upload/video` (developer tokens only) takes `{ "filename": "intro.mp4" }` and answers
`{ uploadUrl, key, contentType, expiresIn }`: a presigned `PUT` for the `recflare-cdn` bucket,
valid for 15 minutes, that the browser sends the file to directly, so a large video never passes
through the worker. The `Content-Type` is chosen from the extension (`.mp4`, `.m4v`, `.webm`,
`.mov`) and bound into the signature, so the `PUT` must send exactly `contentType`. The key is
`video/<name>-<8 hex>.<ext>`; reusing a filename never replaces another upload. The `cdn` worker
serves it at `/video/<name>`.

Signing needs an R2 API token (the `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` Secrets Store
bindings) and the account id (`RECFLARE_R2_ACCOUNT_ID`). Until they are set the route
answers 503.

Each issued URL is a row on the `file` table (`apps/storage/migrations/0001_file.sql`): the key,
the account it was issued to, and the name they gave the file. Because the file never passes
through the worker, the page follows its `PUT` with `POST /upload/video/complete` `{ key }`, which
finds the object in the bucket and stamps the row with `uploaded_at` and its `size`. A row with
neither is an upload that was started and never finished (or whose page closed first).

`GET /files` lists the caller's own videos and `DELETE /files/:id` takes one down — both
developer-only and scoped to the caller and to `kind = 'video'`: the other kinds on the table are
referenced by rooms, images and inventions and are not deletable here. The list checks the bucket for any upload that was never
confirmed, so a file whose page closed early still shows up. A delete removes the object and keeps
the row, stamped `deleted_at`. The `cdn` serves videos with a 30-day `Cache-Control`, so a copy
already cached at the edge or in a browser can outlive the object.

### CORS

The route itself answers CORS like every other route here (`withDefaultCors`: any origin, with
`Authorization` and `Content-Type` allowed), so the page can call it. The `PUT` is different: it
goes to R2's own endpoint (`<account id>.r2.cloudflarestorage.com`), not to this worker, so no
worker code can add headers to it — the bucket has to allow it. Set that once per bucket with
Wrangler, from a file `cors.json`:

```json
{
  "rules": [
    {
      "allowed": {
        "origins": ["https://<your website origin>"],
        "methods": ["PUT"],
        "headers": ["content-type"]
      },
      "maxAgeSeconds": 3600
    }
  ]
}
```

```sh
wrangler r2 bucket cors set recflare-cdn --file cors.json
```

The rule has no effect on reads, and `cdn` serves the files as before. Setting it replaces the
bucket's whole CORS configuration, so merge in any rules it already has.
