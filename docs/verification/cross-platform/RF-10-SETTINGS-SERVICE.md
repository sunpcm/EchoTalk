# RF-10 用户设置业务服务边界

2026-10-29 的 RF-10 将设置业务从路由抽出。2026-12-12 完成仓内调用和测试替换点迁移，退役七个路由辅助函数及静态命名空间类 `UserSettingsService`。两者均为内部 Python 接口。原始约定见 [RF-10 历史方案](../../archive/2026-11-21-document-consolidation/MVP_REFACTORING_REMEDIATION_PLAN.md)。若有仓外工具直接导入旧名称，接入前先迁移。HTTP 字段、版本与回滚见[设置协议](../../VOICE_PRESETS_AND_PRACTICE.md#设置协议和部署)。

## 当前职责

- [路由](../../../backend/routers/user.py)限定当前账号，依次锁定用户和设置，加载最新行并在同一事务校验、应用、刷新。首次创建也取用户锁。主题保存会等待同账号正在进行的凭据校验。
- [设置服务](../../../backend/services/user_settings_service.py)只提供模块函数，处理展示状态、方案权限、版本冲突、凭据归属、验证与加密写入。校验只接收所需的验证服务。新密钥按当前平台或角色验证并加密。主题写入不读取旧密钥，切换平台不能沿用另一平台的密钥。服务不导入路由，不持有用户请求或密钥。
- [验证服务](../../../backend/services/validation_service.py)负责并行预算、清理和 `as_validation_result` 转换。错误只返回约定字段与代码。客户端按平台或角色显示本地文案，不拼接供应商响应。409 时重新加载，不能自动重送密钥。
- 测试以被调用模块为替换点。HTTP 测试保留注入的 `routers.user.ProviderValidationService` 和 `encrypt_api_key`，直接测试改为调用设置服务函数。并发写用[真实双连接测试](../../../backend/tests/test_voice_settings_pg.py)核对首次创建和已有行的锁等待、409、外呼目标及读回。保留跨平台隔离、脱敏、权限和事务回滚断言。
