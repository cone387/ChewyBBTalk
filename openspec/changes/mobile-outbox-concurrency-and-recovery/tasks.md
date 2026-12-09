## 1. 附件保留、超时与错误分类

- [x] 1.1 在 `mobile/src/services/pendingMedia.ts` 为 `PendingMedia` 增加可选 `size?: number` 字段，在 `retainMedia` 中记录文件体积，并在 `uploadRetainedMedia` 执行前检查原生保留文件是否存在，缺失时抛出带 `code: 'local_file_missing'` 的不可重试错误
- [x] 1.2 在 `mobile/src/services/api/mediaApi.ts` 与 `mobile/src/services/fileRequest.ts` 支持透传外部 `AbortSignal`，并按媒体类型/体积区分上传超时（视频或 > 5MB 为 180 秒，其余保持 60 秒）
- [x] 1.3 修复 `mobile/src/screens/ComposeScreen.tsx` 中 `uploadPending` 的 `catch {}` 吞错逻辑，向页面提示与 `pendingMedia[i].error` 透出具体失败原因（含服务端 400 超限/超时/网络失败）

## 2. 并发调度、有界重试与单条取消

- [x] 2.1 在 `mobile/src/services/outbox.ts` 扩展 `QueuedSubmission` 兼容字段（`attempts`、`lastAttemptAt`、`nextRetryAt`、`lastError`），将 `drainOutbox` 重构为有界并发池（最多 3 条并发，重媒体最多 1 条，同 `recordId` 严格串行）
- [x] 2.2 在 `mobile/src/services/outbox.ts` 实现单条记录内附件有界并发上传（最多 2 个），并通过 `mutate()` 按 `media.id` 原子更新已上传附件列表，防止并发写覆盖
- [x] 2.3 在 `mobile/src/services/outbox.ts` 实现指数退避重试（15s → 45s → 120s，最多 3 次后自动转 `failed`）、重试期间保留 `lastError` 不清空，以及单条可重试失败不阻塞后续记录
- [x] 2.4 在 `mobile/src/services/outbox.ts` 新增 `cancelSubmission(id)`（中止单条 `AbortController` 并转 `failed`）、`discardSubmission(id)`（移除待同步项并清理关联草稿）与 `retrySubmission(id)`（重置退避并允许针对单条立即调度），并在会话切换时中止全部在途请求
- [x] 2.5 更新 `mobile/src/components/OutboxSync.tsx`，适配基于 `nextRetryAt` 的轻量唤醒调度，避免卡死条目每 30 秒盲目全量撞墙

## 3. 同步页诊断信息与自救交互

- [x] 3.1 更新 `mobile/src/screens/OutboxScreen.tsx`：展示每个待上传附件的大小、已重试次数、上次失败原因（`syncing` 与 `queued` 期间持续可见）及下次重试时间
- [x] 3.2 在 `mobile/src/screens/OutboxScreen.tsx` 补齐操作按钮：`syncing` 态提供「停止同步」，`queued`/`failed` 态均提供「修改记录」与二次确认「放弃删除」，`conflict` 态提供二次确认「放弃本机修改」；修改 `queued` 记录时先允许调用 `reviseSubmission`
- [x] 3.3 更新 `mobile/src/components/OutboxNotice.tsx`，在存在连续重试或 `failed` 记录时明确提示需查看原因，而非仅显示“正在同步…”

## 4. 测试验证与配置文档

- [x] 4.1 扩充 `mobile/__tests__/services/outbox.test.ts`，覆盖：视频卡住时新文本记录并发完成、同 `recordId` 串行、单条多附件并发原子落盘、连续失败 3 次转 `failed`、本机文件缺失直接转 `failed`、单条中止不影响其他并发条目、旧格式队列平滑兼容
- [x] 4.2 扩充 `mobile/integration/Outbox.integration.tsx` 及 `ComposeScreen` 上传测试，验证真实错误原因展示、停止同步、编辑 `queued` 记录与放弃删除流程
- [x] 4.3 在 `.env.example` 与 `docs/configuration.md` 补充视频场景下调整 `ATTACHMENT_MAX_FILE_SIZE` 的建议说明，运行移动端单测、集成测试、TypeScript 检查与 `node scripts/check-root-layout.mjs`
