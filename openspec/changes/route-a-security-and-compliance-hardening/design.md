## Context

BBTalk 计划采用路线 A（开源自托管为主 + 官方客户端与轻托管服务）对外发布。当前后端（`backend/`）以单用户自托管为设计出发点，在公网多用户托管场景下暴露出多类风险：

1. **同源 SVG 存储型 XSS**：`backend/api/routes/storage.py` 允许 `.svg` 并以 `inline` + `image/svg+xml` 同源返回，无 CSP 沙箱头，而 Web 端 JWT 存储在 `localStorage`。
2. **用户级 S3 Endpoint SSRF**：`StorageConfig.s3_endpoint_url` 直接交给 `boto3` 发起连接，无协议与内网/云元数据 IP 限制。
3. **注册密码校验缺口**：`POST /api/v1/bbtalk/auth/register` 未复用 `change_password` 的 8 位复杂度校验。
4. **公开接口隐私泄露与跨用户混流**：`POST /api/v1/bbtalk` 写入 `context.device`（`ip`、`ua`），公开接口将其原样返回给未登录访客；`/public` 与匿名 `/api/v1/attachments/files` 混合返回全站公开内容，托管实例缺乏一键关闭开关。
5. **账号注销未清理物理文件与备份**：`delete_user()` 仅删数据库记录，未删除磁盘/S3 物理附件与 `BACKUP_ROOT` 账号备份目录，与隐私政策及支持页面承诺冲突。
6. **单用户资源与内存无护栏**：缺少单用户总存储配额；ZIP 导出与导入在内存中全量缓存（最高 512 MiB），高并发易导致 Worker OOM。

## Goals / Non-Goals

### Goals
- 在不破坏现有单用户自托管默认行为的前提下，彻底消除上述安全、隐私与合规阻塞项。
- 为官方托管实例提供清晰的环境变量开关（公开流开关、用户自定义 S3 开关、单用户存储配额），全部统一收口至根目录 `.env` / `.env.example`。
- 保证注销账号后数据库、物理附件（本地/S3）与服务器备份清理行为与隐私政策声明完全一致。
- 降低 ZIP 导入/导出峰值内存占用，避免单用户大包拖垮后端 Worker。

### Non-Goals
- 本次不实现支付/订阅计费系统、邀请码管理后台或 OAuth 第三方登录（留待后续阶段）。
- 本次不改造限流器为 Redis 集群（生产托管的跨 Worker 限流继续由入口代理 / Nginx 配合，后续按用户规模再立项）。
- 本次不做社区 UGC 举报/内容审核系统；托管实例优先通过关闭 `PUBLIC_FEED_ENABLED` 规避 App Store 1.2 风险。

## 方案选型（Decisions）

### 1. 附件安全与 SVG 防 XSS
- **方案**：
  - 在 `backend/api/routes/storage.py` 中，所有本地文件 `preview` / `content` 响应统一追加响应头：
    - `Content-Security-Policy: sandbox`
    - `X-Content-Type-Options: nosniff`
  - 对高危可脚本化类型（`image/svg+xml`、`.svg`）即使请求 `/preview` 也强制 `Content-Disposition: attachment`，禁止同源浏览器直接执行 SVG 内嵌脚本；同时保留文件上传/下载兼容或通过 `ALLOW_SVG_UPLOAD=false`（默认 `false`）默认拒绝新上传 `.svg`。
- **效果**：即使历史数据里已有 `.svg` 附件，也无法在同源触发 XSS；新上传默认更安全。

### 2. 用户级 S3 Endpoint SSRF 防护与托管开关
- **方案**：
  - 新增 `backend/storage/security.py` 校验工具：
    - 仅允许 `https://`（仅当 `S3_ALLOW_HTTP_ENDPOINT=true` 时允许 `http://`，供自托管局域网 MinIO 显式开启）。
    - 解析目标主机名对应的所有 A/AAAA 地址，拒绝 `is_private`、`is_loopback`、`is_link_local`、`is_multicast`、`is_reserved`、`is_unspecified` 及云元数据网段（如 `169.254.169.254`、`fd00:ec2::254`）；自托管局域网 MinIO 仅在显式配置 `S3_ALLOW_PRIVATE_ENDPOINTS=true` 时放行。
    - 校验在创建/修改 `StorageConfig` 时执行一次，且在真正构造 `boto3` 客户端发起 `test_config` / `save` / `read` / `delete` 前复检（防 DNS Rebinding / 历史脏数据）。
  - 新增 `USER_CUSTOM_S3_ENABLED`（默认 `true`）：托管实例设为 `false` 时，普通用户调用自定义 S3 创建/修改/测试接口返回 `403`（`custom_s3_disabled`），但仍可读取/迁移自己已有历史附件。

### 3. 统一密码强度校验
- **方案**：将 `backend/services/accounts.py` 中 `change_password` 的密码校验提取为共享函数 `validate_password_strength(password, username)`（至少 8 位、非纯数字、拒绝常见弱口令、不能与用户名相同），供 `POST /api/v1/bbtalk/auth/register` 与 `change_password` 共同调用；同时更新 `schemas/auth.py` 或路由校验返回明确中文提示与 HTTP 400。

### 4. 公开接口脱敏与实例级开关
- **方案**：
  - 在 `backend/services/records.py` 为 `record_data(db, records, *, public=False)` 增加 `public` 参数：当 `public=True` 时，深拷贝并移除 `context['device']`（剔除 `ip`、`ua`），仅保留用户主动附加的展示类上下文。
  - 新增 `PUBLIC_FEED_ENABLED` 环境变量（默认 `true` 保持现有自托管与测试兼容；官方托管 `.env` 设为 `false`）：
    - 为 `false` 时，`GET /api/v1/bbtalk/public`、`GET /api/v1/bbtalk/public/{uid}`、`GET /api/v1/bbtalk/public/{uid}/comments` 返回 `404`（不暴露跨用户内容）；
    - 未登录请求 `GET /api/v1/attachments/files` 返回 `401`（不再允许匿名枚举全站公开附件）。

### 5. 注销账号彻底清理物理文件与备份
- **方案**：
  - 调整 `backend/services/accounts.py` 的 `delete_user` 与 `backend/api/routes/auth.py` 的 `delete_account`：
    1. 在删除数据库行之前，收集该用户所有 `Attachment` 的 `(storage_config_id, storage_path)` 及对应的存储配置副本，以及该用户的 `backup_dir` 路径。
    2. 提交数据库事务，确保账号、Token、记录和附件元数据立即失效不可访问。
    3. 事务提交后，逐个删除本地/S3 物理附件与 `BACKUP_ROOT/user_<id>/` 备份目录；单个外部 S3 删除失败记录结构化警告日志（不含密钥）供运维补偿，不让已确认注销的请求回滚或泄露异常细节。

### 6. 单用户存储配额与流式 ZIP 导入导出
- **方案**：
  - 新增 `USER_STORAGE_QUOTA_BYTES`（默认 `0` 表示不限制）：上传接口 `POST /api/v1/attachments/files` 及 ZIP 导入附件写入前，统计当前用户 `SUM(Attachment.size)`，若 `已用 + 本次大小 > 配额` 则返回 `413`（`storage_quota_exceeded`）与中文提示。
  - 改造 `backend/api/routes/data.py` 与 `backend/backups/transfer.py`：
    - 导出 ZIP 写入 `SpooledTemporaryFile` / 临时磁盘文件并通过 `FileResponse` / `BackgroundTask` 流式返回后自动清理，替代 `BytesIO.getvalue()` 全量驻留内存。
    - 导入读取 `UploadFile` 时分块流式写入临时文件并累计字节数，超过 `IMPORT_MAX_FILE_SIZE` 立即中断返回 `413`，再由 `zipfile.ZipFile` 直接读取临时文件并最终清理。

### 未采纳方案及原因
- **未采纳：新建独立附件域名用于隔离 SVG**
  - *原因*：会显著提高单容器自托管用户的 DNS 与证书配置门槛；通过 `Content-Security-Policy: sandbox` + 强制 `attachment` 下载 + 默认禁用新 SVG 上传即可在同源部署下彻底阻断 XSS。
- **未采纳：把 `PUBLIC_FEED_ENABLED` 默认改为 `false` 破坏现有自托管实例**
  - *原因*：已有自托管用户可能正在使用 `/public` 公开页展示个人碎碎念；保持默认 `true`、在官方托管 `.env` 显式设为 `false` 既满足路线 A 合规，又零破坏升级。
- **未采纳：本次引入 Celery/Redis 异步队列处理注销删除与导入导出**
  - *原因*：增加单容器部署复杂度；先通过流式临时文件解决 OOM、通过提交后即时物理清理解决注销合规，后续托管规模扩大后再独立引入后台队列。

## Risks / Trade-offs

- **[Risk] 自托管用户使用局域网 MinIO（如 `http://192.168.1.10:9000`）升级后被默认 SSRF 校验拦截** → **Mitigation**：明确提供 `S3_ALLOW_PRIVATE_ENDPOINTS=true` 与 `S3_ALLOW_HTTP_ENDPOINT=true` 开关并在 `.env.example` / `docs/configuration.md` 及错误提示中说明，默认安全、按需放行。
- **[Risk] 注销账号时若用户自建 S3 恰好离线，远程对象可能残留** → **Mitigation**：本地文件与服务器备份必定同步删除，远程 S3 删除失败记告警日志并继续完成其余文件清理，避免账号卡在“删不掉”状态。
- **[Risk] 单用户存储配额在高并发同时上传时可能存在轻微竞争超额** → **Mitigation**：配额旨在防滥用而非金融记账，事务内查询 `SUM(size)` 已足以将误差控制在单文件上限内，避免对全表加锁影响性能。

## Migration Plan

1. 无需新增 Alembic 数据库迁移，直接升级后端代码即可。
2. 自托管实例升级后默认行为基本不变（仅新上传 `.svg` 默认关闭、局域网 S3 需显式开启 `S3_ALLOW_PRIVATE_ENDPOINTS=true`、注册密码需满足 8 位复杂度）。
3. 官方托管实例（`bbtalk.cone387.top`）在根目录 `.env` 中配置：
   - `PUBLIC_FEED_ENABLED=false`
   - `USER_STORAGE_QUOTA_BYTES=1073741824`（示例 1 GiB，按档位调整）
   - `S3_ALLOW_PRIVATE_ENDPOINTS=false`
   - `ALLOW_SVG_UPLOAD=false`
4. 同步更新 `backend/templates/support_view.html` 的找回密码指引，与已上线的邮件恢复流程对齐。

## Open Questions

- 官方托管实例是否允许普通用户绑定自己的公网 S3（即 `USER_CUSTOM_S3_ENABLED=true` 配合严格公网 SSRF 校验），还是仅开放给付费档位？当前设计已通过配置开关解耦，部署时可随时调整。
