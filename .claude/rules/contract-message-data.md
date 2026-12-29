---
paths:
  - "apps/api/**"
  - "apps/chat/**"
  - "apps/match/**"
  - "apps/notify/**"
  - "apps/rooms/**"
  - "apps/www/**"
---

<client-contract-notes>
- A Message's `Data` (every `MessageReceived` frame) is a STRING on the wire, so a payload
  with structure to it goes in ESCAPED — `"Data": "{\"PlayerId\":\"205\"}"`, never a nested
  object. An object there does not degrade: the client's decoder rejects it outright
  (`expected:'String Begin Token', actual:'{'`) and loses the whole notification, not just
  the field. Bites a chat message's `Contents` the same way.
</client-contract-notes>
