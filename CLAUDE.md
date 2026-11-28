<cloudflare-workers-monorepo>

<title>Cloudflare Workers Monorepo Guidelines for Claude Code</title>

<commands>
- `just install` - Install dependencies
- `just dev` - Run development servers (uses `bun runx dev` - context-aware)
- `just test` - Run tests with vitest (uses `bun vitest`)
- `just build` - Build all workers (uses `bun turbo build`)
- `just check` - Check code quality - deps, lint, types, format (uses `bun runx check`)
- `just fix` - Fix code issues - deps, lint, format, workers-types (uses `bun runx fix`)
- `just deploy` - Deploy all workers (uses `bun turbo deploy`)
- `just preview` - Run Workers in preview mode
- `just new-worker` (alias: `just gen`) - Create a new Cloudflare Worker
- `just new-package` - Create a new shared package
- `just update deps` (alias: `just up deps`) - Update dependencies across the monorepo
- `just update pnpm` - Update pnpm version
- `just update turbo` - Update turbo version
- `bun turbo -F worker-name dev` - Start specific worker
- `bun turbo -F worker-name test` - Test specific worker
- `bun turbo -F worker-name deploy` - Deploy specific worker
- `bun vitest path/to/test.test.ts` - Run a single test file
- `pnpm -F @repo/package-name add dependency` - Add dependency to specific package
</commands>

<architecture>
- Cloudflare Workers monorepo using pnpm workspaces and Turborepo
- `apps/` - Individual Cloudflare Worker applications
- `packages/` - Shared libraries and configurations
  - `@repo/oxlint-config` - Shared oxlint configuration
  - `@repo/typescript-config` - Shared TypeScript configuration
  - `@repo/hono-helpers` - Hono framework utilities
  - `@repo/tools` - Development tools and scripts
- Worker apps delegate scripts to `@repo/tools` for consistency
- Hono web framework with helpers in `@repo/hono-helpers`
- Vitest with `@cloudflare/vitest-pool-workers` for testing
- Syncpack ensures dependency version consistency
- Turborepo enables parallel task execution and caching
- Workers configured via `wrangler.jsonc` with environment variables
- Each worker has `context.ts` for typed environment bindings
- Integration tests in `src/test/integration/`
- Workers use `nodejs_compat` compatibility flag
- GitHub Actions deploy automatically on merge to main
- Changesets manage versions and changelogs
</architecture>

<game-clients>
Supported client builds live in `SUPPORTED_GAME_VERSIONS`
(`packages/domain/src/presence-db.ts`); `GAME_VERSION` is the default the stack targets.
Those lists are DEFAULTS: the `SUPPORTED_GAME_VERSIONS` and `ROLLOUT_GAME_VERSIONS` worker
vars (`RECFLARE_*` in `.env`, reaching every worker) override them — read through
`supportedGameBuilds(env)` / `rolloutGameBuilds(env)`, never the constants, in anything
that gates on "is this build served / under rollout" (`auth` tokens, `api` versioncheck,
`match` rollout voice pool). A build outside the supported set is told to update by `api`
AND refused a token by `auth`; a rollout build is always served, but gated to staff and
Discord roles until `ROLLOUT_GAME_VERSIONS=off`. The rollout VOICE pool
(`TACHYON_HOST_PORT_ROLLOUT`) follows that list by default but `TACHYON_ROLLOUT_GAME_VERSIONS`
overrides it (`tachyonRolloutGameBuilds` in `match`), so a build can stay on its own Tachyon
servers after its rollout ends.

- `20230414` — default, official. Manifest `7859140924515540835` (2023).
- `20250718` — beta, official (the `20250718.01` client). Manifest `1151455856673601091`;
  reaches this server via the [patch-2025](https://github.com/recflare/patch-2025) patch.
- `20260323` (`20260323.14`), `20250424` (`20250424.01`), `20231207`, `20230616` — alpha.

A client reports `YYYYMMDD[.NN]`; the `.NN` is a same-day point release of the same build
and decides nothing. `gameBuild` strips it, the lists above hold bare dates, every gate
compares builds (`validateAndGetBuild` in `@repo/jwt` is the token form), and the
`room_instance` key is stored as the build so `20250718.01` and `20250718.2` share a
session. The token's `rn.ver` and presence's `appVersion` still echo the client's full
version. Builds order as plain strings; several surfaces gate on "newer than `20230414`"
(econ storefront catalog, `api` event tags, `rooms` featured rooms) rather than on an
explicit list.
</game-clients>

<code-style>
- Use tabs for indentation, spaces for alignment
- Type imports use `import type`
- Workspace imports use `@repo/` prefix
- Import order: Built-ins → Third-party → `@repo/` → Relative
- Prefix unused variables with `_`
- Prefer `const` over `let`
- Use `array-simple` notation
- Explicit function return types are optional
</code-style>

<client-contract-notes>
Response shapes the Rec Room client depends on. These were found by watching the live
client, not by reading a spec: when one is wrong the client renders nothing or hangs
rather than erroring, so tests won't catch a regression. Don't "clean up" an
inconsistency here without checking the client first.

- Player image lists (`api`: `/api/images/v5|v4/player/:id`, `/api/images/v3/feed/player/:id`)
  must use the `toImagesPlayer` projection — `Id` → `SavedImageId`, `Type` →
  `SavedImageType`, no `TaggedPlayerIds`. Serving the raw `SavedImage` renders blank
  thumbnails.
- The room photo feed (`api`: `/api/images/v4/room/:roomId`) serves the raw `SavedImage`
  and displays correctly. It is deliberately NOT projected — do not unify these two.
- A club's `AdditionalImages` (`clubs`) is an array of whole `SavedImage` records, not
  image names — a bare string array fails the client's parser ("expected '{'"). The list
  is packed: removing an image shifts the rest up, never leaving a blank slot.
- A room's `LoadScreens` (`rooms`: `PUT /rooms/:id/loadscreen`) is an array — the
  client's parser wants one — but the client renders only the FIRST entry and only ever
  posts one. So the endpoint REPLACES the list rather than appending: an appended screen
  sits unreachable behind the old one and setting a load screen looks like it did
  nothing. Keep the array shape for eventual multi-screen support.
- Endpoints the client re-renders from must return the updated entity, not
  `{ error, success, value: null }` — e.g. `clubs` `PUT /club/:id/clubhouse` left the old
  clubhouse on screen until it answered the full details envelope.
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
- Matchmaking (`match`: `/matchmake/room/:roomId/:subRoomId`) always serves the PUBLISHED
  `CurrentSave` blob, creator included. Joining a private instance, the client itself asks
  the owner whether to load the latest or the published version and resolves it from the
  `/subrooms/:sid/saves` list — the matchmake call is identical either way. Don't make
  this server-side: it would put two people in one instance on different versions.
- A balance lives in a `(CurrencyType, Platform)` BUCKET and the client shows the SUM of the
  buckets, so `Platform` is a balance's identity, not a label. This server uses exactly one
  bucket per currency — `ALL_PLATFORMS`, -2 `NonPurchasedNotUsableInP2P` — and every surface
  must name it: the balance DTO (`econ`: `GET /api/storefronts/v4/balance/:type`), the
  `BalanceType` the storefront bodies echo, and the `Platform` on every `StorefrontBalance*`
  socket frame. Two traps, which produced two "balance doubling" bugs that both looked like
  the frames being additive when they are not:
  - Each frame SETS the bucket it names to an absolute value — `Balance` is the RESULTING
    TOTAL, never the change (`StorefrontBalancePurchase`'s `Delta`/`BalanceAddType` are
    display-only; the client logs them and stores `Balance` outright). Send a change and the
    balance becomes that change. Being absolute, a frame is idempotent: re-sending one, or
    racing a `GET /balance`, cannot drift the total, so the player reading the HTTP response
    for the same change gets a frame too.
  - The bucket key on the wire is `Platform`. The client's property is named `BalanceType`
    but carries a `[DataMember]` rename, and its decoder drops unknown members silently, so
    a frame saying `BalanceType` lands in `Platform` 0 (`SteamPurchased`) and adds a phantom
    balance to the real one — 10,000 tokens + a 250 reward read 20,250. Sending a real-but-
    different platform does the same: `Platform: RecNet` on a buy showed 34,100 to a player
    who spent 900 of 17,500, then 33,200 once the body's -900 reached the true bucket.
  The payload shapes are recovered from the client's own decoder in
  `apps/notify/src/notification-payloads.ts` — build frames against those interfaces (econ
  does) so a renamed key fails the build instead of silently vanishing on the wire.
- Every matchmake response (`match`: `/matchmake/*`, refusals and the ban middleware's
  included) must echo the request's `CorrelationId` back as `correlationId` — the client
  tags each attempt with a GUID and fails with "Unable to connect to game session" if it
  can't match the response to the attempt. A request that names none gets the all-zero
  `Guid.Empty` rather than null: the client's field is a non-nullable Guid. The code is
  served under TWO names, `result` (what the client reads) and `errorCode` (what this
  server has always sent); they are the same number and must never disagree, which is why
  everything answers through `matchmakeResult` rather than building the envelope by hand.
- What PLAYS a cheer on the cheered player's client is a `MessageReceived` frame carrying a
  Message of type 50 `PlayerCheer` (51 `PlayerCheerAnonymous`, `FromPlayerId` 0, when the
  body says `Anonymous`) with `Data` = the category as a string — the same frame every
  reference server (meownet-api, DorkNet, E12354) sends. `ReputationUpdate` alone refreshes
  the counters and shows nothing: the cheer "worked" server-side and nobody saw it. The
  `ReputationUpdate` frames the cheer (`api`: `POST /api/PlayerCheer/v1/create`) sends are
  the RECORD, trimmed — `IsCheerful` (a profile flag, always true) and `SelectedCheer` (the
  cheer pinned via `POST /api/PlayerCheer/v1/SetSelectedCheer`, stored on `reputation`) come
  off the row exactly as the DTO serves them. This server once overrode both per frame to
  "play" the cheer; no reference does, and it played nothing.
- A cheer is a thing that happens in FRONT of people, so the `ReputationUpdate` naming the
  cheered player goes to everyone in the room instance, not just the two players. The
  cheered player gets it durably (their counters moved); the rest of the room gets it
  ephemerally. The audience comes from the giver's live `presence` row, NOT the body's
  `RoomId`, which is accepted and unused. Neither `RoomId` nor `Anonymous` is stored.
- The cheer's reply is `{ Success, Message }` — PascalCase, with `Message` NULL on success.
  That is NOT the lowercase `{ success, error: "" }` envelope the reports and warnings use;
  the two live side by side in the same worker and must not be unified.
- A Message's `Data` (every `MessageReceived` frame) is a STRING on the wire, so a payload
  with structure to it goes in ESCAPED — `"Data": "{\"PlayerId\":\"205\"}"`, never a nested
  object. An object there does not degrade: the client's decoder rejects it outright
  (`expected:'String Begin Token', actual:'{'`) and loses the whole notification, not just
  the field. Bites a chat message's `Contents` the same way.
- The vote-to-kick frame (`api`: `POST /api/PlayerReporting/v3/voteToKick`) carries the player
  being VOTED ON as the Message's `FromPlayerId` — not the caller, whom nothing on the frame
  names — because the client raises its prompt about whoever that field names. Sending the
  voter asks the room to kick the player who called the vote. Its `Data` is the posted
  `Reason` as PLAIN TEXT (`Inactive in games (AFK)`), which is the text the prompt shows: it
  once carried an escaped `{ PlayerId, Response, GameSessionId }`, and players saw that JSON
  printed where the reason belongs. `Data` is still a string on the wire — that part of the
  rule above holds; a reason simply needs no escaping to satisfy it.
- Leaderboard `Rank` (`leaderboard`: `GetRanks`, `GetNearbyScores`, `GetPlayerRank`) is
  0-BASED — the client adds one before it draws, so a `Rank` of 1 shows in game as second
  place and the top of a board must be 0. Its own slice says the same: it asks for the first
  ten rows as `RankStart` 0, `RankEnd` 9, both inclusive, so reading them as 1-based also
  serves nine rows starting at the runner-up. The unranked sentinel stays a big number
  (99999) precisely because 0 is now a real rank, first place.
- A custom avatar item (`api`: `custom_avatar_item`, every `/api/customAvatarItems/*` read) is ONE
  record for two kinds of thing. A player-made shirt has `BaseAvatarItemId`/`BaseAvatarItemColor`
  and a design PNG (`DesignFilename`, `ThumbnailImageFilename`) and an empty `CurrentSaves`; a
  FIRST-PARTY item (imported from the official export, Coach-authored, its own `OutfitType`) has
  those four NULL and is rendered from `CurrentSaves` — one built Unity assetbundle per
  `BodyType`, which the client picks by the wearer's body. The row is the record as JSON, so an
  import is the export verbatim except that `CreatorAccountId` is forced to 1, the Coach — which
  is what files it as stock content and whom a sale pays — and each save's `ThumbnailFileName`
  is put under `avatar/`, where this server serves it from (`just cai-load` loads it;
  `apps/api/scripts/import-custom-avatar-items.ts` writes a migration; re-importing an id
  replaces it). The export's `Price` is mostly 0, and a purchase charges the record's `Price`,
  so first-party prices are written into the export from the storefront dump
  (`apps/econ/static/db/Watch_EnumValue_3.json`, joined on
  `AvatarItemInfo.DownloadableAvatarItemId`) by `apps/api/scripts/price-custom-avatar-items.ts`
  before loading. That script also replaces the export's `Name` with the dump's `FriendlyName`
  (the export often has the asset's machine name, e.g. `AnimeFiendHunter_Shirt`, and the client
  shows `Name`). Every row names the `CurrencyType` its `Price` is in as a server-side
  `PurchaseCurrencyType`: 2 (tokens) on everything the token store sells, and the token store
  (search, featured, hot) lists ONLY those (`TOKEN_PURCHASABLE`) — so every write must set it
  (the creates do; 0036 backfilled older rows). A TICKET REWARD — an item the
  `storefronts/sf*.json` dumps sell only for a game's own currency (Laser Tag tickets 1, Lost
  Skulls gold 100, Dracula silver 101) — gets that currency and `Price` from the LOAD
  (`withStorefrontCurrency`), which keeps it out of the token store and `econ`'s bag, while
  `bulk`/owned still resolve it so an earned one renders. Serve both through one shape: the shirt carries
  empty `CurrentSaves`/`Tags` and null `CustomBadgeMetadata`, never a missing key. The saves
  name their assetbundles and thumbnails by bare filename; storing the record does nothing
  about serving those files.
- An assetbundle is built PER UNITY TARGET, and the client names the one it wants as
  `unityAssetTarget` on every custom-avatar-item read (0 PC/Windows, 2 Android/Oculus — the
  rest unobserved; a query param on the GETs, a FORM field on `POST …/v1/bulk`). The row stores
  the bare PC names; a caller asking for 2 is served `UnityAsset`/`UnityAsset2` under `quest/`
  (`toQuestCustomAvatarItem`), fetched from the cdn as `/avatar/quest/<name>.assetbundle`.
  Every read a Quest renders from has to make the switch — `api` search and bulk, AND `econ`
  `GET /econ/customAvatarItems/v1/owned`, which the client reads FIRST and renders worn items
  from: with only `api` switched the Quest kept downloading PC bundles. The load BLANKS each
  save's `UnityAssetHash`/`UnityAsset2Hash` (`""`, null stays null): the export's are the PC
  builds' hashes, one stored save serves both targets, and the client refuses a download that
  fails the hash it was given but skips the check on an empty one.
- Buying a custom avatar item goes through the ordinary bag (`econ`: `POST /api/items/bulkpurchase`)
  as a line whose `ItemPurchaseMethodId` is `{ Type: 1, Guid: <CustomAvatarItemId> }`, beside
  the `Type: 0, NumberId` catalog lines. It is a SALE between players: the price leaves the buyer
  in the bag's one debit and is credited to the item's `CreatorAccountId` (pushed to them as a
  `StorefrontBalanceUpdate` carrying their resulting total), ownership is a row in
  `inventory_custom`, and the entry's `Data.CustomAvatarItem` is the whole item record. The item
  still comes in a gift box, like any purchase: its `GiftPackage` names it by
  `CustomAvatarItemId` with `AvatarItemDesc`/`EquipmentPrefabName`/etc. empty — without a box
  the purchase shows the player nothing. `BypassGiftPackages` skips it as it does any line.
  A custom line may carry a `Gift` block: ownership and the box go to `ToPlayerId` (announced
  with `GiftPackageReceivedImmediate`), the buyer still pays and the creator is still paid, and
  the owned/creator refusals are checked against the RECEIVER — so a creator may gift their own. `GET /econ/customAvatarItems/v1/owned` is that table
  joined to the item record PLUS everything the caller created (drafts included): a creator
  owns their own through `CreatorAccountId`, and the bag refuses to sell it to them.
- A chat report (`api`: `POST /api/chatreport/createChatReport`) is form-encoded and sends
  `ReportCategory` as an enum NAME (`Discriminatory`), where every other report sends the
  number. It names no player: the reported one is the message's sender, read from `message`.
  The name is mapped onto the numeric `KickReportCategory` the `report` table stores
  (`chatReportCategory`); only `Discriminatory` has been observed, so an unmapped name is
  filed as 0 with the name kept in the details — extend the alias table as more are seen.
  The reply is the `{ success, error: "" }` envelope the other reports use, which is an
  ASSUMPTION here: what the client does with this response has not been observed.
- A friend request is SHOWN to the target as a Message of type 4 `FriendInvite` (`api`:
  `/api/relationships/v2/sendfriendrequest`), and an acceptance to the requester as type 40
  `FriendRequestAccepted` (`acceptfriendrequest`, and the crossing-request auto-accept),
  each stored and pushed as `MessageReceived`. The `RelationshipChanged` frames only
  refresh relationship state: sent alone, the request "worked" server-side and the target
  saw nothing. Same pattern as the cheer.
- A gift box's `AvatarItemType` (`econ`: the stored box in `GET /api/avatar/v2/gifts`, `buyItem`'s
  `BalanceUpdates[].Data`, `bulkpurchase`'s `GiftPackage`, and the `GiftPackageReceived*` frame;
  `www`'s staff boxes; `api`'s `gifts/generate`) must be NULL for anything that is not an avatar
  item — a consumable, a skin, a box, tokens, XP — and a NUMBER (the type, or 0) when the box holds
  one, whether a baked item by `AvatarItemDesc` or a custom item by `CustomAvatarItemId`. The
  client routes the box on that field before it reads what else the box names, so a 0 sends it
  looking for avatar item type 0 and it fails with "can't find avatar item". The 2025 store lists
  every non-avatar drop with `AvatarItemType: null` for this reason; `boxAvatarItemType` applies
  it on every surface, so don't coalesce it with `?? 0` anywhere a box is built. This holds for
  every worker that mints a box, not only `econ`.
- A ban's `Duration` (`api`: `/api/PlayerReporting/v1/moderationBlockDetails`, and the
  `ModerationKick` frame `www`'s staff ban sends) is the seconds LEFT as of the response — the
  client counts it down from receipt. It is NOT the ban's full span paired with
  `TimeoutStartedAt` (start + duration): served that way, the screen read correctly only in
  the kick frame, sent at the instant the span and the remainder coincide, and every later
  sign-in showed the whole ban still to run. `TimeoutStartedAt` stays null for a ban; where
  other implementations set it at all, it names the start of a voice-chat timeout. Other
  implementations with timed bans keep their set-time private and serve the remainder on
  every read; `banned_at` here is the staff panel's audit trail, not the client's.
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
- "Forgot password" (`auth`: `POST /account/recoverpassword`) posts only `email`, and the client
  reads the PascalCase envelope `{ Success, Error, error_id }` — `Error` and `error_id` null on
  success — not the lowercase `{ success, error }` the password change answers in. The address is
  all the server gets, so an email is UNIQUE across accounts (`idx_account_email_lower`, enforced
  by `accounts` `POST /account/me/email`). The recovery finishes on the WEBSITE
  (`/reset-password`, posting `auth` `POST /account/resetpassword`): the game has no screen for it.
  Every refusal that would reveal whether an address is on an account, or that a cap was hit
  (2-minute cooldown, 5 codes/day per account, 10 requests/hour per IP — `rate_limit` table),
  is answered as `Success: true` and sends nothing.
- Setting the email (`accounts`: `POST /account/me/email`) STAGES the address and still answers
  `{ success: true }` — the game reads nothing else — while `/account/me` keeps serving the old
  one until the emailed codes come back through `…/email/confirm` (website only, `/confirm-email`).
  Two steps: the CURRENT address approves first (so a stolen session can't move the recovery
  address), then the NEW address confirms itself (so a typo is never stored); an account with no
  email gets only the second, and may re-enter a different address at any time.
- An outfit is served to OTHER players (`api`: `POST /outfits/bulk`) with the selections the
  wearer does not own stripped (`restrictOutfitToOwned` in `@repo/domain`); the owner's
  `GET /outfits/me` stays verbatim. Nothing on the save path checks ownership. A legacy
  selection entry (`SelectionsV1`/`OutfitSelections`, `;`-delimited) is
  `<AvatarItemDesc>,<extra>,<bodyPart>` with the descriptor's empty trailing fields dropped,
  which is why `5cd08cfb-…,,1` and `40528de7-…,51ef8d39-…,0b2395e1-…,,0` are both one entry;
  a v2 selection (`SelectionsV2`/`OutfitSelectionsV2`, JSON-in-a-string) names the item as
  `PrefabGuid` and a custom shirt as `UgcOutfitData.CustomAvatarItemId`. Ownership is decided
  on the BASE ASSET (first descriptor field, which is `PrefabGuid`) — not the colour — because
  the v2 forms carry no colour and the forms must agree; the free default catalog and the
  custom-clothing base items count as owned. `CustomizationSettings.OutfitSelections` is
  `[{ RawBodyPart, AvatarItem: { AvatarItemId, CustomAvatarItemId, … } }]`, `AvatarItemId`
  being the base asset again. The 2025 client names each worn item TWICE — as a custom avatar
  item in the top-level `Selections` array and by the legacy base asset it replaced in every
  older form — so a legacy item and its custom replacement are one thing, owned if either is
  (`addLegacyEquivalents`, over the storefront dumps' legacy pairs): a player who bought the
  Bog Monster set as custom items has no `inventory` row for the legacy ids their own outfit
  names. `Selections` also names the counterparts of FREE default items by custom ids no
  table here holds; such an id is not-for-sale, not stolen. `runx admin outfit-scan` applies
  both; `POST /outfits/bulk` does NOT yet (it has neither the pairs nor the lookup), so it
  still strips those. A legacy entry with no base (`,,0`) is a custom-only item's slot and
  is kept. A document is re-encoded only when something was removed.
- Accessibility is sent as the `RoomAccessibility` enum NAME on
  `rooms` `PUT /rooms/:id/subrooms/:sid/accessibility` (`accessibility=Private`), not the
  ordinal the room-level `/rooms/:id/accessibility` takes. The enum has five members
  (Private, Public, Unlisted, Dev_only, Dev_Unlisted); parse via `parseAccessibility`,
  which accepts either form.
</client-contract-notes>

<critical-notes>
- TypeScript configs MUST use fully qualified paths: `@repo/typescript-config/base.json` not `./base.json`
- Do NOT add 'WebWorker' to TypeScript config - types are in worker-configuration.d.ts or @cloudflare/workers-types
- For lint checking: First `cd` to the package directory, then run `bun turbo check:types check:lint`
- Use `workspace:*` protocol for internal dependencies
- Use `bun turbo -F` for build/test/deploy tasks
- Use `pnpm -F` for dependency management (pnpm is still used for package management)
- Commands delegate to `bun runx` which provides context-aware behavior
- Test commands use `bun vitest` directly, not through turbo
- NEVER create files unless absolutely necessary
- ALWAYS prefer editing existing files over creating new ones
- NEVER proactively create documentation files unless explicitly requested
</critical-notes>

</cloudflare-workers-monorepo>
