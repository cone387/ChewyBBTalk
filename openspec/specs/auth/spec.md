# 认证（auth）

> 描述用户注册、邮箱验证码、密码与验证码登录、密码重置、邮箱换绑、JWT 颁发与刷新、登出、删除账户等认证能力。

## Purpose

本系统采用 User / Identity 分离的纯邮箱认证模型：`cb_users.email` 经规范化（去首尾空白并转小写）与格式校验后作为唯一主登录标识；`cb_users.username` 保留为内部不透明唯一句柄（新账号生成 `u_<12hex>`，既有账号保留原有值），确保公开动态与评论接口永不泄露邮箱。`Identity(identity_type='password').identifier` 与 `User.email` 始终同步。

`cb_email_codes` 存储 6 位数字验证码的 HMAC-SHA256 摘要（10 分钟有效、同 `(email, purpose)` 60 秒数据库冷却、最多 5 次错误尝试），支持多 worker 进程无 Redis 协同。

API 3.0 使用字符串 `sub` 和 `purpose: access|refresh`，Cookie 为 `cb_session` / `cb_csrf`，写请求须带 `X-CSRF-Token`。旧令牌和会话必须重新登录。历史 PBKDF2/scrypt 密码在版本迁移中无损转换为原生 JSON 编码，原密码不变。

## Requirements

### Requirement: 认证策略查询
系统 SHALL 提供 `GET /api/v1/bbtalk/auth/policy`（`Cache-Control: no-store`），返回 `{ registration_enabled, email_code_enabled, email_verification_required, password_recovery_enabled }`。

#### Scenario: 自托管无 SMTP 模式
- **WHEN** `EMAIL_HOST` 为空且未强制开启 `EMAIL_VERIFICATION_REQUIRED`
- **THEN** 返回 `email_code_enabled=false`、`email_verification_required=false`、`password_recovery_enabled=false`

#### Scenario: 严格校验但未配置 SMTP
- **WHEN** `EMAIL_VERIFICATION_REQUIRED=true` 且 `EMAIL_HOST` 为空
- **THEN** `email_code_enabled=false` 且 `email_verification_required=true`，注册与邮箱换绑接口返回 503（`code='email_auth_disabled'`）

### Requirement: 邮箱验证码发送
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/email-code/send`，支持 `purpose` 为 `register`、`login`、`reset_password`，返回 200 `{ message, cooldown_seconds }`。

#### Scenario: 60 秒发送冷却
- **WHEN** 同一规范化邮箱与用途在 60 秒内重复请求发送验证码
- **THEN** 返回 HTTP 429（`code='rate_limited'`、`retry_after`）及 `Retry-After` 响应头

#### Scenario: 登录与找回密码防枚举
- **WHEN** `purpose` 为 `login` 或 `reset_password` 且邮箱不存在或未激活
- **THEN** 不写入 `cb_email_codes` 记录，并返回与已注册邮箱一致的中性 200 响应

#### Scenario: 注册重复邮箱拦截
- **WHEN** `purpose` 为 `register` 且规范化邮箱已存在
- **THEN** 返回 HTTP 400（`code='email_already_exists'`）

### Requirement: 用户注册
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/register`，接受 `{ email, password, code?, display_name? }`，创建 User（不透明 `username`）与密码 Identity，返回 201 `{ access, refresh, user }`。

#### Scenario: 开启邮箱验证注册
- **WHEN** `email_verification_required=true` 且提交合法邮箱、强密码与有效 6 位 `register` 验证码
- **THEN** 消费验证码并创建已验证账号，返回 `{ access, refresh, user }`，HTTP 201

#### Scenario: 无 SMTP 自托管注册
- **WHEN** `email_verification_required=false` 且提交合法邮箱与强密码
- **THEN** 无需验证码即可创建账号（`Identity.is_verified=false`），返回 `{ access, refresh, user }`，HTTP 201

#### Scenario: 邮箱冲突或验证码错误
- **WHEN** 邮箱已存在或验证码无效
- **THEN** 系统返回 HTTP 400；验证码错误时持久化累计 `attempts`（达到 5 次即作废）

#### Scenario: 弱密码拒绝
- **WHEN** password 长度不在 8..128 之间、为纯数字、在弱密码列表中或与邮箱/邮箱前缀相同
- **THEN** 系统返回 HTTP 400 与具体原因

### Requirement: 邮箱密码与验证码登录
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/token`（`{ email, password }`）、`POST /api/v1/bbtalk/auth/token/code`（`{ email, code }`）与 `POST /auth/login`（Cookie+CSRF），按规范化小写邮箱认证用户。

#### Scenario: 密码登录成功
- **WHEN** 邮箱与密码正确（忽略邮箱大小写与首尾空白）
- **THEN** `/auth/token` 返回 200 `{ access, refresh, user }`，`/auth/login` 返回 200 `UserOutput` 并设置 `cb_session`/`cb_csrf`

#### Scenario: 验证码登录成功
- **WHEN** `/auth/token/code` 提交有效的 `login` 6 位验证码
- **THEN** 一次性消费验证码，返回 200 `{ access, refresh, user }` 并更新 `last_login`

#### Scenario: 登录凭据或验证码无效
- **WHEN** 密码错误、提交用户名而非邮箱、或验证码无效/过期/重放/超过尝试次数
- **THEN** 返回 HTTP 401（`code='invalid_credentials'` 或 `code='invalid_code'`）

### Requirement: 密码重置
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/password/reset`，接受 `{ email, code, new_password }`，校验 `reset_password` 验证码与新密码强度后更新密码。

#### Scenario: 重置成功并使旧会话失效
- **WHEN** 验证码与新密码有效
- **THEN** 更新密码哈希、递增 `credential_version`、清理 `SessionToken` / `DesktopAuthorization` / `EmailCode` 并返回 200

### Requirement: Token 刷新
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/token/refresh`，使用未过期的 refresh token 换取新的 access token。

#### Scenario: 刷新成功
- **WHEN** 提交有效 refresh token
- **THEN** 返回新的 access/refresh token 对

#### Scenario: refresh 已过期或被撤销
- **WHEN** 提交无效 refresh token
- **THEN** 返回 401

### Requirement: 登出（撤销令牌）
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/token/revoke`，撤销 refresh token 使其失效。

#### Scenario: 客户端登出
- **WHEN** 用户点击「退出登录」
- **THEN** 客户端调用令牌撤销接口并清除本地存储的 token

### Requirement: 当前用户信息与邮箱换绑
系统 SHALL 提供 `GET /api/v1/bbtalk/user/me` 与 `PATCH /api/v1/bbtalk/user/me`（仅修改 `display_name`、`avatar`、`bio`，禁止直接修改 `email`），并提供 `POST /api/v1/bbtalk/user/email/send-code` 与 `POST /api/v1/bbtalk/user/email/confirm`。

#### Scenario: PATCH /user/me 不允许直接改绑邮箱
- **WHEN** 向 `PATCH /user/me` 提交 `email` 字段
- **THEN** 用户的 `email` 保持不变

#### Scenario: 原子换绑邮箱
- **WHEN** 通过验证码（或无 SMTP 模式下通过当前密码）确认新邮箱
- **THEN** 在同一事务内更新 `User.email` 与 `Identity(password).identifier`，旧邮箱立即不可登录

### Requirement: 删除账户
系统 SHALL 提供 `POST /api/v1/bbtalk/user/delete-account`，要求二次密码确认（按 `user.id` 校验），删除该用户及其所有数据（BBTalk、Tag、Comment、Attachment 元数据、StorageSettings、EmailCode 等）并返回 200。

#### Scenario: 密码正确
- **WHEN** 用户提交正确密码
- **THEN** 系统级联删除该用户所有数据并返回 200

#### Scenario: 密码错误
- **WHEN** 用户提交错误密码
- **THEN** 返回 400，提示「密码错误」

### Requirement: 桌面端 PKCE 交换
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/desktop/authorize` 与 `POST /api/v1/bbtalk/auth/desktop/exchange`，换取 `{ access, refresh, email, display_name, username }`。

### Requirement: 移动端 token 持久化
移动端 SHALL 使用 `expo-secure-store` 保存 access/refresh token，避免明文存储。

#### Scenario: 应用重启后免登录
- **WHEN** 用户上次登录后关闭 App，再次打开
- **THEN** 客户端从 SecureStore 读取 token，自动恢复登录状态（若 token 仍有效）

### Requirement: 客户端自动续期
Web、iOS/Android 和桌面端 SHALL 在 access token 到期前主动刷新，并在多个请求同时触发刷新时复用同一个刷新请求。

#### Scenario: 到期前刷新
- **WHEN** access token 距离过期小于 5 分钟
- **THEN** 客户端使用 refresh token 获取新 token 并更新本地存储，不中断用户操作

#### Scenario: 短暂网络故障
- **WHEN** 刷新请求因网络错误或临时 5xx 失败
- **THEN** 客户端保留现有登录态并持续重试，不立即清除 token

#### Scenario: refresh token 明确失效
- **WHEN** 服务端返回 401/403 表示 refresh token 过期或已撤销
- **THEN** 客户端清除认证信息并引导用户重新登录

### Requirement: Identity 扩展接口
系统 SHALL 在 Identity 表中预留 `provider` / `provider_user_id` 字段，便于后续接入 OAuth、微信、邮箱验证码等登录方式而无需修改 User 表。
