# iPhone 随机记录提醒实施计划

> 执行者按复选框推进，可使用 superpowers:subagent-driven-development 或 superpowers:executing-plans。

**目标**　用户在当天留下第一条记录前收到提醒，成功保存后结束当天所有提醒。

**架构**　FastAPI 持久化随机计划与每日完成状态，独立 worker 在发送前检查并通过 Expo 投递到 APNs。iPhone 负责授权、设备绑定、通知动作与编辑器导航。

**技术栈**　Python、SQLAlchemy、Alembic、Expo SDK 54、React Navigation、Jest。

**规格**　[随机记录提醒设计与卡片效果图](../specs/2026-12-07-random-record-reminders-design.md)

## 执行状态

服务端、部署和 iPhone 客户端已实现并经过独立审阅。自动化验证已完成。任务 6 中 TestFlight 构建、APNs 签名投递与 iPhone 锁屏实测待执行。[验收记录](../../../mobile/RELEASE_READINESS.md)

## 全局约束

- 首版 iPhone，默认关闭。默认时段 09:00–21:00，常规随机次数 2–4，支持 1 ≤ N ≤ M ≤ 8。时段内相邻随机点至少间隔 30 分钟。
- 窗口结束后第 10 分钟开始，每 10 分钟检查并提醒一次。用户点「稍后 30 分钟」暂停，届时仍为零记录才恢复。当地午夜结束，当天已完成标识不因删除记录而撤回。
- 所有端共享服务端完成标识，首次开启也查当天已有记录。锁屏文案为「要 BB 什么吗？」「小事也行，记一句吧。」唯一自定义动作为「稍后 30 分钟」。
- 后端命令在 backend/ 执行，移动端命令在 mobile/ 执行；部署变量只维护于仓库根配置。每项完成后检查差异并单独提交。

## 重点复核

1. 夏令时和 24:00 边界不会挤出跨日提醒（任务 1）。
2. 已在 Web 写过再授权，以及删掉当天唯一记录，都不会重新发送（任务 2）。
3. 相邻 worker、结果不明的 HTTP 超时和旧 token 的异步回执都不会产生错误重发或解绑（任务 4）。
4. 21:10 点稍后，21:20 和 21:30 都安静，21:40 最多一条（任务 3）。
5. 锁屏冷启动、隐私解锁、换账号叠加时，旧动作不会进入新账号的草稿（任务 5）。

## 任务 1 · 可复现的本地日期计划

- [ ] 新增 backend/tests/unit/test_reminder_schedule.py。在固定随机种子下断言点数在 [N,M]、每段恰有一点、相邻间距 ≥ 30 分钟。覆盖单点、最短窗口、夏令时跳过与重复小时。对 21:00 窗口断言第一续提醒为 21:10，最后为 23:50；结束为 24:00 时返回空列表。
- [ ] 运行 `uv run pytest tests/unit/test_reminder_schedule.py` 确认用例先失败。
- [ ] 在 backend/services/reminder_schedule.py 实现纯函数 `regular_times(day, zone, start_minute, end_minute, minimum, maximum, rng) -> list[datetime]` 和 `followup_times(window_end, next_midnight) -> list[datetime]`。输入以本地日期解释，结果均为有时区的 UTC 时间。使用规格中的反向计算最晚分钟算法。
- [ ] 重跑同一文件，通过后提交。

## 任务 2 · 持久化、记录完成与设备设置

- [ ] 在 backend/tests/integration/test_reminder_settings.py 增加默认关闭、配置冲突 409、越权 404、非法范围 422、旧设备刷新不抢占的用例。先写私密记录后开启，当天应已完成；删除唯一记录、重放同一提交后仍完成。回滚的记录事务不能标记完成。
- [ ] 运行 `uv run pytest tests/integration/test_reminder_settings.py` 观察失败。
- [ ] 修改 backend/models/__init__.py，新增 backend/database/migrations/versions/0006_record_reminders.py。建立偏好、绑定、日计划、提醒点和用户每日完成标识；用唯一约束防止同一天重复完成、同轮次重复投递。首次部署不改变旧账号的关闭状态。
- [ ] 在 backend/services/reminder_state.py 提供 `mark_recorded(db, user_id, created_at) -> None`。从 backend/api/routes/records.py 的新建事务调用；仅处理已设置提醒的账号。首次开启和切换时区按新本地日期补查记录。普通编辑或发布评论不调用。
- [ ] 新增 backend/schemas/reminders.py、backend/api/routes/reminders.py，在 backend/api/router.py 注册。实现规格的 settings GET/PUT、devices PUT/DELETE；事务内执行版本校验、显式接管、重排未来计划。离线退出采用仅能撤销原绑定的凭证，重注册后旧凭证失效。
- [ ] 重跑设置、记录与既有迁移测试，在项目支持的数据库矩阵验证约束后提交。

## 任务 3 · 到期、延期和跨日

- [ ] 在 backend/tests/integration/test_reminder_due.py 固定时钟，覆盖 21:10 和 21:20 连续到期、21:25 Web 保存后 21:30 取消、23:50 后跨日终止，以及人工延期样例。检查重复延期请求返回第一次的结果。
- [ ] 运行 `uv run pytest tests/integration/test_reminder_due.py` 确认失败。
- [ ] 新增 backend/services/reminder_due.py。入口 `prepare_due(db, now) -> None` 调用任务 1 的函数，在数据库唯一约束内生成当天计划；跳过停机期间过期点，保留修改配置前的消耗次数。30 分钟最小间距只约束常规点。
- [ ] 在同一服务实现 `snooze(db, user_id, installation_id, occurrence_id, now)`，接入规格的 POST 路由。以服务端确认操作的时间计算 30 分钟，到期与原计划重合时合并；持续阶段从恢复时刻重新计算 10 分钟节奏。发送前再次核对完成、停用、版本、时区与绑定。
- [ ] 重跑到期和设置测试，覆盖双 worker 同一分钟生成计划，全部通过后提交。

## 任务 4 · 可靠投递与独立 worker

- [ ] 在 backend/tests/integration/test_reminder_delivery.py 注入假时钟和假 HTTP 客户端。断言同一任务只外发一次、结果不明不重发、明确限流只在有效期内退避、过期 token 的回执不能撤销更新后的绑定。日志断言不含令牌或记录正文。
- [ ] 运行 `uv run pytest tests/integration/test_reminder_delivery.py` 确认失败。
- [ ] 新增 backend/services/reminder_delivery.py，提供 `run_once(now, client) -> None`。调用 prepare_due，条件更新领取、提交发送中状态、调用 Expo、保存 ticket 和异步回执。中途重启把遗留的发送中标为结果未知；按规格清理超过 30 天的历史。
- [ ] 在 backend/cli/commands.py 与现有 CLI 注册处加入 `python -m cli reminder-worker`，提供单次运行参数用于部署冒烟。修改 docker-compose.yml 使 worker 等待数据库迁移成功，使用相同镜像、数据库与数据卷。根 .env.example 和 backend/README.md 记录配置、启动和暂停方法。
- [ ] 重跑投递和 CLI 测试；在隔离部署以关闭提醒的账号运行一次，无外发请求；通过后提交。

## 任务 5 · iPhone 设置、卡片与冷启动

- [ ] 增加 mobile/integration/RecordReminders.integration.tsx，覆盖默认关闭、授权失败与重试、接管第二台设备、Android 及 Web 隐藏入口。模拟锁屏冷启动，解锁后正文点击只打开 Compose 一次，草稿仍在；切换账号后忽略旧通知。「稍后」仅在服务端成功后反馈。
- [ ] 运行 `npm run test:integration -- RecordReminders` 确认行为用例失败。
- [ ] 用 `npx expo install expo-notifications` 安装适配版本；修改 mobile/app.json 和原生版本配置。新增 mobile/src/services/reminders.ts 负责与任务 2、3 的接口通信，按服务和账号隔离绑定，在 mobile/src/services/auth.ts 对接退出和撤销重试。
- [ ] 新增 mobile/src/screens/ReminderSettingsScreen.tsx，在 SettingsScreen.tsx 和 mobile/App.tsx 注册入口。展示时区、时段、次数、结束后每 10 分钟提醒的说明，沿用已有的权限、草稿和隐私锁交互。
- [ ] 在 mobile/App.tsx 接入前后台通知响应和冷启动响应去重。iOS 通知类别只注册延期动作；常规和持续提醒使用相同标题正文，延期卡仅可点开。发送方与客户端共享载荷版本、类别和动作标识。
- [ ] 运行上述集成测试及 `npx tsc --noEmit`，通过后提交。

## 任务 6 · 端到端发布验收

- [ ] 在测试环境迁移已有数据库副本，使用 TestFlight 构建及 APNs 凭据，在 iPhone 上检查折叠和展开效果、拒绝后重新授权、隐私锁与冷启动。
- [ ] 设置临近结束的合法窗口，观察两轮相隔 10 分钟的服务端投递。记录实际收到时间与回执，分别验证 Web 保存后停止、点稍后后 30 分钟恢复、切换设备及暂停 worker。系统已接手的通知可能稍后才展示。
- [ ] 在 mobile/RELEASE_READINESS.md 登记实际构建号、设备、测试时间和通过项；未执行的真机项目保留待验状态。运行后端测试、移动端集成测试、根目录检查及 diff 检查后提交验收记录。
