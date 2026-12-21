<client-contract-notes>
- Room currency reloads: 20260323.14 `RoomCurrencies` at RVA `9573960` requests
  `GET /api/roomcurrencies/v1/getAllBalances?roomId=...` and decodes a bare
  `List<CurrencyBalance>` (`AccountId`, `CurrencyId`, `Balance`, `ModifiedAt`).
  Resolve the player from authentication; there is no accountId query in this call.
  Return persisted room holdings on every load. An empty stub loses the displayed
  balance when the client reloads its room economy, including subroom transitions.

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

- `GET /api/purchasePromotions/v2/promotion` (query: the item's `ItemPurchaseMethodId.Type`
  with `.NumberId` or `.Guid`) answers `{ Type, StarterPackPromotion,
  FreeItemsWithRRPlusPromotion, LimitedTimeDiscountPromotion, PurchaseCampaignPromotion }`:
  `Type` is numeric (StarterPack 0, FreeItemsWithRRPlus 1, LimitedTimeDiscount 2,
  PurchaseCampaign 3) and only the matching sub-object need be non-null. "No promotion" is a
  200 with the literal body `null` — the client sets its "null response allowed" flag on
  this call. That is read from the flag, NOT confirmed against a live client. Never `{}` or
  `[]`: `{}` deserializes to null on this build and throws Malformed Response. The route is
  a stub that always answers `null`.

- A consumable row's `count` is in the ITEM'S OWN UNIT, never "purchases". One unit is the
  definition's `Count` in `static/consumables.json` (`consumableUnitCount`): seconds for
  anything timed (potion 120/300, TLA effect 30–600, 3-day hair dye 259200), 3 for film,
  100 for a KO item, 1 for food, grenades and a Room Boost. The 2026 client METERS a running
  consumable out of it: a `ConsumableManager` coroutine posts `consume { DeltaCount: 60 }` a
  minute and ends the effect with `Count is 0` when it is spent. So every grant goes through
  `grantConsumable`/`grantConsumableStatements` (units × that Count), and a pre-existing
  count is `total - added`. Granting 1 per purchase made every potion last one second.
  There is NO server-side timer; the `consume` that empties the row (delete +
  `ConsumableMappingRemoved`) is the potion's correct end. Permanent hair dyes are avatar
  items (`AvatarItemDesc`), not consumables.
- A METERED item (unit above 1) is ONE ROW PER UNIT; a STACKED one (unit 1: food, grenades,
  Room Boost) is one row per (account, item). The client turns a `getUnlocked` entry into
  one instance per id, gives EVERY id the entry's `Count`, and shows a metered item as its
  number of instances — so `getUnlocked` groups by item AND count, and one row of 360 showed
  three Ego Potions as "1x". A grant's `ConsumableMappingAdded` goes out for every row it
  created (`announceConsumableRows`), not just the box's mapping id.

- Room consumable listing delete (20260323.14): `GET …/roomConsumable/{id}/isOwned` decodes a
  BARE JSON bool (no envelope, no `{IsOwned}`; `null`/empty fail) meaning "do NON-OWNERS hold
  it" — anyone but the room's creator with count > 0, not the caller. `DELETE
  …/roomConsumable/{id}` decodes a bare `RoomConsumableOperationResult` `{ Status, Consumable }`
  and reads `Status` alone (null body → NRE). A refusal is a 200 with a non-zero `Status`
  (4 not found, 7 no permission, 36 no room); a non-2xx reaches the caller with no `Status`.

- Room key delete (20260323.14): `GET /api/roomkeys/v1/purchased/{RoomKeyId}` is a BARE bool,
  "have NON-CO-OWNERS bought this key" (creator and co-owners excluded); `true` shows the
  "Players have purchased this key" warning. `DELETE /api/roomkeys/v1/delete/{RoomKeyId}`
  answers a BARE integer `RoomKeyResult` (0 Success, 2 DoesNotExist, 15 PlayerIsNotCoOwner,
  20 RoomDoesNotExist) — not `{ Status, RoomKey }` like the create. Refuse with 200 + code: the
  client toasts the code, a non-2xx only "Failed to delete key." `LocalRoomKeyDeleted` (121)
  is `{ RoomKeyId, ReplicationId, Type }`.
- `DELETE /econ/roomOffer/{roomId}/{originId}` answers the valueless `RecNetResult`
  `{ Success, Error, error_id }`; refuse with 200 + `Success: false` (empty/non-2xx faults the
  client's task). The client never sends it for an offer it hasn't loaded. Push the string
  frame `RoomOfferDeleted` `{ OriginId, RoomId }` to the room.
</client-contract-notes>
