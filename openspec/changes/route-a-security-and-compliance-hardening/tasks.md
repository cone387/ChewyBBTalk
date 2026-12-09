## 1. 安全配置项与校验工具

- [x] 1.1 在 `backend/core/config.py` 新增配置项：`ALLOW_SVG_UPLOAD`（默认 `false`）、`S3_ALLOW_PRIVATE_ENDPOINTS`（默认 `false`）、`S3_ALLOW_HTTP_ENDPOINT`（默认 `false`）、`USER_CUSTOM_S3_ENABLED`（默认 `true`）、`PUBLIC_FEED_ENABLED`（默认 `true`）、`USER_STORAGE_QUOTA_BYTES`（默认 `0`）
- [x] 1.2 新增 `backend/storage/security.py`，实现 `validate_s3_endpoint(url, settings)`：校验协议、拦截私网/回环/链路本地/云元数据 IP（含 DNS 解析检查），供配置写入与 `boto3` 连接前复检
- [x] 1.3 在 `backend/services/accounts.py` 抽取共享的 `validate_password_strength(password, username)` 并在 `POST /api/v1/bbtalk/auth/register` 与 `change_password` 中统一调用

## 2. 附件安全、SSRF 防护与配额

- [x] 2.1 更新 `backend/api/routes/storage.py`：本地附件响应统一设置 `Content-Security-Policy: sandbox`；`.svg` 强制 `attachment` 下载；`ALLOW_SVG_UPLOAD=false` 时拒绝上传 `.svg`
- [x] 2.2 在 `backend/api/routes/storage.py` 与 `backend/storage/backends.py` 接入 `USER_CUSTOM_S3_ENABLED` 开关与 `validate_s3_endpoint` 校验（覆盖创建、编辑、测试连接、上传、读取、迁移）
- [x] 2.3 在 `backend/api/routes/storage.py` 与 `backend/backups/transfer.py` 实现 `USER_STORAGE_QUOTA_BYTES` 单用户配额统计与超限 413 拦截（错误码 `storage_quota_exceeded`）

## 3. 公开接口脱敏与注销彻底清理

- [x] 3.1 更新 `backend/services/records.py` 的 `record_data(..., public=False)`，在公开接口响应中剥离 `context.device`（`ip`、`ua`）
- [x] 3.2 在 `backend/api/routes/records.py` 与 `backend/api/routes/storage.py` 接入 `PUBLIC_FEED_ENABLED` 开关，关闭时公开记录接口返回 404，未登录列表附件返回 401
- [x] 3.3 更新 `backend/services/accounts.py`、`backend/api/routes/auth.py` 与 `backend/backups/service.py`，使 `delete-account` 在提交后同步删除用户的本地/S3 物理附件与 `BACKUP_ROOT` 下账号备份目录，对外部 S3 删除异常记录脱敏告警日志

## 4. 流式导入导出与合规文档同步

- [x] 4.1 改造 `backend/api/routes/data.py` 与 `backend/backups/transfer.py`，使 ZIP 导出改用临时文件流式响应并自动清理，导入改用分块流式写入临时文件并实时校验 `IMPORT_MAX_FILE_SIZE`
- [x] 4.2 同步更新 `.env.example`、`docker-compose.yml`、`docs/configuration.md`（补充路线 A 官方托管推荐 `.env` 模板）以及 `backend/templates/support_view.html`（对齐邮件密码找回说明）

## 5. 测试与验收

- [x] 5.1 新增后端单测与集成测试：覆盖 SVG 沙箱头/禁止内联/拒绝上传、SSRF 内网/元数据拦截与局域网放行、注册弱密码拒绝、公开接口脱敏与开关关闭、注销后物理附件与备份清理、存储配额 413 拦截、流式导出/导入临时文件清理
- [x] 5.2 运行全量 `cd backend && uv run pytest`、代码覆盖率检查及 `node scripts/check-root-layout.mjs` 确认无回归
