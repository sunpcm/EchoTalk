# Compose 启动与系统就绪合同

状态：方案 A 已确认。本文约束 EchoTalk 的基础设施就绪和容器启动顺序，不表示某个用户具备练习
权限，也不把 schema 升级等同为 B1 生产数据切换。

## 系统就绪

`GET /api/health/system-ready` 是公开的基础设施 readiness 接口：

- 不依赖用户身份、`get_db`、套餐、BYOK、Provider、IdP 或 LiveKit 配置；无 Bearer 或携带错误
  Bearer 都不改变结果。
- 只使用共享 PostgreSQL 连接执行 `SELECT 1`，不读取或写入用户表，不映射或创建 `User`。
- 查询、连接或资源释放失败时返回 typed `503` 和固定通用正文 `{"status":"not_ready"}`，不得返回
  底层异常、数据库地址、凭据或配置。
- 本次连接和会话资源必须在 HTTP 响应开始前释放。数据库连接/查询操作使用 0.5 秒预算，为当前
  asyncpg graceful close 最多约 2 秒的清理预留余量；完整 readiness 响应目标小于 3 秒。
- 成功返回 typed `200` 和固定正文 `{"status":"ready"}`。

既有 `GET /api/health/ready` 继续要求认证，并继续根据当前用户及练习配置判断就绪。新系统探针
不得复用、覆盖或改变该接口的函数、认证和 OpenAPI 语义。

## Compose 启动顺序

启动依赖固定为：

1. `echotalk-postgres` 通过自身 healthcheck。
2. 一次性 `echotalk-migrate` 使用既有 backend API 角色镜像、同一 `DATABASE_URL` 和现有环境边界
   执行 Alembic `upgrade head`；它设置 `restart: "no"`，成功退出后才放行其他后端服务。
3. `echotalk-api`、`echotalk-agent`、`echotalk-analysis-worker` 均同时依赖 PostgreSQL
   `service_healthy` 与迁移 `service_completed_successfully`。
4. `echotalk-api` 使用镜像已有 Python 标准库在容器内请求
   `http://127.0.0.1:8000/api/health/system-ready`。探针使用
   `urllib.request.ProxyHandler({})` 构建无环境代理 opener，确保 `HTTP_PROXY`、`HTTPS_PROXY`
   等变量不会把 loopback 请求导向代理；HTTP 超时为 4 秒，容器 healthcheck 超时保留 5 秒。
   请求不嵌入用户 Token。
5. `echotalk-web` 仅在 `echotalk-api` 为 `service_healthy` 后启动。

迁移失败、非零退出或超时不得放行 API、Agent 或 Worker。禁止硬编码凭据。

历史 `system-ready` 探针改造的范围仅限基础设施就绪检查，未为探针引入真实外部服务、迁移文件、
依赖或公开配置。这项范围限制不约束独立产品迁移及其配置。平台通话等产品变更按各自契约评审和
执行迁移，仍须通过上述启动门禁。

## 新库播种与 Worker 消费

对已确认的新库，先在仓库根目录显式执行以下命令。确认数据库目标和迁移范围后再执行，命令会
启动 PostgreSQL、执行迁移并写入参考技能。只有播种成功才继续首次整栈启动。

```sh
docker compose run --rm --build echotalk-seed && docker compose up -d --build
```

- 一次性服务 `echotalk-seed` 属于 `bootstrap` profile，显式指定服务时启用，默认 `up`
  不播种。它同样等待 PostgreSQL 健康和迁移成功，使用 API 角色和迁移所用的数据库地址，
  只执行 `python -m seed_reference_data`，不加载后端其他运行配置。
- 播种在同一事务内按 `SEED_SKILLS` 补齐 10 个内置 ID，保留已有内容和扩展技能。再次执行
  新增 0 项。写入或核对失败则回滚并非零退出，检查目标库、迁移与权限后再显式重试。
- Worker 在每次分析领取事务内先核对上述完整 ID 集。缺项时记录缺失的内置 ID，暂停分析
  恢复与领取，不消耗尝试次数。缺项变化时再次告警，补齐后下一轮自动恢复。查询异常会回滚并
  记录异常类型。扩展 ID 不能抵消缺项，未知标签仍按账本原规则处理。
- 领取和写账属于两个事务。写账事务按 Job、User、技能 ID 的顺序取锁，在同一次
  `SELECT ... FOR KEY SHARE` 中核对本批候选技能，持锁到该事务结束。若已删除本批涉及的
  内置项，整批来源、完成事件、观察和知识状态一起回滚，走既有 `analysis_failed` 有限重试。
  已注册扩展技能正常映射，未注册扩展仍计入未映射数。没有候选时不查技能表。
- 同一进程轮流处理分析和目标，每轮各至多一项。各自恢复和领取使用独立事务，提交后立即处理，
  停机时不预领下一项。已提交但来不及执行的任务仍按超时恢复。单队列异常不阻止另一队列轮询，
  两边同轮均抛出未处理异常时进程失败退出。目标判定不依赖技能播种，系统就绪探针也不检查技能。
- 存量库发现缺项时先只读盘点未映射观察和受影响批次，补齐可能改变历史重放结果。单独评审
  恢复方案，禁止直接套用新库命令或自动重写账本。播种不变更学习事件、历史终态或切换标记。

## Web 语音代理

API 和 Agent 共用一组运行时配置。请从同一个来源提供同一项目的 `LIVEKIT_URL`、
`LIVEKIT_API_KEY`、`LIVEKIT_API_SECRET`。默认使用 Compose 变量文件。使用其他
`--env-file` 或受控进程环境时，须在该来源一次提供全部三项。shell 会逐项覆盖变量文件，
不要混用多个来源。迁移、播种和分析 Worker 的环境保留原边界。

- 两个服务共用同一个入口。它先将 Compose 插值得到的三项与服务 `env_file` 中的原组比较，
  再把选定的一组写入进程环境，移除临时变量并执行原启动命令。配置值不进入命令或构建参数。
- 地址非空时三项均须非空白。相对服务文件只改变一项或两项时，入口在启动应用前退出，
  只提示 `Incomplete or conflicting LiveKit configuration`。同址轮换签名时在共用的
  服务文件和默认插值来源中同步更新整组，清除残留的 shell 覆盖，再重建 API 和 Agent。
- 地址缺失或显式置空时，入口清空三项，不沿用原签名。Web 默认目标也置空。
  `CALL_LEASE_MODE=livekit_cloud` 仍要求完整有效的配置。
- Compose 插值后无法追溯每一项来自哪个文件或 shell。入口只能检查完整性及相对原组的
  部分变更，不能证明签名属于目标项目。上线前仍须验证项目归属。不要记录完整的
  `docker compose config` 输出、容器环境或签名值。

Web 只接收 `LIVEKIT_UPSTREAM`，默认采用同一组插值的 `LIVEKIT_URL`，不加载后端服务的
`env_file`。仅在确需独立网关时显式设置非空 `LIVEKIT_UPSTREAM` 覆盖 Web 目标，
部署前须验证网关指向相同的 LiveKit 项目。

- 填写 WSS 或 HTTPS 源地址，可带端口或末尾斜杠。Web 将 WSS 转成 HTTPS，保留 WebSocket
  升级、Host 和 SNI 设置。非法协议、凭据、路径、查询参数和配置指令均拒绝启动 Web。
- 两项都为空时 Web 明确记录提示，仅 `/livekit-ws/` 返回 503，页面与 API 仍可使用。
  不回退到任何外部项目，不改变构建认证、后端租约检查或系统就绪语义。

<a id="目标判定器-v3-发布与回滚"></a>

## 目标判定器 v4 发布与回滚

`deterministic-goal-v4` 随 API 创建任务时写入，Worker 按自身版本判定。领取不按版本过滤。
新旧任一方向混跑都可能让另一版本的任务以 `succeeded / not_assessed` 结束。终态不会补判，
禁止用滚动替换或普通整栈 `up` 直接跨版本切换。仅从 v3 升到 v4 无需变更数据库结构。

同时升级会话启动协议时，先备份并验证可恢复，停新通话、配置写入及签发，处理在途会话。以下第 3 步停旧实例后，在维护窗口按 `voice_presets_v1` → `session_startup_pending` 迁移，再统一切换 API、Agent、Worker 和客户端。历史行及未显式赋值的插入默认关闭取消窗口。旧签发者不能清除新记录的待启动标志，禁止与新取消接口混跑。回退时先停流并停新写入与签发，排空相应任务。单独退回 `voice_presets_v1` 会丢失待启动标志，保留会话状态。再升级也不能据此恢复可取消资格。更早版本另见[凭据回滚约束](VOICE_PRESETS_AND_PRACTICE.md#设置协议和部署)。

1. 记录当前与目标镜像版本并保留回滚镜像。暂停目标任务生产，包括所有结束会话入口和后台
   结束路径，等在途写事务提交。暂时保留旧版 Worker。
2. 让旧版 Worker 排空任务。使用下列只读查询确认所有版本的 `pending`、`running` 均为零，
   包括等待重试和等待超时恢复的任务。未排空先处理阻塞，禁止手改版本或批量标记完成。
3. 停止全部旧版 Worker，确认没有自动重启的旧实例，复查队列仍为空。保持流量暂停，
   同步切换 API 与 Worker 到同一发布版本，确认所有生产者和消费者都使用 v4，再恢复流量。
   `system-ready` 只能证明数据库连接可用。
4. 回滚时同样先暂停生产并等在途写入完成。已产生 v4 任务时保留或恢复可用的 v4 Worker
   排空，再停止全部 v4 Worker，复查队列，恢复配套旧 API 与旧 Worker，核实同版后再开放流量。
   若无法安全排空，保持暂停并单独评审，禁止让旧 Worker 接管遗留 v4 任务。

```sql
SELECT evaluator_version, status, count(*)
FROM goal_runs
WHERE status IN ('pending', 'running')
GROUP BY evaluator_version, status;
```

意外遗留的 v1/v2/v3 待处理任务仍保留冻结版本与证据，v4 Worker 执行时按原版本保护写
`not_assessed`。不重判历史终态，不修改目标或材料版本。

## 切换边界

Compose 的 `upgrade head` 只升级 schema。它不会自动执行 B1 `prepare`、`baseline` 或
`traffic_resumed`，也不会恢复旧 worker。B1 切换期间全部新旧 worker 必须保持停止，直到人工确认
`traffic_resumed`；不能把容器启动或 schema 升级写成生产数据切换已完成。

容器 readiness、Fake API、Compose 静态依赖图和真实 B1 切换验收是不同证据。真实 Provider、IdP、
LiveKit、原 Compose 整栈、生产数据和设备验收仍需分别记录。
