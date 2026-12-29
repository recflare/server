<client-contract-notes>
- Setting the email (`accounts`: `POST /account/me/email`) STAGES the address and still answers
  `{ success: true }` — the game reads nothing else — while `/account/me` keeps serving the old
  one until the emailed codes come back through `…/email/confirm` (website only, `/confirm-email`).
  Two steps: the CURRENT address approves first (so a stolen session can't move the recovery
  address), then the NEW address confirms itself (so a typo is never stored); an account with no
  email gets only the second, and may re-enter a different address at any time.
</client-contract-notes>
