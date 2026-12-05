## MODIFIED Requirements

### Requirement: xActionSheet 操作菜单

系统 SHALL 提供 `xActionSheet(title, options, onSelect)`，iOS 使用 `ActionSheetIOS`，Android 使用不受原生 Alert 三按钮限制的可滚动操作面板，开发预览 Web 使用底部滑出菜单。

#### Scenario: iOS 原生
- **WHEN** 在 iOS 上调用
- **THEN** 显示 iOS 原生 ActionSheet

#### Scenario: Android 完整操作列表
- **WHEN** 在 Android 上传入多于三个操作项
- **THEN** 所有操作均可访问，选择后仅调用对应的原始索引，不截断列表

#### Scenario: Android 取消和隐私保护
- **WHEN** 用户点击取消、遮罩、系统返回键，或菜单展示期间锁定、挂起、切换账号
- **THEN** 关闭面板，取消不执行业务操作，隐私失效后不能触发旧回调

#### Scenario: Web 底部菜单
- **WHEN** 在开发预览 Web 上调用
- **THEN** 渲染从底部滑出的 iOS 风格菜单，每项独立按钮，最下方为「取消」

#### Scenario: destructive 项标记
- **WHEN** 选项中某项 `destructive=true`
- **THEN** 该项在 iOS、Android 和开发预览 Web 中使用危险操作样式
