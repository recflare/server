---
paths:
  - "apps/api/**"
  - "apps/econ/**"
  - "apps/notify/**"
  - "apps/www/**"
---

<client-contract-notes>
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
</client-contract-notes>
