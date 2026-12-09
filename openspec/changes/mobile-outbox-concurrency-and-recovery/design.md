## Context

当前移动端离线同步链路（`mobile/src/services/outbox.ts`、`mobile/src/components/OutboxSync.tsx`、`mobile/src/screens/OutboxScreen.tsx`、`mobile/src/screens/ComposeScreen.tsx`）存在以下结构性问题：

1. **严格单线程 + 队头阻塞**：`run()` 按 FIFO 顺序处理队列，任意一条记录遇到无 `status` 或 `>=500`/`408`/`429` 错误时直接 `return` 终止整轮同步，后续完全独立的新记录无法执行。
2. **无限死循环重试**：没有重试次数上限与退避时间，每 30 秒定时器、新增记录或切回前台都会反复撞击同一条卡死记录（尤其是超过 10MB 或 60 秒超时的视频）。
3. **诊断黑盒**：每次开始重试先将 `error` 清空为 `undefined`；`ComposeScreen` 上传失败时 `catch {}` 吞掉原始错误信息；`OutboxScreen` 既不展示附件大小与重试次数，也不保留上次失败原因。
4. **缺少用户逃生口**：`syncing` 态没有任何操作按钮，`queued` 态无法编辑，整个同步页不支持放弃/删除卡死记录或中止正在卡住的上传请求。

## Goals / Non-Goals

### Goals
- 独立新记录之间支持有界并发同步，单条视频或故障记录绝不阻塞其他记录。
- 同一条已有记录（相同 `recordId`）的多次编辑保持串行，不破坏服务端版本冲突检测（`expectedUpdatedAt`）。
- 附件上传具备有界并发、合理超时、本地文件存在性校验与原子持久化。
- 失败原因、重试进度、文件大小全程可见，用户可在 `OutboxScreen` 随时中止、编辑或放弃问题条目。
- 完全兼容已持久化在 AsyncStorage 中的旧格式 `outbox:<scope>` 条目。

### Non-Goals
- 本次不实现原生操作系统后台保活任务（Background Upload Session）；应用被系统挂起后仍在前台恢复时继续。
- 本次不引入断点续传/分片上传协议（仍复用现有 `POST /api/v1/attachments/files` 接口）。
- 本次不修改 Web 端或桌面端的草稿/上传逻辑。

## 方案选型（Decisions）

### 1. 调度模型：有界并发池 + 同 `recordId` 串行 + 重媒体车道限流
- **方案**：
  - 维护按 `session.generation` 隔离的调度器，支持最多 **3 条记录并发同步**（`MAX_CONCURRENT_SUBMISSIONS = 3`）。
  - **快慢车道隔离**：将包含视频或大附件（如 `mime.startsWith('video/')` 或单文件 > 5MB）的记录视为重媒体任务，重媒体同时最多占 **1 个槽位**（`MAX_CONCURRENT_HEAVY = 1`），确保剩余 2 个槽位始终可供纯文本、小图、语音等轻量记录即时同步。
  - **同记录串行锁**：若多条待同步项拥有相同的 `recordId`，同一时间只调度最早的一条，防止同一记录并发 `PATCH` 导致自冲突。
  - **单条内多附件并发**：单条记录内最多 **2 个附件并行上传**（`MAX_CONCURRENT_MEDIA_PER_ENTRY = 2`），每上传成功一个即通过 `mutate()` 原子读取最新队列并按 `media.id` 移除（替代旧版 `pendingMedia.slice(1)`），防止并发回写覆盖。
- **单条触发独立执行**：用户在 `OutboxScreen` 点击某条记录的“重试同步”时，可直接触发调度器按空余槽位立即调度该条，不再因复用旧 Promise 而被卡死的队头吞掉。

### 2. 有界自动重试、指数退避与不可重试细分
- **方案**：
  - `QueuedSubmission` 新增可选兼容字段：`attempts?: number`、`lastAttemptAt?: string`、`nextRetryAt?: string`、`lastError?: string`。
  - 区分错误类型：
    - **明确不可重试**（直接转 `failed`）：4xx（除 408/429）、编辑冲突（转 `conflict`）、**本机保留文件不存在/不可读**（`local_file_missing`）、用户主动取消。
    - **可重试错误**（网络断连、超时、408、429、5xx）：`attempts += 1`，保留 `lastError` 与 `error`，设置退避时间（如 15s → 45s → 120s），**绝不 `return` 阻断其他记录**；当 `attempts >= 3`（可配置常量 `MAX_AUTO_ATTEMPTS = 3`）时自动降级为 `failed`，提示用户检查网络/附件大小后手动重试或编辑。
  - 重试开始进入 `syncing` 时**保留 `lastError`**（不抹除上次失败原因），仅在成功同步后清除错误字段。
  - 用户手动点击“重试同步”或“修改后重试”时重置 `attempts = 0`、`nextRetryAt = undefined` 并立即进入调度。

### 3. 单条请求中止与用户自救能力
- **方案**：
  - 调度器为每条运行中的条目维护独立的 `AbortController`（`activeControllers: Map<string, AbortController>`），透传 `signal` 到 `uploadRetainedMedia` / `fileRequest` / `bbtalkApi`。
  - `OutboxScreen` 操作矩阵：
    - `syncing`：显示当前上传进度/重试提示 + 上次失败原因（如有）+ **「停止同步」**（中止当前请求并转为 `failed` 便于编辑或放弃）。
    - `queued`：显示下次重试时间/上次失败原因 + **「立即重试」**、**「修改记录」**、**「放弃删除」**（二次确认）。
    - `failed`：显示具体原因 + **「重试同步」**、**「修改后重试」**、**「放弃删除」**（二次确认）。
    - `conflict`：保留现有比较与覆盖流程 + **「放弃本机修改」**（二次确认）。
  - 放弃删除某条记录时，若该条目有未提交的本地草稿副本，交由 `pruneRetainedMedia` 在无引用后安全回收，不误删其他条目引用的文件。

### 4. 视频超时与错误信息透出
- **方案**：
  - `PendingMedia` 新增可选 `size?: number` 字段，在 `retainMedia` 阶段（原生通过 `FileSystem.getInfoAsync`、Web 通过 `blob.size`）记录文件大小，供 UI 展示与超时判定。
  - 上传超时按媒体类型/体积区分：普通图片/音频/小文件保持 `60_000ms`，视频或 > 5MB 附件放宽至 `180_000ms`。
  - 修复 `ComposeScreen.tsx` `uploadPending` 中的 `catch (error: any)`，直接向用户和 `pendingMedia[i].error` 透出具体失败原因（例如服务端返回的“文件为空或超过大小限制”、超时提示或网络异常）。

### 未采纳方案及原因
- **未采纳：完全无限制并发（`Promise.all` 所有待同步记录）**
  - *原因*：移动端上行带宽有限，同时上传多个大视频会互相抢占带宽导致集体 60s/180s 超时，同时增加内存峰值与后端瞬时并发压力。
- **未采纳：继续单线程队列，仅把失败项移到队尾**
  - *原因*：在队头视频上传耗时 2–3 分钟期间，用户新记的纯文本或截图依然要干等 2–3 分钟才能同步到服务器，体验仍明显落后于快慢车道并发。
- **未采纳：本次直接引入后端分片上传/断点续传**
  - *原因*：需要改动后端协议、存储临时分片与清理机制，属于跨端大变更；先通过并发调度、放宽视频超时、清晰报错与自救逃生口解决当前卡死问题，后续再按大视频需求单独评估分片上传。

## Risks / Trade-offs

- **[Risk] 并发提交多条记录时，AsyncStorage 读写发生竞态覆盖** → **Mitigation**：所有状态变更继续强制经由 `serializeOutboxWrite` 串行化，且 `mutate()` 每次在锁内重新读取最新数组，仅按 `entry.id` 与 `media.id` 做局部合并，禁止使用闭包里的旧 `entry` 全量覆盖。
- **[Risk] 账号切换或防窥锁定期间，并发中的多条上传请求回写旧数据** → **Mitigation**：会话切换时统一 `abort()` 当前 generation 的全部 `AbortController`，并保留每一异步边界的 `assertSession(session)` 校验。
- **[Risk] 已有手机上已经卡在队列中的旧格式条目没有 `attempts` / `size` 字段** → **Mitigation**：所有新增字段均设为可选，读取时默认 `attempts = 0`、`size = undefined`，升级后冷启动即可平滑接管并按新规则解堵。

## Migration Plan

1. 升级移动端后，冷启动加载现有 `outbox:<scope>` 数据时自动兼容旧条目。
2. 已有卡死视频条目在升级后若仍超限/超时，不会再阻塞其后的全部待同步记录，并在最多 3 次退避重试后转为 `failed` 展示具体原因，用户可直接编辑移除视频或放弃删除。
3. 同步更新 `.env.example` 与 `docs/configuration.md`，提示经常上传手机视频的部署实例适当调大 `ATTACHMENT_MAX_FILE_SIZE`（如 `52428800` / 50MB）。

## Open Questions

- 暂无阻塞决策；后续如视频体积普遍超过 100MB，再单独评估客户端视频压缩或 S3 预签名分片直传。
