## ADDED Requirements

### Requirement: 托管实例安全策略开关
系统 SHALL 通过根目录 `.env` 环境变量提供面向多用户托管部署的安全策略开关，且默认值不破坏单用户自托管部署体验。

#### Scenario: 托管实例关闭全局公开流
- **WHEN** 服务端配置 `PUBLIC_FEED_ENABLED=false`
- **THEN** 请求 `GET /api/v1/bbtalk/public`、`GET /api/v1/bbtalk/public/{uid}` 及 `GET /api/v1/bbtalk/public/{uid}/comments` 返回 404，且未登录请求 `GET /api/v1/attachments/files` 返回 401

#### Scenario: 托管实例限制普通用户自定义 S3 配置
- **WHEN** 服务端配置 `USER_CUSTOM_S3_ENABLED=false`，普通用户请求创建、编辑或测试自定义 S3 配置
- **THEN** 系统返回 403 与错误码 `custom_s3_disabled`，不影响其已上传附件的读取与导出

### Requirement: 单用户存储配额保护
系统 SHALL 支持通过 `USER_STORAGE_QUOTA_BYTES`（默认 `0` 表示不限制）限制单个账号的累计附件存储空间。

#### Scenario: 上传附件超过账号配额
- **WHEN** `USER_STORAGE_QUOTA_BYTES > 0` 且当前用户已有附件总大小加上本次上传文件大小超过配额
- **THEN** 系统拒绝保存文件并返回 HTTP 413 与错误码 `storage_quota_exceeded`

#### Scenario: 配额为 0 时保持不限制
- **WHEN** `USER_STORAGE_QUOTA_BYTES=0`（默认）
- **THEN** 系统不因累计总容量拦截附件上传，仅保留既有单文件大小上限校验

### Requirement: 流式数据导出与导入内存保护
系统 SHALL 在执行数据 ZIP 导出与导入时使用临时文件流式读写，避免单次请求将数百 MiB 数据全量缓存在进程内存中。

#### Scenario: 导入超大文件流式拦截
- **WHEN** 用户向 `/api/v1/bbtalk/data/import` 或 `/validate` 上传超过 `IMPORT_MAX_FILE_SIZE` 的文件
- **THEN** 后端在分块读取达到上限时立即中止并清理临时文件，返回 HTTP 413

#### Scenario: 导出含附件的完整 ZIP
- **WHEN** 用户请求 `GET /api/v1/bbtalk/data/export?format=zip&include_attachments=true`
- **THEN** 后端通过临时文件生成并流式返回完整 ZIP，请求结束后自动清理临时文件
