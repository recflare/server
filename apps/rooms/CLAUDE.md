<client-contract-notes>
- A room's `LoadScreens` (`rooms`: `PUT /rooms/:id/loadscreen`) is an array — the
  client's parser wants one — but the client renders only the FIRST entry and only ever
  posts one. So the endpoint REPLACES the list rather than appending: an appended screen
  sits unreachable behind the old one and setting a load screen looks like it did
  nothing. Keep the array shape for eventual multi-screen support.
- Every subroom mutation (`rooms`: create, delete, `/subrooms/:sid/clone`,
  `/subrooms/:sid/accessibility`, `/subrooms/:sid/publish_save`) answers
  `{ success, error, value }` with the whole updated ROOM — the client re-renders the room
  from `value`. Notably `value` is the room even for `clone`, whose product is a new
  SUBROOM; only the room-level `POST /rooms/:id/clone` returns the thing it created.
- The room save (`rooms`: `POST /subrooms/:sid/data`) is the ONE exception to that shape:
  `value` is `{ room, subRoomDataSave }`, and `error` is NULL rather than `""`. The
  `subRoomDataSave` is camelCase with a different field set from the PascalCase
  `CurrentSave` embedded in the room (no moderation state or asset arrays;
  version fields are camelCase, alongside `unityAsset`/`unityAssetHash`). Keep the projections distinct.
- A subroom's saved scene loads from `CurrentSave.DataBlob` (`rooms`: `GET /rooms/:id`),
  NOT the flat `DataBlob` on the subroom — a subroom with no `CurrentSave` silently loads
  nothing. The key must be present (null before the first publish); read it via
  `subRoomDataBlob()` so `match`/`auth` instance payloads resolve it the same way.
- A room save (`rooms`: `POST …/subrooms/:sid/data`) publishes only when the body says
  `AutoPublish: true`; otherwise it STAGES onto `StagedSubRoomDataSaveId` and leaves
  `CurrentSave` alone, so players keep loading the last published version until the owner
  posts `…/subrooms/:sid/publish_save` with `subRoomDataSaveId=<id>`. DORMS always
  publish: no publish step exists in the client for them. Saves live in the
  `subroom_save` table with globally-unique ids (a bare id has to resolve —
  `StagedSubRoomDataSaveId` carries no subroom context), and nothing is overwritten, so
  `…/saves` is real history and `publish_save` doubles as restore-a-save. There
  is no `GET …/subrooms/:sid/data`; only the POST (the room save) exists on that path.
  `GET …/saves/:saveId` is the detail behind a list row, under the same gate, and a
  PASCALCASE row like the list serves — NOT the camelCase projection the room save's
  response uses (served that, the client showed a save with every value missing). It
  differs from the list row only in how it names bundles: dependency entries in `UnitySubAssets`
  are `{ UnityAssetId, UnityAsset, UnityAssetHash }`, the main bundle appears only at top-level
  `UnityAsset`/`UnityAssetHash`, and there is no `Tags`. Three shapes of one save; keep
  them straight.
- The save reads (`rooms`: `…/saves`, `…/saves/no_unity_assets` and `…/saves/:saveId`) are
  auth-gated and readable by the room's creator, a CO-OWNER, anyone whose live `presence`
  row puts them in that room, or STAFF (a `developer`/`moderator` token). They list
  unpublished staged saves, so they aren't public; but a co-owner opens the save history from
  the room's settings without being in the room (creator-only showed them the buttons and a
  list that 403'd), and a visitor resolves which version an instance is running from this
  list, so managers-only locks them out of loading the room. The presence grant expires with
  the presence row. The client reads `…/saves/no_unity_assets` BEFORE it matchmakes a private
  instance, when the caller has no presence in the room yet, so presence alone cannot let a
  non-owner create one: a developer creating a private instance of a room they hold no role
  on was 403'd there until staff were let through.
- A room save writes ONLY to the subroom and its save row — never to the room. Everything
  the body carries describes that one revision: `Description` is the save comment shown in
  `…/saves`, and `PersistenceVersion`/`InventionUsage` describe the scene just saved (the
  latter lives on the SUBROOM). The room's public description is `PUT /rooms/:id/description`'s
  alone; copying the save comment onto `room.Description` (as this once did) silently
  replaces the room's description every time someone saves.
- `unity_asset` holds two kinds of bundle under one shape: Rec Room Studio builds (UGC, the
  `studio` worker writes them, filenames `studio/<roomId>/…`) and FIRST-PARTY bundles captured
  from the official game and loaded by hand (`unity/<roomId>/…`). Only the Studio ones may be
  folded onto `CurrentSave.UnitySubAssets` (`rooms`: `GET /rooms/:id`, the save reads) —
  `attachStudioUnityAssets` filters on `isStudioBundleFilename`. The 2025 client resolves a
  first-party bundle through `POST /unity_assets/baked/bulk` (which serves both kinds); handed
  it inline in the five-key `{ Target, Version, Filename, Hash }` shape it takes that instead,
  cannot name the file (its decoder wants `UnityAsset`/`UnityAssetHash`), and the room loads
  nothing. Every imported first-party room broke when the splice moved from the Studio-only
  table to `unity_asset`, with every response looking correct.
- Accessibility is sent as the `RoomAccessibility` enum NAME on
  `rooms` `PUT /rooms/:id/subrooms/:sid/accessibility` (`accessibility=Private`), not the
  ordinal the room-level `/rooms/:id/accessibility` takes. The enum has five members
  (Private, Public, Unlisted, Dev_only, Dev_Unlisted); parse via `parseAccessibility`,
  which accepts either form.
</client-contract-notes>
