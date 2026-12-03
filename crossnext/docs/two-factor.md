# Two-factor authentication

CrossNext uses NextAuth Credentials with JWT sessions and stores the 2FA policy in PostgreSQL. Administrators create accounts in the Users tab as before. In `REQUIRED`, the first sign-in for an account without 2FA stops at authenticator setup. The application grants access after the user confirms a TOTP code.

## Setup

1. Install dependencies with the repository's pnpm version. Apply the additive migrations from `crossnext` with `pnpm prisma:migrate` for local development, or `pnpm exec prisma migrate deploy` against the intended production database before starting the new build. Run `pnpm prisma:generate` where the client is generated separately. The Cross service does not own the 2FA tables.
2. Generate `TWO_FACTOR_ENCRYPTION_KEY` with `openssl rand -base64 32`. Set it as a runtime secret for CrossNext and use the same value across its instances. `TWO_FACTOR_ENCRYPTION_KEY_ID` defaults to `primary`. Use a distinct `NEXTAUTH_SECRET` for sessions.
3. With Compose, mount the active key as `/run/secrets/two_factor_encryption_key` on the **app** container only. Mount `/run/secrets/two_factor_previous_encryption_keys` there if using an older key during rotation. The entrypoint reads both files. Keep these values out of the shared Compose `.env` passed to the Cross service.
4. Use an HTTPS `NEXTAUTH_URL` in production. Configure `TWO_FACTOR_TRUSTED_IP_HEADER` only when the app is reachable solely through ingress that overwrites that header with one verified client IP. Without that setup, account and challenge limits still apply and requests share the unidentified-client budget. IP is then omitted from the audit event.

## Policy and rollout

The migration starts in `OPTIONAL`. Replace and drain every old CrossNext instance before enrolling users or enforcing the new policy. Old versions still accept password-only sessions. Users without a configured authenticator can sign in as before. Users with 2FA can sign in with a six-digit authenticator code or an unused recovery code. `DISABLED` permits password-only sign-in and retains stored factors. An account explicitly placed in recovery remains restricted until it confirms a new factor.

1. Enroll a trusted `ADMIN` in **Profile → Security**. For the first or only administrator, use the operator command below. Save the ten one-time recovery codes and verify sign-in with the authenticator from a separate browser session.
2. Issue activation codes to users with elevated roles under **Admin → Users**. Share each code privately with the intended user. They can set up 2FA in `OPTIONAL` or complete it when next signing in under `REQUIRED`.
3. Switch to `REQUIRED` in **Admin → Users** using the administrator's password and a fresh authenticator code. A current `ADMIN` with an active factor is required. Existing sessions that no longer meet the policy are revoked. Changing the policy back does not reactivate revoked sessions.

Users can scan the QR code or copy the manual key to Google Authenticator, Microsoft Authenticator, Apple Passwords, 2FAS, Bitwarden or 1Password. If the sign-in challenge has expired, sign in again to restart setup. If the confirmation response was interrupted after activation, sign in with the configured authenticator and generate a fresh set of recovery codes from the profile. Regenerating invalidates the prior set.

## Account and administrator recovery

- A user who can provide an unused recovery code can sign in with it once. If they cannot access their authenticator, an administrator with permission over that account can reset 2FA from the Users tab. The reset revokes sessions, the old factor and recovery codes, and displays a new activation code once. The user signs in with their password, enters the activation code and confirms a new TOTP. An activation code expires in 30 minutes.
- The `ADMIN` role is provisioned separately and protected from web resets. An authorized server operator verifies the administrator's identity using the organization's established procedure. From an interactive terminal in the full CrossNext checkout, use the target environment's operator database connection and 2FA key configuration. `pnpm auth:operator <admin-user-id>` issues a code for first-time setup. `pnpm auth:operator <admin-user-id> --reset-confirmed` explicitly resets an existing factor and revokes sessions. Deliver the code privately. The administrator still uses their normal password and confirms a new TOTP. Issuance and resets are recorded in the security audit log.

## Key rotation and operations

To rotate without forcing re-enrollment, assign the new key a new ID. Before changing the active key, add the new ID and base64 value to the `TWO_FACTOR_PREVIOUS_ENCRYPTION_KEYS` JSON map on every instance. Then switch the active key and ID, with the old ID and value in that map. An accepted TOTP re-encrypts the active secret under the current key. Keep prior keys until active ciphertexts have been rotated, started enrollments have expired, and any backups that still need the prior keys have been retired or separately accounted for. Losing the keys for existing ciphertext requires recovery and re-enrollment.

PostgreSQL enforces the account, IP and challenge limits across instances. Expired challenge, activation and rate-limit records are cleaned up in bounded batches during auth activity. The security audit records login, factor verification, policy, recovery and revocation outcomes. For production monitoring, use these outcomes and database errors without collecting request bodies, cookies or challenge responses.
