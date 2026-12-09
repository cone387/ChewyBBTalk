## Why

BBTalk 计划按“开源自托管为主 + 官方客户端与轻托管服务（路线 A）”对外开放，但当前后端在多用户公网场景下仍存在数项高危安全与隐私合规隐患：同源内联 SVG 存在存储型 XSS 风险、用户自定义 S3 Endpoint 存在 SSRF 风险、注册接口未校验密码强度、公开记录泄露作者设备 IP/UA、注销账号未清理物理附件与备份文件，且缺少单用户存储配额与跨用户公开流开关。必须在开放外部用户接入前完成底座加固。

## What Changes

- **消除同源 SVG 存储型 XSS**：本地附件预览/下载响应统一添加 `Content-Security-Policy: sandbox`；`.svg` 文件不再允许以 `inline` 模式在同源渲染（强制 `attachment` 下载或通过配置禁止上传 SVG）。
- **封堵用户级 S3 Endpoint SSRF**：对 `StorageConfig.s3_endpoint_url` 实施协议与目标地址校验，禁止指向回环、私网、链路本地及云元数据 IP（含 DNS 解析后复检与重定向阻断）；新增配置开关 `USER_CUSTOM_S3_ENABLED`（自托管默认 `true`，官方托管可设为 `false` 或启用严格公网校验）。
- **统一注册与改密密码强度**：复用 `services/accounts.py` 中的密码复杂度校验（至少 8 位、非纯数字、拒绝常见弱口令及与用户名相同）到 `POST /api/v1/bbtalk/auth/register`。
- **公开接口脱敏与开关隔离**：`GET /api/v1/bbtalk/public` 与 `/public/{uid}` 剥离 `context.device`（`ip`、`ua`）等敏感内部字段；新增 `PUBLIC_FEED_ENABLED` 开关（默认 `true` 保持现有自托管兼容，托管实例可关闭 `/api/v1/bbtalk/public` 与匿名 `/api/v1/attachments/files` 枚举，返回 404/403）。
- **彻底清理注销账号数据**：`POST /api/v1/bbtalk/user/delete-account` 在事务提交后（或可靠清理阶段）同步删除该用户的本地/S3 物理附件与 `BACKUP_ROOT` 下的账号备份目录，与隐私政策及支持页面承诺保持一致。
- **多用户资源防滥用底线**：新增可选单用户存储配额配置 `USER_STORAGE_QUOTA_BYTES`（默认 `0` 表示不限，托管实例按档位配置）并在附件上传与导入时校验；为 ZIP 导入/导出改用临时文件流式读写，避免单请求在内存拼装数百 MB 导致 Worker OOM。
- **同步更新配置示例与合规文档**：更新 `.env.example`、`docs/configuration.md` 及 `backend/templates/support_view.html` 中的密码找回说明。

## Capabilities

### New Capabilities
- `hosted-multi-tenant-guardrails`: 面向路线 A 官方托管与多用户实例的安全策略开关、单用户存储配额、公开流开关与流式导入导出内存保护。

### Modified Capabilities
- `auth`: 统一注册接口的密码复杂度校验（至少 8 位）；注销账户必须同步清理物理附件文件与服务端账号备份。
- `attachment-storage`: 附件响应增加沙箱 CSP 与禁止 SVG 同源内联渲染；用户级 S3 Endpoint 增加 SSRF 防护与托管实例开关；上传前执行单用户存储配额校验。
- `bbtalk-content`: 公开接口返回前脱敏 `context.device`（IP/UA）；支持通过实例配置关闭全局公开记录流。

## Impact

- 后端配置与路由：`backend/core/config.py`、`backend/api/middleware.py`、`backend/api/routes/auth.py`、`backend/api/routes/records.py`、`backend/api/routes/storage.py`、`backend/api/routes/data.py`。
- 后端服务与存储：`backend/services/accounts.py`、`backend/services/records.py`、`backend/storage/backends.py`、`backend/storage/service.py`、`backend/schemas/storage.py`、`backend/backups/service.py`、`backend/backups/transfer.py`。
- 模板与部署配置：`backend/templates/support_view.html`、`.env.example`、`docker-compose.yml`、`nginx.conf`、`docs/configuration.md`。
- 测试：`backend/tests/unit/` 与 `backend/tests/integration/` 新增安全、SSRF、XSS 头、配额、脱敏、注销清理与流式导入导出测试。
- 无需修改数据库表结构；所有新限制项默认保持与现有单用户自托管部署向后兼容，托管部署通过根 `.env` 开启严格策略。
