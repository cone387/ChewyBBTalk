## Why

原生端冷启动把令牌刷新和欢迎文案请求放在进入首页的路径上，断网、慢网或服务无响应时无法及时开始记录。现有菜单、撤销、加载错误、附件和同步处理还存在按钮承诺与真实结果不一致的问题，需要在保留防窥保护的前提下补齐可靠性。

## What Changes

- 已登录且有有效本机用户缓存时，先恢复本机会话，过期令牌后台刷新；欢迎文案等待不遮挡首页，开始操作后迟到文案不再打断输入。
- 编辑器只等待附件本机保留和草稿持久化，显式保存后由现有 outbox 上传；无修改的旧记录不允许更新。
- Android 多操作菜单完整展示；可见性限定为 public/private；撤销删除在点击时立即取消业务计时。
- 区分首次、刷新、分页失败和真实空态；私密附件统一鉴权下载后打开，并处理锁定、账号切换、失败与临时文件清理。
- 同步队列增加暂停并转回草稿、保留服务器版本、冲突另存新记录；结果未知时先核对，不宣称已撤销服务器操作。
- 手动锁定独立于倒计时显示和自动锁定开关；批量标签明确为替换并支持清空。

## Capabilities

### New Capabilities

- `native-offline-editing`: 本地优先启动、非阻塞欢迎页、离线草稿及附件保存和后台同步。
- `native-interaction-reliability`: 撤销、加载失败、受保护附件、队列处理、无修改更新、手动锁定及批量标签的可靠交互契约。

### Modified Capabilities

- `auth`: 明确原生端本机缓存可用时，即使 access token 已过期也不等待网络恢复本机会话，同时保留服务端明确拒绝后的退出行为。
- `cross-platform-alert`: Android 操作菜单不再使用受三按钮限制的原生 Alert，改用完整可滚动面板。

## Impact

- 启动与认证：`mobile/App.tsx`、`mobile/src/services/auth.ts`、`mobile/src/components/WelcomeGate.tsx`、`mobile/src/services/welcomeOpening.ts`。
- 菜单及列表：`mobile/src/utils/crossAlert.ts`、`mobile/src/components/NativeActionSheet.tsx`、`mobile/src/components/UndoToast.tsx`、`mobile/src/hooks/useBBTalkActions.ts`、`mobile/src/screens/HomeScreen.tsx`、`mobile/src/store/slices/bbtalkSlice.ts`。
- 编辑与附件：`mobile/src/screens/ComposeScreen.tsx`、`mobile/src/services/openAttachment.ts`、`mobile/src/services/shareService.ts`、`mobile/src/components/AttachmentOpenButton.tsx`、`mobile/src/components/BBTalkCard.tsx`、`mobile/src/screens/RecordDetailScreen.tsx`。
- 队列与设置：`mobile/src/services/outbox.ts`、`mobile/src/screens/OutboxScreen.tsx`、`mobile/src/components/OutboxNotice.tsx`、`mobile/src/hooks/usePrivacyMode.ts`、`mobile/src/screens/SettingsScreen.tsx`、`mobile/src/components/TagPickerModal.tsx` 及相关可见性类型、组件和测试。
- 不修改后端 API、数据库或部署配置，不修改 `frontend/` 生产 Web；复用已有依赖，不新增运行时依赖。原生真机体验须独立验收，测试与 bundle 导出不等于安装包或真机验收。
