## MODIFIED Requirements

### Requirement: 上下文信息
系统 SHALL 在 `context` JSON 字段中保存可选的位置（GPS）、天气、设备信息，但在面向未认证访客的公开接口（`/api/v1/bbtalk/public`、`/api/v1/bbtalk/public/{uid}`）返回前，SHALL 剥离 `context.device`（包括客户端 `ip` 与 `ua`），防止泄露作者隐私信息。

#### Scenario: 公开记录接口脱敏设备信息
- **WHEN** 未认证访客请求 `GET /api/v1/bbtalk/public` 或 `GET /api/v1/bbtalk/public/{uid}`
- **THEN** 返回的 `context` 中不包含 `device` 字段（不暴露作者 `ip` 与 `ua`），而作者通过已认证接口读取自己的记录时仍可查看完整上下文

### Requirement: 可见性控制
系统 SHALL 支持 `public` 与 `private` 两种可见性，默认为 `private`；当实例配置 `PUBLIC_FEED_ENABLED=false` 时，系统 SHALL 关闭匿名公开记录列表与单条公开接口。

#### Scenario: 关闭公开流后拒绝匿名读取
- **WHEN** `PUBLIC_FEED_ENABLED=false` 且未认证访客请求 `/api/v1/bbtalk/public` 或 `/api/v1/bbtalk/public/{uid}`
- **THEN** 系统返回 404，不影响作者登录后访问自己的所有记录
