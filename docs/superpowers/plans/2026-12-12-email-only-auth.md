# Email-Only Authentication & Verification Code Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate ChewyBBTalk completely from username+password to a pure email authentication system (Email + Password primary, plus DB-backed 6-digit Email Verification Code for registration, quick login, password reset, and email change, with an effortless no-SMTP self-hosted mode) across Backend, Web, Mobile, Desktop, Admin, CLI, and production (`bbtalk.space`).

**Architecture:** `cb_users.email` becomes the normalized lowercase unique login identifier while `cb_users.username` stays an internal opaque unique handle (`u_<12hex>` for new users; existing `cone` and `demo` preserved) so public comments never leak emails and backups remain compatible. A new `cb_email_codes` table stores HMAC-SHA256 hashes of 6-digit codes (10 min TTL, 60 s DB cooldown, max 5 attempts) across multi-worker Uvicorn processes without Redis, replacing `cb_password_recovery`. `EMAIL_VERIFICATION_REQUIRED` defaults to whether `EMAIL_HOST` is configured, giving self-hosters zero-config no-SMTP email+password mode while locking down `bbtalk.space` with strict email verification.

**Tech Stack:** Python 3.13 / FastAPI / SQLAlchemy 2 / Alembic / PyJWT / SQLAdmin / pytest; React 18 / TypeScript / Vite / Vitest / Playwright (`frontend/`); React Native / Expo / Jest (`mobile/`); Electron / electron-vite / Vitest (`desktop/`); PostgreSQL 15 + Podman (`bbtalk.space`).

**Spec:** `docs/superpowers/specs/2026-12-12-email-only-auth-design.md`

## Global Constraints

- Normalized email is always `raw.strip().lower()`, length 3..254, valid format (single `@`, non-empty local part <= 64, domain containing `.` with non-empty labels, no whitespace/control chars); invalid input returns HTTP `400` (`请输入有效的邮箱地址`).
- Verification codes are 6 numeric digits (`000000`–`999999`), valid for 10 minutes (600 s), 60-second DB resend cooldown per `(email, purpose)` (`429` with `retry_after` and `Retry-After` header), max 5 failed attempts per code, stored only as `HMAC-SHA256(secret_key, f"{purpose}:{email}:{code}")`.
- Invalid login credentials (`POST /auth/token`, `POST /auth/login`) and invalid login codes (`POST /auth/token/code`) return HTTP `401`.
- `PATCH /api/v1/bbtalk/user/me` MUST NOT accept `email`; `CommentOutput.user_username` on public endpoints MUST NEVER contain an email address.
- Production Web lives in `frontend/` (never `mobile/`). Single `.env` / `.env.example` at repo root. Keep root layout clean (`node scripts/check-root-layout.mjs`).
- Production migration MUST back up PostgreSQL (`pg_dump`) and CLI backups first, preserve `cone` (`1183008540@qq.com`, 563 records) and `demo` (`demo@example.com`, 10 records), and remove only `ad`, `admin`, `bibi`.

## Review Focus

- **Failed-attempt commit on error**: Wrong 6-digit code submissions raise HTTP `400`/`401`; if the route does not commit `attempts += 1` before raising `APIError`, a caller could brute-force all 1,000,000 codes without ever hitting `max_attempts=5`. *(Pinned in Task 1 & Task 2 tests.)*
- **Case & whitespace normalization across every entry point**: Registering `Alice@Example.COM `, then logging in with `alice@example.com` or requesting a code with ` ALICE@example.com`, must match the same account and enforce uniqueness and cooldown consistently. *(Pinned in Task 1 & Task 2 tests.)*
- **Email change race & session sync**: Changing email must update BOTH `cb_users.email` AND `cb_identities(identity_type='password').identifier` atomically so password login immediately works with the new email and fails with the old email; a code issued to User A for `new@example.com` must never be consumable by User B. *(Pinned in Task 2 tests.)*
- **Strict-unconfigured guard vs. no-SMTP self-hosted mode**: `EMAIL_VERIFICATION_REQUIRED=true` with empty `EMAIL_HOST` must return `503` on register/send-code/change-email (never silently fall back), whereas `EMAIL_VERIFICATION_REQUIRED=false` (or unset with empty `EMAIL_HOST`) allows direct email+password registration and password-verified email change. *(Pinned in Task 2, Task 3, Task 4 tests.)*
- **Public comment privacy**: A newly registered user (`alice@example.com`) commenting on a public BBTalk must have an opaque `user_username` (`u_<12hex>`) that never contains `@` or `alice@example.com`. *(Pinned in Task 2 tests.)*

---

## File Structure

- **Backend (Tasks 1–2):**
  - `backend/models/__init__.py`: Add `EmailCode`, unique constraint on `User.email`, remove `PasswordRecovery`.
  - `backend/database/migrations/versions/0007_email_only_auth.py`: Normalize emails, preflight empty/duplicate emails, sync `cb_identities.identifier`, add `uq_cb_users_email`, create `cb_email_codes`, drop `cb_password_recovery`.
  - `backend/core/config.py`: Add `email_code_enabled`, `email_verification_required`, `email_code_rate`, updated `recovery_enabled` defaulting to `email_code_enabled`.
  - `backend/services/email_codes.py`: Email normalization/validation, opaque username generation, SMTP `send_email`, `issue_email_code`, `verify_and_consume_email_code`.
  - `backend/services/security.py`: Email-based `create_user`, `password_user_by_email`, `verify_user_password`.
  - `backend/services/accounts.py`: Update `validate_password_strength`, `change_password`, `delete_user` (clean `EmailCode`), remove `send_recovery_email`.
  - `backend/schemas/auth.py`, `backend/schemas/users.py`, `backend/schemas/responses.py`: Pure-email request/response models.
  - `backend/api/routes/auth.py`: Updated policy, `/auth/email-code/send`, `/auth/register`, `/auth/token`, `/auth/token/code`, `/auth/login`, `/auth/password/reset`, `/user/me`, `/user/email/send-code`, `/user/email/confirm`, `/user/delete-account`, `/auth/desktop/exchange`.
  - `backend/application.py`, `backend/admin/views.py`, `backend/cli/commands.py`, `backend/templates/support_view.html`, `.env.example`, `docker-compose.yml`, `openspec/specs/auth/spec.md`.
- **Web (`frontend/`, Task 3):**
  - `frontend/src/services/auth.ts`, `frontend/src/pages/LoginPage.tsx`, `frontend/src/pages/AccountSettingsPage.tsx`, `frontend/src/pages/PrivacyLockPage.tsx`, `frontend/src/pages/BBTalkPage.tsx`, `frontend/src/pages/SettingsPage.tsx`, `frontend/src/pages/DesktopAuthorizePage.tsx`, plus unit & E2E tests.
- **Mobile (`mobile/`, Task 4):**
  - `mobile/src/services/auth.ts`, `mobile/src/services/api/userApi.ts`, `mobile/src/services/passwordRecovery.ts`, `mobile/src/screens/LoginScreen.tsx`, `mobile/src/screens/PasswordRecoveryScreen.tsx`, `mobile/src/screens/ProfileEditScreen.tsx`, `mobile/src/screens/AccountSecurityScreen.tsx`, `mobile/src/screens/SettingsScreen.tsx`, `mobile/src/hooks/usePrivacyMode.ts`, plus Jest tests.
- **Desktop (`desktop/`, Task 5):**
  - `desktop/src/shared/ipc-types.ts`, `desktop/src/main/auth.ts`, `desktop/src/main/browserAuth.ts`, `desktop/src/main/ipc/authIpc.ts`, `desktop/src/renderer/login/LoginWindow.tsx`, `desktop/src/renderer/settings/components/AccountTab.tsx`, `desktop/src/renderer/settings/SettingsWindow.tsx`, plus Vitest tests.

---

### Task 1: Backend Schema, Migration `0007_email_only_auth`, Settings & Email Code Engine

**Files:**
- Create: `backend/services/email_codes.py`
- Create: `backend/database/migrations/versions/0007_email_only_auth.py`
- Create: `backend/tests/unit/test_email_codes.py`
- Create: `backend/tests/integration/test_migration_0007.py`
- Modify: `backend/models/__init__.py`
- Modify: `backend/core/config.py`
- Modify: `backend/application.py`

**Interfaces:**
- Produces in `backend/models/__init__.py`:
  - `User.email: Mapped[str] = mapped_column(String(254), unique=True)`
  - `EmailCode(id, email, purpose, user_id, code_hash, attempts, max_attempts, created_at, expires_at, consumed_at)` (`__tablename__ = 'cb_email_codes'`)
- Produces in `backend/core/config.py`:
  - `Settings.email_code_enabled: bool`
  - `Settings.email_verification_required: bool`
  - `Settings.recovery_enabled: bool`
  - `Settings.email_code_rate: str` (default `'10/minute'`)
- Produces in `backend/services/email_codes.py`:
  - `normalize_email(value: str) -> str`
  - `validate_email(value: str) -> str` (normalizes and raises `APIError(400, ...)` if invalid)
  - `opaque_username() -> str` (returns `'u_' + secrets.token_hex(6)`)
  - `default_display_name(email: str) -> str` (returns local part before `@`, truncated to 150)
  - `hash_email_code(settings: Settings, purpose: str, email: str, code: str) -> str`
  - `send_email(to_email: str, subject: str, body: str) -> None`
  - `render_verification_email(purpose: str, code: str) -> tuple[str, str]`
  - `issue_email_code(db, settings, *, email: str, purpose: str, user_id: int | None = None, sender=None) -> tuple[EmailCode, str]` (enforces 60s DB cooldown raising `APIError(429)` with `retry_after`; invalidates prior unconsumed codes for `(email, purpose)`; commits row before calling `sender(email, subject, body)`; on SMTP error deletes row, commits, and raises `APIError(503, ..., code='email_delivery_failed')`)
  - `verify_and_consume_email_code(db, settings, *, email: str, purpose: str, code: str, user_id: int | None = None, error_status: int = 400, error_code: str = 'invalid_code', error_message: str = '验证码无效或已过期') -> EmailCode` (commits `attempts += 1` before raising `APIError` on wrong code so attempts persist across requests; sets `consumed_at = now()` on match)
- Produces in `backend/application.py`:
  - `app.state.send_email = send_email`

- [ ] **Step 1: Write failing unit & migration tests**

Create `backend/tests/unit/test_email_codes.py` covering:
- `test_normalize_and_validate_email`: trims/lowercases ` Alice@Example.COM ` -> `alice@example.com`; rejects `""`, `"not-an-email"`, `"a@b"`, `"a b@example.com"`, `"a@@b.com"`, `".@example.com"`, `"a@example..com"`, >254 chars with HTTP `400`.
- `test_opaque_username_has_no_email_and_is_unique`: matches `^u_[0-9a-f]{12}$` and never contains `@`.
- `test_settings_email_modes`:
  - unset `EMAIL_HOST` & unset `EMAIL_VERIFICATION_REQUIRED` -> `email_code_enabled=False`, `email_verification_required=False`, `recovery_enabled=False`.
  - set `EMAIL_HOST=smtp.example.com` & unset `EMAIL_VERIFICATION_REQUIRED` -> `email_code_enabled=True`, `email_verification_required=True`, `recovery_enabled=True`.
  - unset `EMAIL_HOST` & `EMAIL_VERIFICATION_REQUIRED=true` -> `email_code_enabled=False`, `email_verification_required=True`.
  - set `EMAIL_HOST=smtp.example.com` & `EMAIL_VERIFICATION_REQUIRED=false` -> `email_code_enabled=True`, `email_verification_required=False`.
- `test_issue_and_verify_email_code_lifecycle`:
  - issues 6-digit code, stores HMAC hash (not plaintext), enforces 60s cooldown (`429` with `retry_after`), succeeds once, fails on replay.
  - 5 wrong guesses increment `attempts` in DB (persisted even after `APIError`) and 6th attempt fails even with the correct code.
  - issuing a second code after cooldown invalidates the first code.
  - SMTP failure deletes the persisted `EmailCode` row and raises `503` (`code='email_delivery_failed'`).
  - `user_id` scoping: code issued with `user_id=1` cannot be consumed with `user_id=2`.

Create `backend/tests/integration/test_migration_0007.py` covering:
- `test_upgrade_0007_normalizes_emails_syncs_identities_and_creates_email_codes`: upgrades a SQLite DB to `0006_record_reminders`, inserts `cone` (`1183008540@QQ.COM`) and `demo` (`demo@example.com`) with username-based password identities, runs `upgrade(engine)`, asserts normalized lowercase emails, `cb_identities.identifier` equals normalized email, unique index rejects duplicate email, `cb_email_codes` exists, `cb_password_recovery` is dropped.
- `test_upgrade_0007_fails_fast_on_empty_or_duplicate_email`: asserts `upgrade(engine)` raises `RuntimeError` mentioning offending users when an empty or duplicate email exists at `0006`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend && uv run pytest tests/unit/test_email_codes.py tests/integration/test_migration_0007.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'services.email_codes'`).

- [ ] **Step 3: Implement `EmailCode` model, `Settings` fields, `services/email_codes.py`, `application.py`, and migration `0007_email_only_auth.py`**

- Update `backend/models/__init__.py`: add `unique=True` to `User.email`, add `EmailCode` (`cb_email_codes`), remove `PasswordRecovery`.
- Update `backend/core/config.py`: add optional-env boolean helper (`optional_boolean(name) -> bool | None`) so `email_code_enabled`, `email_verification_required`, `recovery_enabled`, and `email_code_rate` follow Spec §4.4 exactly.
- Create `backend/services/email_codes.py` implementing all functions in the Interfaces block. Note: in `verify_and_consume_email_code`, commit the `attempts += 1` increment BEFORE raising `APIError` so failed guesses survive the error path.
- Update `backend/application.py`: replace `send_recovery_email` import/state with `app.state.send_email = send_email`.
- Create `backend/database/migrations/versions/0007_email_only_auth.py` (`down_revision = '0006_record_reminders'`) implementing Spec §4.2 (works on SQLite via `batch_alter_table`, PostgreSQL, and MySQL). Note on updating `cb_identities.identifier`: if any two rows temporarily collide (rare, e.g. user A had `username='b@x.com'`), prefix temporarily or verify no collision first.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd backend && uv run pytest tests/unit/test_email_codes.py tests/integration/test_migration_0007.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/models/__init__.py backend/core/config.py backend/application.py backend/services/email_codes.py backend/database/migrations/versions/0007_email_only_auth.py backend/tests/unit/test_email_codes.py backend/tests/integration/test_migration_0007.py
git commit -m "feat(backend): add email verification code engine and 0007 migration"
```

---

### Task 2: Backend Email-Only Auth Routes, Security, Admin, CLI & Backend Test Suite

**Files:**
- Modify: `backend/services/security.py`
- Modify: `backend/services/accounts.py`
- Modify: `backend/schemas/auth.py`
- Modify: `backend/schemas/users.py`
- Modify: `backend/schemas/responses.py`
- Modify: `backend/api/routes/auth.py`
- Modify: `backend/admin/views.py`
- Modify: `backend/cli/commands.py`
- Modify: `backend/templates/support_view.html`
- Modify: `.env.example`
- Modify: `docker-compose.yml`
- Modify: `openspec/specs/auth/spec.md`
- Create: `backend/tests/integration/test_email_auth.py`
- Modify: `backend/tests/conftest.py` and existing backend tests that post `{username, password}` to `/auth/token`, `/auth/login`, `/auth/register`, `/auth/password/*`, or `PATCH /user/me` with `email`

**Interfaces:**
- Consumes: Task 1's `EmailCode`, `Settings`, `services/email_codes.py`, `app.state.send_email`.
- Produces in `backend/services/security.py`:
  - `create_user(db, email: str, password: str, *, username: str | None = None, display_name: str = '', is_verified: bool = True, **values) -> User` (normalizes & validates `email`; generates `opaque_username()` if `username` is None; sets `display_name` to `display_name or default_display_name(email)`; creates `Identity(identity_type='password', identifier=normalized_email, is_verified=is_verified)`)
  - `password_user_by_email(db, email: str, password: str) -> User | None` (normalizes email, looks up active `User.email == normalized`, constant-time dummy PBKDF2 when missing)
  - `verify_user_password(db, user: User, password: str) -> bool` (verifies `Identity(user_id=user.id, identity_type='password')`)
- Produces HTTP API contract under `/api/v1/bbtalk`:
  - `GET /auth/policy` -> `{ registration_enabled, email_code_enabled, email_verification_required, password_recovery_enabled }`
  - `POST /auth/email-code/send` `{ email, purpose: 'register'|'login'|'reset_password' }` -> `200 { message, cooldown_seconds }`
  - `POST /auth/register` `{ email, password, code?: str, display_name?: str }` -> `201 LoginOutput`
  - `POST /auth/token` `{ email, password }` -> `200 LoginOutput` | `401`
  - `POST /auth/token/code` `{ email, code }` -> `200 LoginOutput` | `401`
  - `POST /auth/login` `{ email, password }` -> `200 UserOutput` | `401`
  - `POST /auth/password/reset` `{ email, code, new_password }` -> `200 MessageOutput`
  - `PATCH /user/me` `{ display_name?, avatar?, bio? }` (no `email`) -> `200 UserOutput`
  - `POST /user/email/send-code` `{ new_email, password }` -> `200 { message, cooldown_seconds }`
  - `POST /user/email/confirm` `{ new_email, code?: str, password?: str }` -> `200 UserOutput`
  - `POST /user/delete-account` `{ password }` -> `200 MessageOutput`
  - `POST /auth/desktop/exchange` -> `200 { access, refresh, email, display_name, username }`

- [ ] **Step 1: Write failing integration tests in `backend/tests/integration/test_email_auth.py`**

Cover all flows and Review Focus edge cases:
- `test_policy_reports_email_modes`: verified SMTP mode, no-SMTP self-hosted mode, strict-unconfigured mode.
- `test_register_verified_smtp_flow`: send `register` code -> duplicate email returns `400` -> wrong code returns `400` and persists attempt count -> valid code creates user with opaque `username` (`^u_[0-9a-f]{12}$`), lowercase email, local-part default `display_name`, returns JWT pair.
- `test_register_no_smtp_self_hosted_mode`: with `email_code_enabled=False, email_verification_required=False`, `POST /auth/register` succeeds with `{email, password}` without code and sets `Identity.is_verified=False`.
- `test_register_strict_unconfigured_guard`: with `email_code_enabled=False, email_verification_required=True`, `/auth/email-code/send` and `/auth/register` return `503` (`code='email_auth_disabled'`).
- `test_login_password_and_case_insensitive_email`: `POST /auth/token` accepts mixed-case email, returns `401` (`invalid_credentials`) on wrong password or username-instead-of-email; `POST /auth/login` also returns `401` on invalid credentials.
- `test_login_email_code_flow_and_anti_enumeration`: send `login` code for nonexistent email returns neutral `200` and writes zero `cb_email_codes` rows; for existing email sends 6-digit code, logs in via `POST /auth/token/code`, rejects replay (`401`), rejects 6th attempt after 5 wrong tries (`401`).
- `test_password_reset_flow_invalidates_sessions`: send `reset_password` code -> `POST /auth/password/reset` updates password, increments `credential_version`, invalidates old access/refresh/session tokens; old `/auth/password/request` returns `404`.
- `test_patch_user_me_ignores_or_rejects_email_and_change_email_verified_flow`: `PATCH /user/me` with `email` does not alter `user.email`; `POST /user/email/send-code` validates password & uniqueness, `POST /user/email/confirm` updates both `User.email` and `Identity.identifier` atomically so login works with new email and fails with old email; code bound to user A cannot be consumed by user B.
- `test_change_email_no_smtp_mode`: with `email_verification_required=False`, `POST /user/email/confirm` with `{new_email, password}` updates email and password identity without code.
- `test_public_comment_never_leaks_registered_user_email`: newly registered user posts public BBTalk + comment; unauthenticated `GET /api/v1/bbtalk/public` and comment list never contain `@` or the user's email in `user_username`.
- `test_cli_init_skips_when_superuser_exists_and_demo_uses_email`: `cli.initialize()` skips creating duplicate admin if any `is_superuser=True` exists (even when `ADMIN_EMAIL` differs); `initialize_demo()` creates `demo@example.com` / `demo123` that logs in via `POST /auth/token`; `initial_credential` handles legacy `username`-keyed `initial-admin.json`.
- `test_admin_login_accepts_email_and_email_is_readonly`: SQLAdmin `/admin/login` authenticates superuser by email.

- [ ] **Step 2: Run new integration tests to verify they fail**

Run: `cd backend && uv run pytest tests/integration/test_email_auth.py -v`
Expected: FAIL (missing routes/schemas).

- [ ] **Step 3: Implement Backend auth routes, services, schemas, admin, CLI, templates & config docs**

- Update `backend/services/security.py`, `backend/services/accounts.py`, `backend/schemas/auth.py`, `backend/schemas/users.py`, `backend/schemas/responses.py`, `backend/api/routes/auth.py`, `backend/admin/views.py`, `backend/cli/commands.py`, `backend/templates/support_view.html`.
- Update `.env.example`, `docker-compose.yml`, and `openspec/specs/auth/spec.md`.
- Update `backend/tests/conftest.py` (identity `identifier=user.email`, fixture helper if needed) and update all existing backend tests in `backend/tests/` to use email-only login/register/reset payloads.

- [ ] **Step 4: Run full Backend test suite and Ruff**

Run: `cd backend && uv run pytest -v`
Run: `cd backend && uv run ruff check --cache-dir ../.tmp/cache/ruff .` (if ruff is installed in backend venv)
Expected: All backend unit & integration tests PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/ .env.example docker-compose.yml openspec/specs/auth/spec.md
git commit -m "feat(backend): migrate auth, admin, and cli to email-only with verification codes"
```

---

### Task 3: Web Frontend (`frontend/`) Email-Only Auth, Verification Codes & Account Flows

**Files:**
- Modify: `frontend/src/services/auth.ts`
- Modify: `frontend/src/pages/LoginPage.tsx`
- Modify: `frontend/src/pages/AccountSettingsPage.tsx`
- Modify: `frontend/src/pages/PrivacyLockPage.tsx`
- Modify: `frontend/src/pages/BBTalkPage.tsx`
- Modify: `frontend/src/pages/SettingsPage.tsx`
- Modify: `frontend/src/pages/DesktopAuthorizePage.tsx`
- Modify: `frontend/tests/auth.test.ts`, `frontend/tests/login-page.test.tsx`, `frontend/tests/auth-session.test.ts`, `frontend/tests/privacy-lock-page.test.tsx`, `frontend/tests/settings-page.test.tsx`, `frontend/tests/bbtalk-page.test.tsx`, `frontend/tests/desktop-authorize-page.test.tsx`, `frontend/tests/api-contracts.test.ts`
- Create: `frontend/tests/account-settings-page.test.tsx`
- Modify: `frontend/e2e/` specs/helpers that call `/auth/register` or `/auth/token` or fill `#username`

**Interfaces:**
- Consumes: Task 2 HTTP contract (`/auth/policy`, `/auth/email-code/send`, `/auth/register`, `/auth/token`, `/auth/token/code`, `/auth/password/reset`, `/user/email/send-code`, `/user/email/confirm`, `/user/delete-account`).
- Produces in `frontend/src/services/auth.ts`:
  - `AuthPolicy = { registration_enabled: boolean; email_code_enabled: boolean; email_verification_required: boolean; password_recovery_enabled: boolean }`
  - `getAuthPolicy(signal?: AbortSignal): Promise<AuthPolicy>`
  - `sendEmailCode(email: string, purpose: 'register' | 'login' | 'reset_password'): Promise<{ success: boolean; message?: string; cooldownSeconds?: number; retryAfter?: number; error?: string }>`
  - `login(email: string, password: string): Promise<{ success: boolean; error?: string }>`
  - `loginWithCode(email: string, code: string): Promise<{ success: boolean; error?: string }>`
  - `register(data: { email: string; password: string; code?: string; display_name?: string }): Promise<{ success: boolean; error?: string }>`
  - `resetPassword(data: { email: string; code: string; new_password: string }): Promise<{ success: boolean; message?: string; error?: string }>`
  - `verifyPassword(password: string): Promise<{ success: boolean; error?: string }>` (posts `{ email: user.email, password }`)

- [ ] **Step 1: Write failing Web Vitest tests**

Update `frontend/tests/login-page.test.tsx` and `frontend/tests/auth.test.ts`, and create `frontend/tests/account-settings-page.test.tsx` covering:
- `LoginPage`:
  - Email + password login (and remembering email in `bbtalk_saved_email`).
  - Switching to「验证码登录」, sending code with 60s countdown (and honoring `retry_after` on `429`), logging in with 6-digit code.
  - Register mode in verified SMTP mode (`email_verification_required=true`): requires code + password + confirm password mismatch guard.
  - Register mode in no-SMTP self-hosted mode (`email_code_enabled=false, email_verification_required=false`): hides code row and code-login tab, registers directly with email + password.
  - Strict-unconfigured guard (`email_code_enabled=false, email_verification_required=true`): displays SMTP notice and blocks registration submission.
  - Forgot password flow: sends `reset_password` code, validates confirm password, submits `POST /auth/password/reset`, returns to login with success banner.
- `AccountSettingsPage`:
  - Displays `登录邮箱：{user.email}` and profile form has no free-text email field.
  - Change email in verified mode (current password + new email -> send code -> confirm code -> updates cached user) and in no-SMTP mode (current password + new email -> confirm directly).
  - Delete account section requires password confirmation, calls `POST /api/v1/bbtalk/user/delete-account`, then logs out.
- `auth.ts` & `PrivacyLockPage`: `verifyPassword` sends `{ email: user.email, password }`; `BBTalkPage` / `SettingsPage` / `DesktopAuthorizePage` display `email` instead of `@username`.

- [ ] **Step 2: Run Web tests to verify they fail**

Run: `cd frontend && npm test -- tests/login-page.test.tsx tests/auth.test.ts tests/account-settings-page.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement Web auth service, LoginPage, AccountSettingsPage, PrivacyLockPage & display updates**

- Update `frontend/src/services/auth.ts`, `frontend/src/pages/LoginPage.tsx`, `frontend/src/pages/AccountSettingsPage.tsx`, `frontend/src/pages/PrivacyLockPage.tsx`, `frontend/src/pages/BBTalkPage.tsx`, `frontend/src/pages/SettingsPage.tsx`, `frontend/src/pages/DesktopAuthorizePage.tsx`.
- Update remaining Web tests and `frontend/e2e/` login/register helpers to use email inputs (`#email`) and email payloads.

- [ ] **Step 4: Run full Web test suite and TypeScript build**

Run: `cd frontend && npm test && npm run build`
Expected: All Vitest tests PASS and `tsc && vite build` succeeds cleanly.

- [ ] **Step 5: Commit**

```bash
git add frontend/
git commit -m "feat(web): migrate login, registration, recovery, and account settings to email-only"
```

---

### Task 4: Mobile (`mobile/`) Email-Only Auth, Code Login/Register, Simplified Reset & Email Change

**Files:**
- Modify: `mobile/src/services/auth.ts`
- Modify: `mobile/src/services/api/userApi.ts`
- Modify: `mobile/src/services/passwordRecovery.ts`
- Modify: `mobile/src/screens/LoginScreen.tsx`
- Modify: `mobile/src/screens/PasswordRecoveryScreen.tsx`
- Modify: `mobile/src/screens/ProfileEditScreen.tsx`
- Modify: `mobile/src/screens/AccountSecurityScreen.tsx`
- Modify: `mobile/src/screens/SettingsScreen.tsx`
- Modify: `mobile/src/hooks/usePrivacyMode.ts`
- Modify: `mobile/__tests__/screens/LoginScreen.test.tsx`, `PasswordRecoveryScreen.test.tsx`, `ProfileEditScreen.test.tsx`, `AccountSecurityScreen.test.tsx`, `SettingsScreen.test.tsx`, `mobile/__tests__/services/auth.test.ts`, `authSession.test.ts`, `passwordRecovery.test.ts`, `apiContracts.test.ts`, `privacyOperation.test.ts` (and any other mobile test referencing `username` login)

**Interfaces:**
- Consumes: Task 2 HTTP contract.
- Produces in `mobile/src/services/auth.ts`:
  - `login(email: string, password: string, options?: { unlockPrivacy?: boolean }): Promise<{ success: boolean; error?: string }>`
  - `loginWithCode(email: string, code: string, options?: { unlockPrivacy?: boolean }): Promise<{ success: boolean; error?: string }>`
  - `sendEmailCode(email: string, purpose: 'register' | 'login' | 'reset_password'): Promise<{ success: boolean; message?: string; cooldownSeconds?: number; retryAfter?: number; error?: string }>`
  - `register(data: { email: string; password: string; code?: string; display_name?: string }): Promise<{ success: boolean; error?: string }>`
- Produces in `mobile/src/services/api/userApi.ts`:
  - `updateProfile(data: { display_name?: string; bio?: string; avatar?: string }): Promise<User>` (no `email`)
  - `sendChangeEmailCode(new_email: string, password: string): Promise<{ message: string; cooldown_seconds?: number }>`
  - `confirmChangeEmail(data: { new_email: string; code?: string; password?: string }): Promise<User>`

- [ ] **Step 1: Write failing Mobile Jest tests**

Update `LoginScreen.test.tsx`, `PasswordRecoveryScreen.test.tsx`, `ProfileEditScreen.test.tsx`, `AccountSecurityScreen.test.tsx`, `auth.test.ts`, and `passwordRecovery.test.ts` covering:
- `LoginScreen`: email+password login, toggle to email+code login (send code + 60s countdown + verify), verified register (with code + confirm password), no-SMTP self-hosted register (hides code input and code-login tab), strict-unconfigured guard.
- `PasswordRecoveryScreen`: email-only (no username input), sends `reset_password` code, resets password via `POST /auth/password/reset` with confirm password check.
- `ProfileEditScreen`: shows `currentUser.email` (not `@username`), does not submit `email` in `PATCH /user/me`.
- `AccountSecurityScreen`: supports verified and no-SMTP email change flow and updates cached user.
- `usePrivacyMode` / `auth.ts`: unlocks privacy mode using `user.email`.

- [ ] **Step 2: Run targeted Mobile tests to verify they fail**

Run: `cd mobile && npx jest __tests__/screens/LoginScreen.test.tsx __tests__/screens/PasswordRecoveryScreen.test.tsx __tests__/screens/ProfileEditScreen.test.tsx __tests__/screens/AccountSecurityScreen.test.tsx __tests__/services/auth.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement Mobile auth services, screens, and PrivacyMode updates**

- Update `mobile/src/services/auth.ts`, `mobile/src/services/api/userApi.ts`, `mobile/src/services/passwordRecovery.ts`, `mobile/src/screens/LoginScreen.tsx`, `mobile/src/screens/PasswordRecoveryScreen.tsx`, `mobile/src/screens/ProfileEditScreen.tsx`, `mobile/src/screens/AccountSecurityScreen.tsx`, `mobile/src/screens/SettingsScreen.tsx`, `mobile/src/hooks/usePrivacyMode.ts`.
- Update any remaining Mobile test fixtures/assertions impacted by email-only auth.

- [ ] **Step 4: Run full Mobile Jest test suite**

Run: `cd mobile && npm test`
Expected: All Jest tests PASS.

- [ ] **Step 5: Commit**

```bash
git add mobile/
git commit -m "feat(mobile): migrate auth, recovery, and email change screens to email-only"
```

---

### Task 5: Desktop (`desktop/`) Email-Only Auth, Display & Refresh Token Revocation

**Files:**
- Modify: `desktop/src/shared/ipc-types.ts`
- Modify: `desktop/src/main/auth.ts`
- Modify: `desktop/src/main/browserAuth.ts`
- Modify: `desktop/src/main/ipc/authIpc.ts`
- Modify: `desktop/src/renderer/login/LoginWindow.tsx`
- Modify: `desktop/src/renderer/settings/components/AccountTab.tsx`
- Modify: `desktop/src/renderer/settings/SettingsWindow.tsx`
- Modify: `desktop/src/main/__tests__/auth.test.ts`
- Modify: `desktop/src/main/__tests__/browserAuth.test.ts`

**Interfaces:**
- Consumes: Task 2 HTTP contract (`POST /auth/token`, `POST /auth/desktop/exchange`, `POST /auth/token/revoke`).
- Produces in `desktop/src/shared/ipc-types.ts`:
  - `AuthState` adds `email: string` and `displayName: string` (retaining `username?: string` or migrating callers cleanly across desktop).
  - `AuthApi.login(email: string, password: string, apiUrl?: string)`

- [ ] **Step 1: Write failing Desktop tests**

Update `desktop/src/main/__tests__/auth.test.ts` and `desktop/src/main/__tests__/browserAuth.test.ts` covering:
- `login(email, password, apiUrl)` posts `{ email, password }` to `/api/v1/bbtalk/auth/token`, stores `email` and `displayName` from `response.user` (fallback `email`).
- `browserLogin` accepts `{ access, refresh, email, display_name }` from `/api/v1/bbtalk/auth/desktop/exchange` and surfaces `email` / `displayName` in `getAuthState()`.
- `logout()` sends fire-and-forget `POST /api/v1/bbtalk/auth/token/revoke` with `{ refresh }` and `Authorization: Bearer <access>` before clearing local credentials (and still completes immediately if network fails).

- [ ] **Step 2: Run Desktop tests to verify they fail**

Run: `cd desktop && npm test -- src/main/__tests__/auth.test.ts src/main/__tests__/browserAuth.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement Desktop main/renderer auth updates**

- Update `desktop/src/shared/ipc-types.ts`, `desktop/src/main/auth.ts`, `desktop/src/main/browserAuth.ts`, `desktop/src/main/ipc/authIpc.ts`, `desktop/src/renderer/login/LoginWindow.tsx`, `desktop/src/renderer/settings/components/AccountTab.tsx`, `desktop/src/renderer/settings/SettingsWindow.tsx`.

- [ ] **Step 4: Run full Desktop test suite and typecheck**

Run: `cd desktop && npm test && npm run typecheck`
Expected: All Vitest tests PASS and `typecheck` exits 0.

- [ ] **Step 5: Commit**

```bash
git add desktop/
git commit -m "feat(desktop): migrate auth to email-only and revoke refresh token on logout"
```

---

### Task 6: Cross-Module Verification & Production Migration (`bbtalk.space`)

**Files:**
- Verify all modules and run production migration runbook on `ssh cone` (`/home/bzl/projects/ChewyBBTalk`, `bbtalk.space`).

- [ ] **Step 1: Run full cross-module verification locally**

Run in sequence:
1. `cd backend && uv run pytest -v`
2. `cd frontend && npm test && npm run build`
3. `cd mobile && npm test`
4. `cd desktop && npm test && npm run typecheck`
5. `git diff --check` and `git status --short`

Expected: All 4 modules pass with zero failures and clean diff.

- [ ] **Step 2: Back up production database & user backups on `ssh cone`**

Run over `ssh cone`:
- `pg_dump` database `chewy_bbtalk_native_f20261013_0258` from `postgres` container into `/home/bzl/projects/chewy-bbtalk-data-f20261013_0258/backups/pre-email-migration-<timestamp>.sql` and verify non-empty file size.
- Run `podman exec -w /app/backend chewy-bbtalk python -m cli backup` to capture per-user archive backups.

- [ ] **Step 3: Clean up the 3 empty-email test accounts (`ad`, `admin`, `bibi`)**

Run inside `chewy-bbtalk` on `ssh cone`:
- Re-verify `cb_users` rows (`id=1 cone`, `id=2 ad`, `id=3 admin`, `id=4 demo`, `id=5 bibi`).
- Delete ONLY `id IN (2, 3, 5)` with `username IN ('ad', 'admin', 'bibi')` and `email == ''` via `prepare_user_cleanup` + `delete_user` + `execute_user_cleanup`.
- Verify `cb_users` now has exactly 2 rows: `cone` (`1183008540@qq.com`, 563 BBTalks) and `demo` (`demo@example.com`, 10 BBTalks).

- [ ] **Step 4: Configure `EMAIL_VERIFICATION_REQUIRED=true` on `bbtalk.space`, deploy updated container, and verify live**

- Add `EMAIL_VERIFICATION_REQUIRED=true` to `/home/bzl/projects/ChewyBBTalk/.env` on `ssh cone`.
- Deploy updated image/build and ensure `python -m cli migrate` applies `0007_email_only_auth` and `python -m cli init` skips creating duplicate admin.
- Live smoke checks on `https://bbtalk.space`:
  - `GET /healthz` -> `{"status":"ok"}`
  - `GET /api/v1/bbtalk/auth/policy` -> `registration_enabled: true`, `email_code_enabled: true`, `email_verification_required: true`, `password_recovery_enabled: true`
  - `POST /api/v1/bbtalk/auth/token` with `demo@example.com` / `demo123` -> `200`, 10 records accessible
  - DB check: `cone` (`1183008540@qq.com`) has `cb_identities.identifier == '1183008540@qq.com'` and 563 records intact
  - Public feed check: no email addresses leaked in `/api/v1/bbtalk/public` response.
