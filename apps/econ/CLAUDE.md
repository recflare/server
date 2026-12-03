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
</client-contract-notes>
