<client-contract-notes>
- `/api/config/v2` must include `RoomCurrencyConfig.AwardCurrencyCooldownSeconds`.
  In 20260323.14 the getter at 9574640 falls back to 60 seconds when it is absent;
  RoomCurrencyManager's award coroutine at FAF4EA subtracts elapsed request time
  and waits the remainder before sending the next batch. Supply 1 second so CV2
  awards remain responsive across room/subroom transitions without a native patch.

- Player image lists (`api`: `/api/images/v5|v4/player/:id`, `/api/images/v3/feed/player/:id`)
  must use the `toImagesPlayer` projection — `Id` → `SavedImageId`, `Type` →
  `SavedImageType`, no `TaggedPlayerIds`. Serving the raw `SavedImage` renders blank
  thumbnails.
- The room photo feed (`api`: `/api/images/v4/room/:roomId`) serves the raw `SavedImage`
  and displays correctly. It is deliberately NOT projected — do not unify these two.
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
- The vote-to-kick frame (`api`: `POST /api/PlayerReporting/v3/voteToKick`) carries the player
  being VOTED ON as the Message's `FromPlayerId` — not the caller, whom nothing on the frame
  names — because the client raises its prompt about whoever that field names. Sending the
  voter asks the room to kick the player who called the vote. Its `Data` is the posted
  `Reason` as PLAIN TEXT (`Inactive in games (AFK)`), which is the text the prompt shows: it
  once carried an escaped `{ PlayerId, Response, GameSessionId }`, and players saw that JSON
  printed where the reason belongs. `Data` is still a string on the wire — that part of the
  rule above holds; a reason simply needs no escaping to satisfy it.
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
</client-contract-notes>
