## Why

移动端离线同步队列当前严格单线程 FIFO 执行，且在遇到无 HTTP 状态码或 5xx/超时错误时直接 `return` 终止整轮同步并无限重试，导致单条大视频或故障记录永久阻塞后续所有新增记录；同时每次重试会清空 `error`、编辑页 `catch {}` 吞掉真实上传报错，且同步记录页缺少取消、编辑待同步项与放弃删除入口，用户既看不到失败原因也无法自救。

## What Changes

- 将移动端同步队列升级为**有界并发 + 同记录串行 + 快慢车道隔离**调度：独立新记录可并发同步（默认最多 3 条并行），重媒体（视频/大附件）上传受独立并发上限约束（最多 1–2 个），避免大视频阻塞纯文本或轻量图片记录；同一 `recordId` 的多次编辑仍严格串行以保障乐观锁版本一致。
- 为单条记录内的多附件支持有界并发上传（最多 2 个），并通过原子更新按 `media.id` 移除已上传附件，消除并发回写覆盖。
- 引入**有界自动重试与指数退避**：记录 `attempts`、`lastAttemptAt`、`nextRetryAt` 与 `lastError`，自动重试期间不清空上次失败原因；连续失败达上限（默认 3 次）或检测到本机附件文件缺失时自动转为 `failed`，绝不阻塞队列中其他记录。
- 放宽视频/大附件上传超时（如视频 180 秒），并在编辑页与同步页透出具体失败原因（含超限、超时、断网、文件丢失等）与附件大小，修复 `ComposeScreen` `catch {}` 吞错。
- 在 `OutboxScreen` 补齐用户自救能力：支持中止正在同步的单条请求（独立 `AbortController`）、允许编辑 `queued` 与 `failed` 记录（便于删改问题附件后重发）、支持二次确认删除/放弃卡死记录，以及针对单条记录立即触发重试。
- 在 `.env.example` 与部署文档补充视频场景下 `ATTACHMENT_MAX_FILE_SIZE` 的推荐配置说明（不改变默认安全值）。

## Capabilities

### New Capabilities
- `mobile-outbox-sync`: 移动端离线同步队列的有界并发调度、快慢车道隔离、有界退避重试、错误诊断可见性与单条取消/编辑/放弃自救能力。

### Modified Capabilities
- `attachment-storage`: 补充移动端大附件（视频）上传超时与真实错误信息透出要求，以及本地附件缺失的不可重试判定。

## Impact

- 移动端核心服务：`mobile/src/services/outbox.ts`、`mobile/src/services/pendingMedia.ts`、`mobile/src/services/api/mediaApi.ts`、`mobile/src/services/fileRequest.ts`。
- 移动端界面与触发器：`mobile/src/components/OutboxSync.tsx`、`mobile/src/components/OutboxNotice.tsx`、`mobile/src/screens/OutboxScreen.tsx`、`mobile/src/screens/ComposeScreen.tsx`。
- 测试：`mobile/__tests__/services/outbox.test.ts`、`mobile/integration/Outbox.integration.tsx` 及相关上传/编辑单测。
- 配置与文档：`.env.example`、`docs/configuration.md`。
- 无需后端数据库迁移或 API 破坏性变更；旧版已持久化在 AsyncStorage 中的 `outbox:<scope>` 条目向后兼容。
