## MODIFIED Requirements

### Requirement: 用户注册
系统 SHALL 提供 `POST /api/v1/bbtalk/auth/register` 接口，接受 `username` + `password`（可选 `email`、`display_name`），执行与修改密码一致的密码复杂度校验（至少 8 位、非纯数字、拒绝常见弱口令且不得与用户名相同），创建 User + 密码 Identity，并直接返回 JWT token 对。

#### Scenario: 弱密码拒绝
- **WHEN** 注册提交的 `password` 长度小于 8、为纯数字、命中常见弱口令或与 `username` 相同
- **THEN** 系统返回 400 与明确中文原因，不创建用户

### Requirement: 删除账户
系统 SHALL 提供 `POST /api/v1/bbtalk/user/delete-account`，要求二次密码确认，删除该用户在数据库中的所有数据（BBTalk、Tag、Comment、Attachment 元数据、StorageSettings、Token 与会话），并在提交后彻底清理该用户的本地/S3 物理附件文件及服务端账号备份目录。

#### Scenario: 注销同步清理物理附件与备份
- **WHEN** 用户提交正确密码确认注销，且其名下存在本地/S3 附件与服务器备份文件
- **THEN** 系统删除数据库记录后同步移除对应的物理附件文件与 `BACKUP_ROOT` 下该账号备份目录，并返回成功响应

#### Scenario: 远程 S3 清理异常不阻断注销
- **WHEN** 注销期间某个外部 S3 对象删除因网络原因失败
- **THEN** 系统记录脱敏告警日志并继续清理其余本地附件与备份，不回滚已确认的账号注销
