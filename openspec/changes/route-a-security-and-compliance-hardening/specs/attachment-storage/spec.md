## MODIFIED Requirements

### Requirement: URL 访问控制
系统 SHALL 对附件执行公开/私有权限检查：S3 后端在授权后重定向至限时预签名 URL，本地后端通过 FastAPI 附件路由返回文件。所有本地附件响应 SHALL 携带 `Content-Security-Policy: sandbox` 与 `X-Content-Type-Options: nosniff`，禁止 `.svg` 以 `inline` 方式同源渲染；默认关闭新 `.svg` 文件上传（可通过 `ALLOW_SVG_UPLOAD=true` 显式开启）。部署不得直接公开私有媒体目录。

#### Scenario: 历史 SVG 附件强制下载与沙箱隔离
- **WHEN** 客户端请求已有 `.svg` 附件的 `/api/v1/attachments/files/{pk}/preview`
- **THEN** 服务端返回 `Content-Disposition: attachment` 与 `Content-Security-Policy: sandbox`，阻止浏览器在同源执行内嵌脚本

#### Scenario: 默认拒绝新上传 SVG
- **WHEN** `ALLOW_SVG_UPLOAD=false`（默认）且用户上传 `.svg` 文件
- **THEN** 系统返回 400，提示不支持的文件类型

### Requirement: 多 S3 配置共存
系统 SHALL 允许每个用户保存多个 `StorageConfig` 配置，但在保存、修改、测试连接与读写访问前 SHALL 校验 `s3_endpoint_url` 以阻断 SSRF：默认仅允许 `https://` 且拒绝解析到回环、私网、链路本地、保留段或云元数据 IP 的地址；局域网自托管场景仅在显式配置 `S3_ALLOW_PRIVATE_ENDPOINTS=true` / `S3_ALLOW_HTTP_ENDPOINT=true` 时放行。

#### Scenario: 拒绝内网或元数据 S3 Endpoint
- **WHEN** `S3_ALLOW_PRIVATE_ENDPOINTS=false`（默认），用户提交 `s3_endpoint_url` 为 `http://169.254.169.254`、`http://127.0.0.1:9000` 或解析到私网 IP 的域名
- **THEN** 创建、编辑与测试连接接口均返回 400，不发起出站 S3 请求

#### Scenario: 自托管局域网 MinIO 显式放行
- **WHEN** 管理员在 `.env` 显式配置 `S3_ALLOW_PRIVATE_ENDPOINTS=true` 与 `S3_ALLOW_HTTP_ENDPOINT=true`
- **THEN** 用户可正常配置并测试局域网 HTTP MinIO 地址
