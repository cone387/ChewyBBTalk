# Email-Only Authentication & Verification Code Design

Date: 2026-12-12
Status: Approved

## 1. Intent & Why

ChewyBBTalk currently uses `username + password` for registration and login, while `email` is an unvalidated, non-unique optional profile field used only for password recovery (`username + email` + 32-char recovery token). With production SMTP (`noreply@bbtalk.space` via Aliyun Enterprise Mail) already configured on `bbtalk.space` and public registration enabled, the username-based flow has four structural problems:

1. No email verification or uniqueness — public registration has no anti-abuse barrier and `PATCH /user/me` allows arbitrary/duplicate emails.
2. Fragmented multi-client UX — Web lacks password recovery and account deletion; Desktop logout does not revoke refresh tokens; password recovery requires remembering both username and a 32-character code.
3. Redundant identity concept — users must invent and remember a username in addition to an email.
4. Multi-worker production deployment (`WEB_CONCURRENCY=2`) requires persistent, cross-worker verification code state.

This change migrates ChewyBBTalk to a **pure email authentication system** (**Option A: Email + Password primary, plus 6-digit Email Verification Code** for registration, quick login, password reset, and email change), drops username-based login/registration across all clients with no legacy compatibility requirement, and safely migrates production (`bbtalk.space`) while preserving `cone` (`1183008540@qq.com`) and `demo` (`demo@example.com`).

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- Remove username-based login and registration across Backend, Web (`frontend/`), Mobile (`mobile/`), Desktop (`desktop/`), Admin (`/admin`), and CLI.
- Enforce normalized lowercase, format-validated, non-empty, unique `email` on `cb_users` and sync `cb_identities(identity_type='password').identifier` to the normalized email.
- Introduce a database-backed 6-digit email verification code engine (`cb_email_codes`) supporting `register`, `login`, `reset_password`, and `change_email`, safe under multi-worker Uvicorn without introducing Redis.
- Support both **Email + Password** and **Email + Verification Code** login on Web and Mobile.
- Complete missing Web account flows: forgot password, verified email change, and account deletion.
- Fix auth inconsistencies: return HTTP `401` on invalid login credentials, revoke refresh token on Desktop logout, update Web/Mobile PrivacyLock password verification to use email.
- Back up and migrate production (`bbtalk.space`, PostgreSQL 15), preserving `cone` (563 records) and `demo` (10 records) and removing the 3 empty-email test accounts (`ad`, `admin`, `bibi`).

### Non-Goals
- Dropping the `cb_users.username` column from the database schema.
- Third-party OAuth / Apple Sign-In / WeChat login.
- Introducing Redis or distributed rate-limiting infrastructure.
- Replacing Web JWT auth with Cookie+CSRF auth.

### Anti-Goals
- **No email leakage in public APIs**: `CommentOutput.user_username` (and any public record/comment endpoint) MUST NEVER expose a user's email address.
- **No unverified email mutation**: `PATCH /api/v1/bbtalk/user/me` MUST NOT allow changing `email` directly.
- **No plaintext verification codes in DB**: Only keyed hashes are persisted.
- **No data loss or demo regression**: `cone`'s 563 records and `demo`'s 10 records must survive migration intact, and `python -m cli init` / `seed-demo` must keep `demo@example.com` / `demo123` working.

## 3. Approaches Considered

| Approach | Summary | Tradeoffs | Decision |
|---|---|---|---|
| **1. DB verification codes + unique email + internal `username` column + full-stack update** | Keep `cb_users.username` as an opaque internal unique handle (`u_<12hex>` for new users; existing `cone`/`demo` unchanged); make `cb_users.email` normalized unique primary login identifier; add `cb_email_codes` table; update Backend, Web, Mobile, Desktop, Admin, CLI together. | Zero new infra (works with `WEB_CONCURRENCY=2`), zero public email leakage, no backup-format breakage, clean UX across all clients. Requires releasing updated Mobile/Desktop builds alongside Backend/Web. | **Selected** |
| **2. Drop `cb_users.username` column completely** | Remove `username` from DB, APIs, backups, Admin, CLI, and all clients. | Doubles blast radius (backup import/export, historical tests, public comment projections) for no user-visible benefit over Approach 1. | Rejected |
| **3. Backend + Web + Desktop first, defer Mobile** | Ship Backend/Web/Desktop now and update Mobile later. | Because legacy username login is not preserved, existing Mobile app logins/registrations would break until Mobile catches up. | Rejected |

## 4. Architecture & Detailed Design

### 4.1 Email Normalization, Validation, and Internal Handle

- **Normalization**: `normalize_email(raw: str) -> str` strips surrounding whitespace and lowercases (`raw.strip().lower()`).
- **Validation**:
  - Length 3..254, ASCII-safe or standard email format with exactly one `@`, non-empty local part (<=64 chars) and domain part containing at least one `.` with non-empty labels, no whitespace or control characters.
  - Invalid emails return HTTP `400` (`请输入有效的邮箱地址`).
- **Internal `cb_users.username`**:
  - Existing accounts (`cone`, `demo`) retain their existing `username` values.
  - Newly registered accounts receive an opaque handle `u_<12 lowercase hex chars>` (from `secrets.token_hex(6)`, retried on rare collision). It never contains `@` or any part of the user's email, so `CommentOutput.user_username` on public posts never leaks emails.
  - Newly registered accounts with an empty `display_name` default `display_name` to the email local part (before `@`, truncated to 150 chars).
- **Password strength validation** (`validate_password_strength(password, email='')`):
  - Length 8..128, not all digits, not in `WEAK_PASSWORDS`, not equal (case-insensitively) to full `email` or `email` local part before `@`.

### 4.2 Database Schema & Alembic Migration (`0007_email_only_auth`)

New revision `0007_email_only_auth` (down_revision `'0006_record_reminders'`), supporting SQLite, PostgreSQL, and MySQL:

1. **Preflight & Data Normalization**:
   - Trim and lowercase all existing `cb_users.email` values.
   - Check for any row with empty `email` or duplicate normalized `email`. If found, raise an explicit `RuntimeError` listing offending user IDs/usernames so migration fails safely before altering constraints.
   - Sync `cb_identities` rows where `identity_type = 'password'`: update `identifier` to the owning user's normalized `email` (clearing potential temporary unique conflicts safely if needed, e.g., in two-step update or per-row update).
2. **Unique Constraint on `cb_users.email`**:
   - Add unique index/constraint `uq_cb_users_email` on `cb_users(email)` (using `batch_alter_table` for SQLite compatibility).
   - Keep `email` column `NOT NULL` with `String(254)` (no empty default in application creation paths).
3. **Create `cb_email_codes` table** (ORM model `EmailCode`):
   - `id`: `BigInteger` (`Integer` on SQLite), primary key.
   - `email`: `String(254)`, `nullable=False` (normalized lowercase).
   - `purpose`: `String(32)`, `nullable=False` (`'register' | 'login' | 'reset_password' | 'change_email'`).
   - `user_id`: `BigInteger` (`Integer` on SQLite), `ForeignKey('cb_users.id', ondelete='CASCADE')`, `nullable=True`, indexed.
   - `code_hash`: `String(64)`, `nullable=False` — `HMAC-SHA256(key=settings.secret_key, msg=f"{purpose}:{email}:{code}")` hex digest.
   - `attempts`: `Integer`, `nullable=False`, default `0`.
   - `max_attempts`: `Integer`, `nullable=False`, default `5`.
   - `created_at`: `UTCDateTime`, `nullable=False`.
   - `expires_at`: `UTCDateTime`, `nullable=False`.
   - `consumed_at`: `UTCDateTime`, `nullable=True`.
   - Indexes: `ix_cb_email_codes_lookup` on `(email, purpose, created_at)` and `ix_cb_email_codes_expires` on `(expires_at)`.
4. **Drop `cb_password_recovery` table**:
   - Removed in `0007_email_only_auth` and from `models/__init__.py`, `services/accounts.py`, and `api/routes/auth.py` (replaced by `cb_email_codes` with `purpose='reset_password'`).
   - `delete_user()` and `change_password()` delete/invalidate rows in `EmailCode` for that user.

### 4.3 Email Verification Code Engine (`services/email_codes.py`)

Constants (configurable via settings/defaults):
- Code format: 6 numeric digits (`000000`–`999999` via `secrets.randbelow(1_000_000)`).
- Expiry: **10 minutes** (600 seconds).
- Resend cooldown: **60 seconds** per `(email, purpose)` enforced via DB query on latest `EmailCode.created_at` (works identically across `WEB_CONCURRENCY=2` workers). If within cooldown, return HTTP `429` with `{ error, code: 'rate_limited', retry_after }` and `Retry-After` header.
- Max verification attempts: **5 failed tries** per code. On each wrong code, increment `attempts` atomically and commit; once `attempts >= max_attempts`, the code is invalidated and the user must request a new one.
- Single active code per `(email, purpose)`: issuing a new code invalidates (deletes or marks consumed) any older unconsumed codes for the same `(email, purpose)` (and cleans up expired rows opportunistically).
- Atomic consumption: verification locks the latest unconsumed, unexpired code row (`FOR UPDATE` where supported), compares `hmac.compare_digest(computed, row.code_hash)`, sets `consumed_at = now()` on match, or increments `attempts` on mismatch. Note: incrementing `attempts` MUST be committed even when returning an error response (`400`/`401`), so failed guesses cannot be rolled back and retried infinitely.
- Email delivery (`app.state.send_email(to_email, subject, body)`):
  - Replaces `app.state.send_recovery_email`.
  - Uses existing SMTP env vars (`EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `EMAIL_USE_TLS`, `EMAIL_USE_SSL`, `DEFAULT_FROM_EMAIL`).
  - Distinct Chinese subject & body per purpose (`注册验证码`, `登录验证码`, `重置密码验证码`, `更换邮箱验证码`), stating the 6-digit code and 10-minute validity.
  - On SMTP exception: delete the newly inserted `EmailCode` row, log a warning, and fail with HTTP `503` (`邮件发送失败，请稍后重试`, `code='email_delivery_failed'`).

### 4.4 Settings, Self-Hosted No-SMTP Mode & Auth Policy

To keep self-hosted deployments effortless when no SMTP server is configured while keeping public hosted instances (like `bbtalk.space`) strictly verified:

- **`Settings.email_code_enabled`**:
  - True when `EMAIL_HOST` is non-empty (or `EMAIL_AUTH_ENABLED=true` is explicitly set).
- **`Settings.email_verification_required`**:
  - Env `EMAIL_VERIFICATION_REQUIRED`.
  - If explicitly set, honor its boolean value (`true` prevents accidental fallback even if `EMAIL_HOST` is missing; `false` explicitly selects no-SMTP email+password mode).
  - If unset, defaults to `email_code_enabled` (so configuring `EMAIL_HOST` automatically enforces verification, while leaving `EMAIL_HOST` empty gives self-hosters a clean out-of-the-box email+password mode).
- **`Settings.recovery_enabled`**:
  - True when `email_code_enabled` is true and `PASSWORD_RECOVERY_ENABLED` is not explicitly `false` (default follows `email_code_enabled`).
- **`Settings.email_code_rate`**: env `AUTH_EMAIL_CODE_RATE`, default `'10/minute'` (per-IP limiter in addition to DB 60s per-email cooldown).
- **Behavior by mode**:
  - **Verified SMTP mode (`email_code_enabled=true`, e.g. `bbtalk.space` with `EMAIL_VERIFICATION_REQUIRED=true`)**:
    - Login: Email + Password OR Email + 6-digit Code.
    - Register: Email + 6-digit Code + Password (+ optional display_name).
    - Password reset: Email + 6-digit Code + New Password.
    - Change email: Current Password + New Email + 6-digit Code.
  - **No-SMTP Self-Hosted mode (`email_code_enabled=false` and `email_verification_required=false`)**:
    - Login: Email + Password only (code login tab and forgot-password email link hidden).
    - Register (when `REGISTRATION_ENABLED=true`): Email + Password (+ optional display_name), `code` omitted/not required; email format, lowercase normalization, and uniqueness still enforced.
    - Change email: `POST /user/email/change` (or `POST /user/email/confirm` with `password` when no verification required — specifically: `POST /user/email/confirm` accepts `{ new_email, code }` in verified mode, and `{ new_email, password }` in no-SMTP mode) updates `user.email` and `Identity(password).identifier` after verifying current password, format, and uniqueness.
  - **Strict-but-unconfigured guard (`email_code_enabled=false` and `email_verification_required=true`)**:
    - Register and email-change return HTTP `503` (`code='email_auth_disabled'`); Web/Mobile show a clear notice that SMTP must be configured.
- `GET /api/v1/bbtalk/auth/policy` (`Cache-Control: no-store`):
  ```json
  {
    "registration_enabled": true,
    "email_code_enabled": true,
    "email_verification_required": true,
    "password_recovery_enabled": true
  }
  ```

### 4.5 Backend API Contract

All endpoints remain under `/api/v1/bbtalk`:

1. **`POST /auth/email-code/send`** (public, `200`, `MessageOutput` + optional `cooldown_seconds: 60`):
   - Body: `{ "email": "...", "purpose": "register" | "login" | "reset_password" }`.
   - Checks IP rate limit (`email_code_rate`), email format, and `email_code_enabled` (`503` if disabled; for `reset_password` also checks `recovery_enabled`).
   - If `purpose == "register"`:
     - Requires `registration_enabled` (`403 registration_disabled` if false).
     - If normalized email already exists in `cb_users` -> `400` (`该邮箱已注册，请直接登录`).
   - If `purpose in ("login", "reset_password")` *(builder-check call)*:
     - IP rate limit (`email_code_rate`) applies to all requests regardless of whether the email exists.
     - Look up active user by normalized `email`. If no active user matches, **do not insert a `cb_email_codes` row** (preventing unauthenticated DB table bloat) and return the neutral `200` message (`验证码已发送，如该邮箱已注册请查收邮件（10 分钟内有效）`).
     - If an active user exists, enforce the DB 60-second cooldown (`429` with `retry_after`), create `EmailCode(user_id=user.id)` and send email, returning the same neutral `200` message. (Note: `purpose="register"` intentionally discloses existing email with `400` for signup UX; avoiding unauthenticated DB writes is prioritized over hiding repeat-request `429` timing.)
2. **`POST /auth/register`** (public, `201`, `LoginOutput`):
   - Body: `{ "email": "...", "password": "...", "code": "123456" (required when email_verification_required=true), "display_name": "" }`.
   - Checks `registration_rate`, `registration_enabled`, email format, password strength.
   - If `email_verification_required`: requires `email_code_enabled` (`503` otherwise) and verifies & consumes `register` code for normalized email (`400` if invalid/expired/exhausted).
   - If `not email_verification_required` (no-SMTP self-hosted mode): allows direct email+password registration without `code` (`Identity.is_verified = False`).
   - Creates `User` (opaque `username`, normalized `email`, `display_name` defaulting to local-part) + `Identity(password, identifier=email)`.
   - Returns `{ access, refresh, user }`.
3. **`POST /auth/token`** (public, `200`, `LoginOutput`):
   - Body: `{ "email": "...", "password": "..." }`.
   - Checks `login_rate`, normalizes email, verifies password via `password_user_by_email` (constant-time PBKDF2 dummy work if user not found).
   - Invalid credentials -> **HTTP `401`** `{ "error": "邮箱或密码错误", "code": "invalid_credentials" }`.
   - Valid -> updates `last_login` / `last_used`, returns `{ access, refresh, user }`.
4. **`POST /auth/token/code`** (public, `200`, `LoginOutput`):
   - Body: `{ "email": "...", "code": "123456" }`.
   - Checks `login_rate` and `email_code_enabled` (`503` if disabled).
   - Verifies & consumes `login` code for active user matching normalized email.
   - Invalid/expired/exhausted code or inactive/missing user -> **HTTP `401`** `{ "error": "验证码无效或已过期", "code": "invalid_code" }`.
   - Valid -> updates `last_login`, returns `{ access, refresh, user }`.
5. **`POST /auth/login`** (public, `200`, `UserOutput` — Cookie+CSRF):
   - Body: `{ "email": "...", "password": "..." }`. Uses the same email+password verification (`401` on failure) and sets `cb_session` / `cb_csrf`.
6. **`POST /auth/password/reset`** (public, `200`, `MessageOutput`):
   - Body: `{ "email": "...", "code": "123456", "new_password": "..." }`.
   - Checks `recovery_rate`, `recovery_enabled`, email format, password strength.
   - Verifies & consumes `reset_password` code for active user.
   - Updates password hash, increments `credential_version`, deletes `SessionToken`, `DesktopAuthorization`, and remaining `EmailCode` rows for that user.
   - Old `/auth/password/request` and `/auth/password/confirm` endpoints are removed.
7. **`PATCH /user/me`** (authenticated, `200`, `UserOutput`):
   - `UserPatch` accepts ONLY `display_name`, `avatar`, `bio`. `email` field is removed from `UserPatch`.
8. **`POST /user/email/send-code`** (authenticated, `200`, `MessageOutput`):
   - Body: `{ "new_email": "...", "password": "..." }`.
   - Checks `email_code_enabled`, `recovery_rate`, verifies current password against `user.id` (`400` if wrong), validates & normalizes `new_email`, rejects if equal to current email (`400`) or taken by another user (`400`), checks 60s cooldown, creates `EmailCode(purpose='change_email', email=new_email, user_id=user.id)` and sends code to `new_email`.
9. **`POST /user/email/confirm`** (authenticated, `200`, `UserOutput`):
   - Body: `{ "new_email": "...", "code": "123456" }` in verified mode, or `{ "new_email": "...", "password": "..." }` when `email_verification_required=false`.
   - When `email_verification_required=true`: requires `email_code_enabled` (`503` otherwise) and verifies & consumes `change_email` code matching both `user_id == user.id` and `email == normalized_new_email`.
   - When `email_verification_required=false`: verifies current password against `user.id` (`400` if wrong) and validates `new_email` format and difference from current email.
   - Re-checks email uniqueness under transaction, updates `user.email = normalized_new_email` and `Identity(password).identifier = normalized_new_email`.
   - Returns updated `UserOutput`.
10. **`POST /user/delete-account`** (authenticated, `200`, `MessageOutput`):
    - Verifies password via `verify_user_password(db, user, data.password)` (by `user.id`, not `username`).
11. **`POST /auth/desktop/exchange`** (`200`, `DesktopExchangeOutput`):
    - Returns `{ access, refresh, email: user.email, display_name: user.display_name, username: user.username }`.
12. **Unchanged endpoints**: `/auth/token/refresh`, `/auth/token/revoke`, `/auth/logout`, `/user/me` (GET), `/user/change-password`, `/auth/desktop/authorize`.

### 4.6 Admin & CLI Updates

- **SQLAdmin (`backend/admin/views.py`)**:
  - `Authentication.login` reads SQLAdmin's form field `username` (which SQLAdmin's built-in login HTML submits) and passes it to `password_user_by_email(db, form.get('username', ''), form.get('password', ''))`, verifying `is_staff or is_superuser`.
  - `Users` view removes `User.email` from editable `form_columns` (read-only in list/detail) so admin edits cannot desynchronize `cb_users.email` from `cb_identities.identifier`.
- **CLI (`backend/cli/commands.py`)** *(builder-check call)*:
  - `initialize`: resolves admin by normalized `ADMIN_EMAIL` (default `admin@example.com`). Skips admin creation if **either** `User.email == admin_email` **or** any existing `User.is_superuser == True` already exists (so production container restarts never recreate a duplicate admin after `admin` id=3 is removed, even if `ADMIN_EMAIL` is omitted). When creating a brand-new admin with no `ADMIN_PASSWORD`, `initial_credential(settings, admin_email)` stores `{'email': admin_email, 'password': password}` in `initial-admin.json` and accepts existing files keyed by either `email` or legacy `username` to avoid crash-loops on upgrade.
  - `initialize_demo`: resolves demo by normalized `email == 'demo@example.com'` (fallback `username == 'demo'`); creates `demo@example.com` / `demo123` with `username='demo'`, `display_name='Demo User'`.
  - `create-user`: positional argument becomes `email`, with optional `--display-name` and `--admin`.
  - `docker-compose.yml` explicitly forwards `ADMIN_EMAIL`, `EMAIL_AUTH_ENABLED`, and `AUTH_EMAIL_CODE_RATE` alongside existing auth/SMTP variables.

### 4.7 Client Updates (Web, Mobile, Desktop)

#### Web (`frontend/`)
- **`LoginPage.tsx`**:
  - Supports 3 modes: **登录** (with sub-tabs「密码登录」and「验证码登录」), **注册**, and **找回密码** (accessible via「忘记密码？」link).
  - Replaces `rememberUsername` / `bbtalk_saved_username` with `rememberEmail` / `bbtalk_saved_email` (label: 「记住邮箱」).
  - Verification code button has a 60-second countdown timer (synced to `retry_after` if server returns `429`).
  - Register mode fields: 邮箱 + 获取验证码 + 6位验证码 + 密码（提示至少8位非纯数字）+ 确认密码 + 昵称（可选）.
  - Forgot password mode: 邮箱 + 获取验证码 + 6位验证码 + 新密码 + 确认密码 -> `POST /auth/password/reset` -> return to login with success notice.
  - When `email_code_enabled === false`:
    - Hide code login tab and forgot-password link.
    - If `email_verification_required === false` (no-SMTP self-hosted mode): register form hides the verification code row and submits email + password directly; account email-change form submits current password + new email directly without verification code.
    - If `email_verification_required === true`: show a clear notice that SMTP must be configured before registering or changing email.
- **`AccountSettingsPage.tsx`**:
  - Show `登录邮箱：{user.email}` (remove `登录用户名`).
  - Profile form edits only `display_name` and `bio` (no free-text email field).
  - Add「更换邮箱」card: 当前密码 + 新邮箱 + 获取验证码(60s) + 6位验证码 + 确认更换 -> updates cached user.
  - Add「删除账号」danger section: warning + link to `/settings/data` backup + password confirmation -> `POST /user/delete-account` -> `logout()`.
- **Display & PrivacyLock**:
  - `BBTalkPage.tsx`, `SettingsPage.tsx`, `DesktopAuthorizePage.tsx`: display `display_name || email` and `email` (never `@username`).
  - `services/auth.ts`: `login(email, password)`, `loginWithCode(email, code)`, `sendEmailCode(email, purpose)`, `register({ email, code, password, display_name })`, `resetPassword({ email, code, new_password })`; `verifyPassword(password)` posts `{ email: user.email, password }` to `/auth/token`.
  - `PrivacyLockPage.tsx`: WebAuthn `user.id` / `user.name` uses `user.email` / `String(user.id)` instead of `user.username`.

#### Mobile (`mobile/`)
- **`LoginScreen.tsx`**:
  - Email field (`keyboardType="email-address"`, `textContentType="emailAddress"`, `autoCapitalize="none"`).
  - Login mode: segmented toggle「密码登录」/「验证码登录」(with 60s countdown send-code button).
  - Register mode: email + send code + 6-digit code + password + confirm password + optional display name + privacy policy link.
- **`PasswordRecoveryScreen.tsx`**:
  - Remove username field completely.
  - Step 1 / single cohesive form: email + 「获取验证码」(60s countdown, calls `POST /auth/email-code/send` with `purpose: 'reset_password'`) + 6-digit code + new password + confirm password -> `POST /auth/password/reset`.
- **`ProfileEditScreen.tsx`**:
  - Show `currentUser.email` under avatar instead of `@username`.
  - Remove email text input from `ProfileEditScreen` (or replace with a read-only row linking to `AccountSecurityScreen` to change email).
- **`AccountSecurityScreen.tsx`**:
  - Add「更换邮箱」card (current password + new email + send code + 6-digit code + confirm) -> `userApi.sendChangeEmailCode` & `userApi.confirmChangeEmail` -> `updateCachedUser`.
- **`usePrivacyMode.ts` & `services/auth.ts`**:
  - Privacy lock unlock calls `login(user.email, unlockPassword, { unlockPrivacy: false })`.
  - `readUser` validates `typeof value.email === 'string' && value.email.length > 0`.

#### Desktop (`desktop/`)
- **`LoginWindow.tsx`**:
  - Browser OAuth-PKCE remains the primary button (automatically inherits the new Web email login flow).
  - Collapsible password fallback switches input label/placeholder/autocomplete from「用户名」to「邮箱」and posts `{ email, password }` to `/auth/token`.
- **`main/auth.ts` & `ipc-types.ts`**:
  - Persist `auth.email` and `auth.displayName` from `acceptTokens` (fallback to `email` passed to password login).
  - `logout()` revokes the stored refresh token via `POST /api/v1/bbtalk/auth/token/revoke` (5s timeout, non-blocking on network failure) before clearing local tokens.
- **`AccountTab.tsx` & `SettingsWindow.tsx`**:
  - Display `displayName || email` (and `email` subtitle) instead of `username`.

### 4.8 Documentation & OpenSpec Updates

- Update `openspec/specs/auth/spec.md` and `backend/templates/support_view.html` (and any docs referencing username login or 32-char recovery code) to reflect email-only authentication and 6-digit verification codes.
- Update `.env.example` with `EMAIL_VERIFICATION_REQUIRED` (clearly documenting no-SMTP self-hosted mode vs. verified SMTP mode) and `AUTH_EMAIL_CODE_RATE=10/minute`.
- Update production `.env` on `bbtalk.space` with `EMAIL_VERIFICATION_REQUIRED=true` before deploy so hosted production never silently falls back if SMTP config is ever disturbed.

### 4.9 Production Migration Runbook (`bbtalk.space`)

Executed only after all automated tests pass and the new code/image is ready to deploy:

1. **Full Backup (Mandatory)**:
   - Run `pg_dump` from the `postgres` container for database `chewy_bbtalk_native_f20261013_0258` into a timestamped backup file on the host.
   - Run `podman exec -w /app/backend chewy-bbtalk python -m cli backup` to snapshot user data backups.
2. **Pre-migration Account Cleanup**:
   - Inspect `cb_users` once more to confirm exact IDs: keep `id=1` (`cone`, `1183008540@qq.com`, 563 records) and `id=4` (`demo`, `demo@example.com`, 10 records).
   - Delete test accounts `ad` (`id=2`), `admin` (`id=3`), `bibi` (`id=5`) via `prepare_user_cleanup` + `delete_user` + `execute_user_cleanup` inside the container.
   - Verify only `cone` and `demo` remain and record counts are unchanged (563 and 10).
3. **Deploy & Schema Migration**:
   - Push changes & build/pull the updated `ghcr.io/cone387/chewy-bbtalk` image (or deploy via `deploy.sh` / server compose).
   - Container startup / `python -m cli migrate` executes `0007_email_only_auth`: normalizes emails, updates `cb_identities.identifier` (`cone` -> `1183008540@qq.com`, `demo` -> `demo@example.com`), adds `uq_cb_users_email`, creates `cb_email_codes`, drops `cb_password_recovery`.
4. **Live Smoke Verification**:
   - Verify `/healthz`, `/api/v1/bbtalk/auth/policy` (`registration_enabled: true`, `email_code_enabled: true`, `password_recovery_enabled: true`).
   - Verify `demo@example.com` / `demo123` login returns 200 and 10 records.
   - Verify `1183008540@qq.com` has 563 records intact.
   - Verify sending a verification code via SMTP succeeds on `bbtalk.space`.
   - Verify public feed/comments do not expose any email address.

## 5. What Is Left to the Builder

- Exact visual styling, Tailwind/React Native component layout, and microcopy for the login/register/reset/change-email forms (consistent with existing `LoginPage.tsx`, `LoginScreen.tsx`, `AccountSettingsPage.tsx`, `AccountSecurityScreen.tsx`).
- Exact email HTML/plain-text template wording (keeping plain text clean and high-deliverability for QQ Mail / Aliyun SMTP).
- Exact test file organization across `backend/tests/`, `frontend/tests/`, `mobile/__tests__/`, `desktop/src/main/__tests__/`.
- Keeping root layout clean per `AGENTS.md` (and running `node scripts/check-root-layout.mjs` — ignoring only pre-existing untracked user entries).
