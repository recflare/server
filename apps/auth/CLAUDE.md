<client-contract-notes>
- "Forgot password" (`auth`: `POST /account/recoverpassword`) posts only `email`, and the client
  reads the PascalCase envelope `{ Success, Error, error_id }` — `Error` and `error_id` null on
  success — not the lowercase `{ success, error }` the password change answers in. The address is
  all the server gets, so an email is UNIQUE across accounts (`idx_account_email_lower`, enforced
  by `accounts` `POST /account/me/email`). The recovery finishes on the WEBSITE
  (`/reset-password`, posting `auth` `POST /account/resetpassword`): the game has no screen for it.
  Every refusal that would reveal whether an address is on an account, or that a cap was hit
  (2-minute cooldown, 5 codes/day per account, 10 requests/hour per IP — `rate_limit` table),
  is answered as `Success: true` and sends nothing.
</client-contract-notes>
