# EchoTalk 功能、进度与待办总账（唯一事实来源）

> 本文是产品负责人唯一需要查看的“功能/子功能/当前进度/未验收/待办/卡点/开单”正本。
> 根目录 [`README.md`](./README.md) 保留项目入口、开发启动/配置命令、目录与安全边界；
> [`docs/README.md`](./docs/README.md) 只做文档导航，不维护第二份进度。
> 过时状态页、阶段计划与旧决策准备已归档到
> [旧状态页与阶段计划](./docs/archive/2026-11-21-document-consolidation/)，
> 只作原时点历史，不再作为当前状态权威。
> 有效技术契约、操作手册、验收证据与历史记录仍保留在 `docs/` 原位置，作为实施参考与证据，不承载“当前是否完成”的口径。

## 状态口径

每条小功能或待办，用四档**分别**标注，不用一个词代替全部：

- **代码（Code）**：源码/迁移/脚本/配置是否已存在于当前 `main` 或指定 PR 分支。
- **自动化（Auto）**：单元/Vitest/Playwright/pytest/合成 PG 等本地或 CI 自动化是否已跑通，并绑定提交。
- **真实验收（Real）**：真实 IdP、LiveKit、Provider、设备、媒体、生产数据、部署是否已验证。
- **交付（Delivery）**：代码是否已合入主线；是否已通过正式发布、上架或部署。合入
  `main` 只代表已合入主线，不代表已部署或上架。

“代码已做”不等于“自动化通过”；“自动化通过”不等于“真实验收”；“发布候选通过”不等于“已发布”。
未验证一律写“未验/待验”，不写“已完成”“已通过”“已上线”。

小功能表中“全量矩阵”沿用 [PR203 候选期历史记录](docs/archive/2026-12-02-status-snapshot.md)，各项数字和环境绑定原提交。近期回归另列于下方。

## 2026-12-27 P1 修复（本地独立评审通过）

**代码**　分支 `codex/p1-20261227` 基于 #217（`7577872`）。

- **通话**　区分房间连接与外教就绪，分别处理外教等待超时和麦克风权限被拒。复用 12 月 5 日的字幕独立滚动方案，保留宽窄屏手动开启提示。[手工验收](docs/REAL_FLOW_ACCEPTANCE.md#72-通话与手记专项复核)
- **反馈**　结束和历史手记隐藏模拟及来源不明的反馈，保留真实纠错与专项复练。演示语法规则按学生话轮和句子分开匹配。
- **目标**　专项判定器 v4 排除拆成相邻两条转录的明确示范，不重算历史终态。发布前须排空旧任务并同步切换 API 和 Worker。[发布与回滚](docs/COMPOSE_STARTUP_CONTRACT.md#目标判定器-v4-发布与回滚)

**自动化**　以上述基线加本次工作树差异在本机复测。Vitest 1,659 项、Playwright 388 项（Chromium 与 WebKit 各 194 项，零重试）、pytest 2,609 项通过。后端覆盖率 84.62%。前后端静态检查、生成契约、构建及脚本测试通过。保留 131 条前端 lint 警告及 3 条后端测试警告。

**真实验收**　真人通话、设备和真实供应商待验。**交付**　本地独立评审通过，未合入主线或部署。

## 2026-12-13 本地集成与下一步

本地 `main` 已包含两轮评审通过的提交 `340b324` 和 `a4980b9`。下面的复验针对代码提交 `a4980b9`。推送由用户执行，推送后核对远端 CI。实际发布另行确认。

1. **推送与 CI**　推送后核对 GitHub `main` 指向本地版本，确认前端、后端和原生 CI 的结果。先处理失败项，再进入发布验收。
2. **真实语音与学习效果**　在获准的隔离环境先测试硅基流动中国站的合成英语短句，核对转写是否保留学习者的语病。真实通话验收随后覆盖首次回复、停顿、打断、五轮完成率、账单和会后手记。核对真实登录、LiveKit 房间与真机权限。范围和计费按单独授权执行。新增平台先等这批结果。[通话验收](docs/VOICE_PRESETS_AND_PRACTICE.md)
3. **迁移与发布**　在获准的目标环境验证备份恢复。按启动契约暂停新通话、配置写入和签发，排空旧任务，再依次执行 `voice_presets_v1`、`session_startup_pending`，统一切换 API、Agent、Worker 与客户端。上线检查密钥归属、签发与取消互斥、结束后的日周记录及回退行为。[发布顺序与回退](docs/COMPOSE_STARTUP_CONTRACT.md#目标判定器-v4-发布与回滚)
4. **首屏性能**　按需加载通话模块的内存实验使初始 JS gzip 从 298 KB 降到 145 KB。先测冷启动、首次通话延迟和弱网加载失败恢复，再决定是否启用及何时预取。

12 月 5 日的字幕滚动和语音提示改动仍可单独验收。先以新的 `main` 重验，尤其关注移动端字幕与提示交互。

## 2026-12-12 学习闭环与架构精简

**代码**　第二轮 `a4980b9` 基于首轮 `340b324`，两笔均已合入本地 `main`。

- **开始练习**　首次发出创建起五分钟内可同键重试，连续重试不续期。等待登录令牌后在实际发送前再次核对期限。明确新练使用新键。结束在途保护和活动记录刷新覆盖弱网重放。仅能确定尚未签发且无占用的新会话允许取消。已签发后丢包仍需核对活动记录。详见[会话契约](docs/CROSS_PLATFORM_ARCHITECTURE.md#81-cp-02-创建请求幂等)。
- **练习闭环**　新账号可自选五项技能的十门课，推荐加载中、为空或失败时仍可选课。日、周完成记录可只读回看手记，真实错项可发起复练，练对后可继续下一练。按双方转录条数展示日目标，演示发音和无法判断的目标明确标注。详见[通话与复练](docs/VOICE_PRESETS_AND_PRACTICE.md)。
- **通话反馈**　长句超限时提示分句重说。宽屏、窄屏均由用户开启回答提示，限制同轮生成和传输重试。设置失败区分认证、限流、超时、网络与服务故障。
- **精简**　共用启动生命周期、后端会话事务和课程数据，移除设置路由旧委托、知识直写入口、无用依赖及同一 CI 任务内重复的类型检查。保留租约、凭据归属、历史重放和技能双重校验。设置校验仍可能阻塞同账号的主题写入。

**自动化**　12 月 13 日本地合入后，按同一代码提交重新验证。Vitest 85 个文件共 1,650 项，Playwright Chromium 和 WebKit 各 192 项，单 worker 零重试。pytest 2,566 项，覆盖率 84.59%。本机 HTTP 与 PostgreSQL 周报 4 项。两段迁移的升级、逐级回退、再次升级及重复播种通过。格式、生成物、类型、lint 和构建通过。仍有 ESLint 131 条警告、pytest 3 条警告和入口包体积提醒。

**真实验收与交付**　已合入本地 `main`。出具复验记录时仍待用户推送。真实供应商、计费、LiveKit、真机和部署待验，见本页上方待办。

## 2026-12-12 评审整改与单平台通话

本节记录首轮提交 `340b324` 相对 `f1058f7` 的增量及当时的验收结果。两轮集成与最新复验见上方。

| 范围          | 代码与自动化依据                                                                                                                                                                                                                                                                                          | 真实验收和交付边界                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| BYOK 与 VOICE | [方案选择和迁移](docs/VOICE_PRESETS_AND_PRACTICE.md)。硅基流动中国站、OpenRouter 单密钥，保留高级组合和托管。切换、旧草稿、并发版本、失败回滚见 [设置 E2E](apps/vite-app/e2e/platform-settings.spec.ts)、[PG 并发](backend/tests/test_voice_settings_pg.py)、[音频](backend/tests/test_platform_audio.py) | 真实账号、英语识别、打断、延迟、费用及长发言恢复待验。先测硅基流动，再按停顿表现决定是否试百炼实时。 |
| DASH 与 WEEK  | [首页回归](apps/vite-app/e2e/goal-dashboard-flow.spec.ts)覆盖启动及恢复与设置互斥、取消、结束后日周汇总和活动列表一致、快速离开返回                                                                                                                                                                       | 真机权限弹窗、后台恢复及跨时区实机待验。                                                             |
| ANAL 与 BKT   | [原句定位](backend/services/grammar_evidence.py)、[复练与纠错](backend/tests/test_sgec_pipeline.py)。语法按真实纠错与用对目标的会话数分别展示，支持从练习手记开始[专项复练](apps/vite-app/e2e/targeted-practice.spec.ts)                                                                                  | 真实 SGEC 仍默认关闭。补双人盲标和独立迁移表达评估，保留历史 BKT 和重放。                            |
| GOAL 和后台   | [技能检查与写账](backend/tests/test_learning_event_skill_guard.py)、[公平领取](backend/workers/analysis_worker.py)、[酒店与专项判定](backend/services/goal_rules.py)，新库播种及语音上游见[启动契约](docs/COMPOSE_STARTUP_CONTRACT.md)                                                                    | 先盘点存量缺项和受影响批次，排空旧版任务，核对 Web、API 和 Agent 生效配置。未改写历史数据。          |

本地合成回归通过。Vitest 1,535 项、Playwright 370 项（Chromium 和 WebKit 各 185 项，零重试）、pytest 2,530 项（覆盖率 83.87%）。另有 4 项周报浏览器到本机 FastAPI 和独立 PostgreSQL 的集成用例通过。迁移、降级、再次升级和重复播种已用合成库核验。真实通话、原生设备和生产操作仍待单独验收。

## 主线交付与验收

2026-12-02 按主线 `4268bf4` 核对。Web 已可从推荐课程或 DocTalk 进入练习、查看转录与会后报告。下一步优先验高中档在手机上是否看得懂、说得出。生产部署、签名分发和真人教学质量均待单独验收。[此次主线 CI](https://github.com/sunpcm/EchoTalk/actions/runs/46858081913) · [最新主线](https://github.com/sunpcm/EchoTalk/tree/main) · [开放 PR](https://github.com/sunpcm/EchoTalk/pulls)

| 范围                 | 已合入与验收证据                                                                                                                                                                                                                                                                                                                                                        | 剩余问题                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 课程与回答提示       | 推荐课程默认高中档，可选四级、六级。已登录账号在同一设备记住选择。老师按档位提问；回答提示读取当前对话和难度，学生开口或老师换题会清掉旧提示。[#208](https://github.com/sunpcm/EchoTalk/pull/208) · [#209](https://github.com/sunpcm/EchoTalk/pull/209)                                                                                                                 | 在手机上用同一酒店场景做三档对照，记录提示可见性、可说性、是否抢话和延迟。                                                       |
| 语音、语法与学习记录 | 练习手记和严格语法分析（SGEC）已合入，真实语法提供方默认关闭。11 月 27 日在隔离环境用合成音频跑通一轮云端双向语音、双角色转录、会后真实语法推理、学习事件写入及只读重放。[#202](https://github.com/sunpcm/EchoTalk/pull/202) · [#203](https://github.com/sunpcm/EchoTalk/pull/203)                                                                                      | 真人 5 分钟 5 轮、弱网重连、真实身份登录、人工标注及供应商账单待验。真实发音评分尚未接入。                                       |
| 可靠性与安全         | 旧只读查询草稿 [#142](https://github.com/sunpcm/EchoTalk/pull/142) 已关闭，查询能力和遗留回归分别由 [#149](https://github.com/sunpcm/EchoTalk/pull/149)、[#210](https://github.com/sunpcm/EchoTalk/pull/210) 承接。FastAPI 已升至 0.163.2，Vite 已升至 7.3.8。[#212](https://github.com/sunpcm/EchoTalk/pull/212) · [#213](https://github.com/sunpcm/EchoTalk/pull/213) | iOS Capacitor 8.5.0 的补丁、原生重建和分发；另查 Rollup 4.55.1 及历史部署。[#207](https://github.com/sunpcm/EchoTalk/issues/207) |
| 版本与工作区         | 校对时 GitHub 仅有 `main`、开放 PR 为 0。旧 roadmap 分支已清理，常驻和设备验收工作树的保留条件见 [AGENTS.md](AGENTS.md)。[#214](https://github.com/sunpcm/EchoTalk/pull/214) · [#215](https://github.com/sunpcm/EchoTalk/pull/215)                                                                                                                                      | 设备验收工作树核对时为 `80b2a9f`，早于三档和动态提示。开测前核对客户端构建与后端、房间 Agent 的版本。                            |

**自动化证据。** 最近一次依赖补丁验收通过 1,848 项后端 pytest、1,467 项 Vitest 和 334 项 Chromium/WebKit 测试。12 月 2 日核对的主线通过前端、后端、iOS 模拟器构建和 macOS 探针 CI。[补丁集成 CI](https://github.com/sunpcm/EchoTalk/actions/runs/46693591105)

**分级质量证据。** 同一酒店对话先选房，再问延迟退房的费用。两种浏览器、三档、正常与迟到回包共 12 个用例通过；输入为合成转录，模型和媒体边界受控。另由内置 GPT 生成 6 组样例，另一位 GPT 在未知档位时判断 6 组均贴题且档位匹配。本次提示验收的项目供应商调用为 0。下一步用真人和实际服务验证，特别观察小屏上是否要滚动寻找提示。[回答提示契约](docs/CROSS_PLATFORM_ANSWER_RECOMMENDATIONS.md) · [真实流程验收](docs/REAL_FLOW_ACCEPTANCE.md)

11 月 28 日，本机 Web 在桌面和手机宽度均读到三项推荐，并回看了已有的空纠错报告。配对 iPhone 11 的开发签名包完成安装与前台启动，三个只读接口返回 HTTP 200。上述验收基线为 `80b2a9f`，手机麦克风、AI 回复和当次通话报告仍需试用者确认。

11 月的候选测试矩阵、充值前后响应、当时预算和旧 PR 状态已移至[候选期快照](docs/archive/2026-12-02-status-snapshot.md)。历史预算仅对应当时授权的隔离试次。

## 使用流程

1. 选择推荐场景的口语难度后开始练习；也可从 DocTalk 导入文本并选用文档提示词。
2. 在通话中查看实时转录，需要时展开回答提示。换题或开口后按新话轮更新。
3. 结束后由后台任务生成会后报告，按来源记录可用的语法观察并更新技能掌握度。发音目前只有模拟或停用路径。
4. 在 Dashboard 查看每日/周进度、周语法 Top3、技能掌握度与课程推荐。
5. 基础轨用服务端 Provider 配置；自定义轨在设置填写 BYOK 密钥并验证保存。

## 目录技术图

```text
apps/vite-app/                  React + TypeScript + Zustand，共享产品 UI（Web/iOS）
  src/components/               组件（auth、dashboard、session、review、doc-chat、settings、shared）
  src/data/                     只读查询控制器与数据访问 hooks
  src/platform/                 平台识别、地址与生命周期适配
  ios/                          Capacitor iOS 工程
backend/                        FastAPI + SQLAlchemy / Alembic
  livekit_agent/                LiveKit Agent：STT → LLM → TTS
  workers/analysis_worker.py    PostgreSQL 持久化分析任务 Worker
  services/                     分析、BKT 知识追踪、课程与设置等业务
  data/                         版本化离线教学语料（teaching_materials.json）
packages/configs/               共享工具配置
tools/macos-m1-native-probe/    可行性认证探针，非正式桌面工程
docs/                          架构、契约与验收资料
```

目录入口：[大功能总览](#大功能总览) · [小功能明细](#小功能明细) ·
[可行动待办](#可行动待办) · [GitHub 议题](#github-议题) ·
[产品待裁定事项](#产品待裁定事项)。

## 大功能总览

| 域    | 大功能                     | 代码   | 自动化         | 真实验收                                                   | 交付            | 稳定 ID 前缀 |
| ----- | -------------------------- | ------ | -------------- | ---------------------------------------------------------- | --------------- | ------------ |
| AUTH  | 用户身份、账号与隐私       | 部分   | 部分           | 真实 IdP/原生登录未验                                      | 已合入主线      | `AUTH-`      |
| DASH  | 首页、课程与会话历史       | 已实现 | 已通过         | 11/28 本机 Web 桌面与手机宽度均读取三项推荐；全流程待验    | 已合入主线      | `DASH-`      |
| VOICE | 实时语音与教学反馈         | 已实现 | 部分           | 合成单房间双向 RTC 已验；真人/设备未验                     | 已合入主线      | `VOICE-`     |
| DOC   | DocTalk 文档会话           | 已实现 | 已通过         | 真机文件选择未验                                           | 已合入主线      | `DOC-`       |
| SESS  | 会话可靠性与跨端           | 部分   | 部分           | 基础单房间已验；Cloud 多端未验                             | 已合入主线      | `SESS-`      |
| ANAL  | 分析、发音、语法与 SGEC    | 部分   | 部分           | 真实 Provider/SGEC 合成链已验；发音/真人 Gold 未验         | SGEC 已合入主线 | `ANAL-`      |
| BKT   | BKT 与学习事件             | 已实现 | 已通过（合成） | 生产真实数据未验                                           | 已合入主线      | `BKT-`       |
| GOAL  | 场景目标                   | 已实现 | 已通过（合成） | 真实教学/gold 未验                                         | 已合入主线      | `GOAL-`      |
| WEEK  | 周报与学习趋势             | 部分   | 部分           | 未验                                                       | 已合入主线      | `WEEK-`      |
| BYOK  | BYOK、设置、UI 与诊断      | 部分   | 已通过         | 真实校验/加密准入已验；轮换撤销/设备读屏未验               | 已合入主线      | `BYOK-`      |
| PLAT  | iOS / macOS / 工程与未来项 | 部分   | 部分           | iPhone 11 开发签名安装、启动与三项读取已验；通话与分发待验 | 部分            | `PLAT-`      |

## 小功能明细

每域一张表，列：稳定 ID、已做内容、代码归属（可点源码/测试）、自动化与真实边界、剩余项。
“已合入主线”只表示代码已合入 `main`，不代表已部署、上架或已验收。

### AUTH 用户身份、账号与隐私

| 稳定 ID   | 已做内容                                                                                                      | 代码归属                                                                                                                    | 自动化与真实边界                                                                                                     | 剩余项                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `AUTH-01` | 开发/生产认证互斥：`AUTH_MODE=dev` 显式 token 与 `oidc` 互斥                                                  | [config.py](backend/config.py)、[test_config_security.py](backend/tests/test_config_security.py)                            | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                        | 真实 IdP 联调                                                                |
| `AUTH-02` | OIDC Code+PKCE，后端 `issuer/audience/JWKS` 校验，按 `(issuer, subject)` 隔离                                 | [auth.py](backend/auth.py)、[auth.ts](apps/vite-app/src/lib/auth.ts)、[test_auth.py](backend/tests/test_auth.py)            | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                        | 真实 IdP 联调                                                                |
| `AUTH-03` | 独立 macOS auth-only 探针已有系统浏览器/Keychain/PKCE/state/nonce/冷暖回跳/401 隔离及已安装包历史冷暖成功记录 | [探针 README](tools/macos-m1-native-probe/README.md)、[AUTH 验证](docs/verification/cross-platform/MACOS-M1-NATIVE-AUTH.md) | 代码：探针已实现<br>自动：历史全量矩阵<br>真实：历史局部实机；当前未验<br>交付：未接产品 UI、未上架                  | 未接共享产品 UI；iOS/正式原生认证集成、产品长期凭据/自动续期与真机组合未完成 |
| `AUTH-04` | 隐私导出 `GET /api/user/data-export`，返回本人结构化 JSON，排除密钥与原始外部响应                             | [user.py](backend/routers/user.py)、[test_user_data_export.py](backend/tests/test_user_data_export.py)                      | 代码：已实现<br>自动：全量矩阵<br>真实：11/27 dev 合成账户 V3 export 通过；生产未验<br>交付：已合入主线；未部署/上架 | 前端管理入口、生产数据验证                                                   |
| `AUTH-05` | 整账号删除 `DELETE /api/user/account`，按依赖与生命周期锁清理，不删外部 IdP 账号                              | [user.py](backend/routers/user.py)、[test_user_account_deletion.py](backend/tests/test_user_account_deletion.py)            | 代码：已实现<br>自动：全量矩阵<br>真实：11/27 dev 合成账户删除与清理通过；生产未验<br>交付：已合入主线；未部署/上架  | 前端管理入口、生产数据验证                                                   |

### DASH 首页、课程与会话历史

| 稳定 ID   | 已做内容                                                                     | 代码归属                                                                                                                                                                                               | 自动化与真实边界                                                                                                              | 剩余项              |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `DASH-01` | 三顶层视图 Dashboard / doc-chat-setup / VoiceInterface，无 React Router      | [App.tsx](apps/vite-app/src/App.tsx)、[Dashboard.tsx](apps/vite-app/src/components/dashboard/Dashboard.tsx)                                                                                            | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                                 | —                   |
| `DASH-02` | 推荐场景、活动会话、每日/周进度、周语法 Top3、技能树、设置/DocTalk 入口      | [Dashboard.tsx](apps/vite-app/src/components/dashboard/Dashboard.tsx)、[WeeklyProgress.test.tsx](apps/vite-app/src/components/dashboard/WeeklyProgress.test.tsx)                                       | 代码：已实现<br>自动：全量矩阵<br>真实：11/28 桌面与手机宽度首页均显示三项推荐；iPhone 开发包读取推荐成功<br>交付：已合入主线 | —                   |
| `DASH-03` | 只读 data 层：只读查询、加载/空/错误、局部重试、认证 revision 与迟到响应隔离 | [readonly-query.ts](apps/vite-app/src/data/readonly-query.ts)、[readonly-query.test.ts](apps/vite-app/src/data/readonly-query.test.ts)、[契约](docs/FRONTEND_DATA_LAYER_CONTRACT.md)                   | 代码：已实现<br>自动：#210 覆盖分页同步异常、显式重试、离线和读写互锁<br>真实：未验<br>交付：已合入主线；未部署/上架          | —                   |
| `DASH-04` | 自适应课程：读薄弱技能，离线版本化教学目录按 CEFR 到 i+1 确定性排序          | [material_catalog.py](backend/services/material_catalog.py)、[test_curriculum.py](backend/tests/test_curriculum.py)、[rag_service.py](backend/services/rag_service.py)                                 | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                                 | 无外部 RAG/向量服务 |
| `DASH-05` | 教学目录 10 条材料，其中 3 条有 goals                                        | [teaching_materials.json](backend/data/teaching_materials.json)、[test_curriculum.py](backend/tests/test_curriculum.py)                                                                                | 代码：已实现<br>自动：全量矩阵<br>真实：教学内容未验<br>交付：已合入主线；未部署/上架                                         | —                   |
| `DASH-06` | 会话列表/详情/active/daily/weekly，owner-scoped，completed 即计 1 次         | [sessions.py](backend/routers/sessions.py)、[test_session_pagination.py](backend/tests/test_session_pagination.py)、[test_session_active_discovery.py](backend/tests/test_session_active_discovery.py) | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                                 | —                   |

### VOICE 实时语音与教学反馈

| 稳定 ID    | 已做内容                                                                                | 代码归属                                                                                                                                                                                                                                                                     | 自动化与真实边界                                                                                                                                      | 剩余项                                 |
| ---------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `VOICE-01` | LiveKit WebRTC + Agent STT→LLM→TTS；Deepgram/Cartesia/SiliconFlow/OpenRouter/Silero VAD | [pyproject.toml](backend/pyproject.toml)、[livekit_agent](backend/livekit_agent)、[test_livekit_agent.py](backend/tests/test_livekit_agent.py)                                                                                                                               | 代码：基础语音已实现<br>自动：全量矩阵；项目未单独核验<br>真实：11/27 云单房间合成双向 RTC 已通过<br>交付：已合入主线；未部署/上架                    | 真人音频/5 分钟 5 轮/设备边界未验      |
| `VOICE-02` | 会话建立：readiness→创建→本地签发 Token→Room→dispatch，H1 启动 factory                  | [sessions.py](backend/routers/sessions.py)、[conversationStartup.ts](apps/vite-app/src/store/conversationStartup.ts)、[test_session_connect_policy.py](backend/tests/test_session_connect_policy.py)                                                                         | 代码：已实现<br>自动：全量矩阵；项目未单独核验<br>真实：正式 token/dispatch 与实际 Agent entrypoint 已通过；dev 认证<br>交付：已合入主线；未部署/上架 | 真实 IdP/浏览器/设备组合               |
| `VOICE-03` | 字幕/Agent 错误/安全结束/分析状态                                                       | [ChatSubtitles.tsx](apps/vite-app/src/components/session/ChatSubtitles.tsx)、[ChatSubtitles.test.tsx](apps/vite-app/src/components/session/ChatSubtitles.test.tsx)、[VoiceInterface.test.tsx](apps/vite-app/src/components/session/VoiceInterface.test.tsx)                  | 代码：已实现<br>自动：双浏览器覆盖非空纠错、503 后重读<br>真实：11/28 本机 Web 成功回看既有完成报告，语法提示 0 条、发音分为空<br>交付：已合入主线    | 真人通话字幕、非空报告和设备上的新报告 |
| `VOICE-04` | 转录持久化与幂等/冲突校验                                                               | [transcript_sink.py](backend/livekit_agent/transcript_sink.py)、[test_transcript_idempotency.py](backend/tests/test_transcript_idempotency.py)                                                                                                                               | 代码：已实现<br>自动：全量矩阵<br>真实：云单房间 user/agent 各 1 条持久转录<br>交付：已合入主线；未部署/上架                                          | 真人媒体/多设备未验                    |
| `VOICE-05` | 情绪启发式：文本犹豫词/发言时间窗估算，`anxiety>0.6` 换鼓励 prompt                      | [emotion_analyzer.py](backend/services/emotion_analyzer.py)、[test_emotion_analyzer.py](backend/tests/test_emotion_analyzer.py)、[test_livekit_agent.py](backend/tests/test_livekit_agent.py)                                                                                | 代码：启发式与提示已实现<br>自动：全量矩阵；项目未单独核验<br>真实：未验<br>交付：已合入主线；未部署/上架                                             | 非声学/临床，不等于周度趋势            |
| `VOICE-06` | 房间 Agent 按需动态回答提示：基础短答、进阶句型、挑战思路；取消静态兜底                 | [AnswerRecommendations.tsx](apps/vite-app/src/components/session/AnswerRecommendations.tsx)、[answer_hints.py](backend/livekit_agent/answer_hints.py)、[test_answer_hints.py](backend/tests/test_answer_hints.py)、[验收契约](docs/CROSS_PLATFORM_ANSWER_RECOMMENDATIONS.md) | 代码：已合入 #209<br>自动：Chromium/WebKit 共 12 个受控场景通过<br>真实：供应商提示与真人未验<br>交付：已合入主线，未部署                             | 三档真人质量、延迟、重连和小屏可见性   |
| `VOICE-07` | 实时打断/弱网/蓝牙路由/来电/锁屏                                                        | [RoomSession.tsx](apps/vite-app/src/components/session/RoomSession.tsx)、[roomAudio.ts](apps/vite-app/src/components/session/roomAudio.ts)                                                                                                                                   | 代码：部分能力有平台适配<br>自动：局部覆盖，全量矩阵不代替设备<br>真实：未验<br>交付：未达到设备交付                                                  | 真实设备验收                           |
| `VOICE-08` | 推荐课程开始前选高中、四级或六级；首选高中，口语难度独立于材料 CEFR                     | [难度偏好](apps/vite-app/src/lib/speakingDifficulty.ts)、[场景提问](backend/services/scenario_prompt.py)、[浏览器用例](apps/vite-app/e2e/speaking-difficulty.spec.ts)                                                                                                        | 代码：已合入 #208<br>自动：三档选择与场景提示已验<br>真实：分档教学难度待验<br>交付：已合入主线，未部署                                               | 高中档可说性、四/六级区分度            |

### DOC DocTalk 文档会话

| 稳定 ID  | 已做内容                                                                                     | 代码归属                                                                                                                                                           | 自动化与真实边界                                                                              | 剩余项           |
| -------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ---------------- |
| `DOC-01` | 本地 txt/md 读取、草稿、自定义 prompt、取消/错误/空文件/大小与编码约束，正文上限 50,000 字符 | [DocChatSetup.tsx](apps/vite-app/src/components/doc-chat/DocChatSetup.tsx)、[DocUploadCard.test.tsx](apps/vite-app/src/components/doc-chat/DocUploadCard.test.tsx) | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                 | —                |
| `DOC-02` | 文档原文随会话 context 存 PG，Agent 动态系统提示用文档上下文                                 | [schemas/conversation.py](backend/schemas/conversation.py)、[test_livekit_agent.py](backend/tests/test_livekit_agent.py)                                           | 代码：已实现<br>自动：全量矩阵；项目未单独核验<br>真实：未验<br>交付：已合入主线；未部署/上架 | —                |
| `DOC-03` | 不支持 PDF/Word 解析、知识库上传索引                                                         | —                                                                                                                                                                  | 代码：范围外<br>自动：不适用<br>真实：iOS 文件选择未验<br>交付：未交付                        | iOS 真机文件选择 |

### SESS 会话可靠性与跨端

| 稳定 ID   | 已做内容                                                                                                                                                                                            | 代码归属                                                                                                                                                                                          | 自动化与真实边界                                                                                                               | 剩余项                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `SESS-01` | 创建/结束幂等、活动会话发现、显式恢复、失败重试、token 失败清理、dispatch 归属、旧会话不复活                                                                                                        | [sessions.py](backend/routers/sessions.py)、[session_idempotency.py](backend/services/session_idempotency.py)、[conversationStartup.test.ts](apps/vite-app/src/store/conversationStartup.test.ts) | 代码：已实现<br>自动：全量矩阵<br>真实：dev 认证 + 云单房间创建/结束/worker 清理已通过<br>交付：已合入主线；未部署/上架        | 真实 IdP/浏览器/设备未验                                            |
| `SESS-02` | Cloud 单端占用原语 claim/heartbeat/release + 独立 controller 已实现；`CALL_LEASE_MODE` 默认 disabled，[conversationStartup.ts](apps/vite-app/src/store/conversationStartup.ts) 在非 disabled 时拒绝 | [call_capabilities.py](backend/routers/call_capabilities.py)、[call_leases.py](backend/services/call_leases.py)、[test_call_leases.py](backend/tests/test_call_leases.py)                         | 代码：部分；原语已实现，产品 Cloud 启动/恢复/UI 未接线<br>自动：局部及全量矩阵<br>真实：未验<br>交付：已合入主线；Cloud 未交付 | 产品共享启动/恢复/UI 接线，Cloud 多端真实接管/旧端媒体撤销/失效清理 |
| `SESS-03` | platform 薄适配、webLifecycle/lifecycle，native App 状态薄适配、就绪门禁、Room 中断停轨源码存在                                                                                                     | [platform](apps/vite-app/src/platform)、[lifecycle.test.ts](apps/vite-app/src/platform/lifecycle.test.ts)、[RoomSession.tsx](apps/vite-app/src/components/session/RoomSession.tsx)                | 代码：部分<br>自动：全量矩阵；项目未单独核验<br>真实：真机组合未验<br>交付：已合入主线；未完成                                 | 系统认证/安全存储/麦克风能力接口及真机组合                          |

### ANAL 分析、发音、语法与 SGEC

| 稳定 ID   | 已做内容                                                                                                                                                                | 代码归属                                                                                                                                                                                 | 自动化与真实边界                                                                                                                                                     | 剩余项                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `ANAL-01` | 持久化分析 Job：会话结束事务建唯一 Job、Worker 领取、有限重试、stale 恢复、队列诊断；成功 Job 不开放重分析                                                              | [analysis_worker.py](backend/workers/analysis_worker.py)、[test_analysis_jobs.py](backend/tests/test_analysis_jobs.py)、[test_analysis_worker.py](backend/tests/test_analysis_worker.py) | 代码：已实现<br>自动：全量矩阵<br>真实：11/27 隔离 PG + 实际 Provider 的 end→claim/process→succeeded 已通过<br>交付：已合入主线；未部署/上架                         | 生产队列/生产数据未验                |
| `ANAL-02` | 发音 Provider `DemoMockPronunciationProvider`（文本模拟音素）；`USE_MOCK_ELSA=False` 为 not_called/disabled，不调真实 Provider、不阻断语法                              | [assessment_providers.py](backend/services/assessment_providers.py)、[test_assessment_providers.py](backend/tests/test_assessment_providers.py)                                          | 代码：仅文本模拟<br>自动：全量矩阵<br>真实：`NOT_CALLED`（未接入真实发音）<br>交付：已合入主线；真实发音未交付                                                       | 真声学 ELSA/第三方评分               |
| `ANAL-03` | 语法评估：DemoRule 文本规则；真实 SGEC 经 `GrammarProvider` 提供 source/provider/model_version/synthetic/confidence；synthetic 不写真实知识                             | [assessment_providers.py](backend/services/assessment_providers.py)、[test_assessment_providers.py](backend/tests/test_assessment_providers.py)                                          | 代码：Demo 与真实 SGEC 提供方已合入，默认 Demo<br>自动：候选矩阵和后端回归通过<br>真实：11/27 合成输入经真实模型得到预期时态纠错<br>交付：已合入主线，未部署         | 人工 Gold=0；未接真实发音            |
| `ANAL-04` | SGEC 离线契约（**仅**结构 validator、CLI、24 合成候选）已合 main PR194                                                                                                  | [sgec_offline.py](backend/services/sgec_offline.py)、[test_sgec_offline.py](backend/tests/test_sgec_offline.py)、[CLI](backend/scripts/evaluate_sgec_offline.py)                         | 代码：已实现<br>自动：全量矩阵<br>真实：不调用真实 Provider<br>交付：已合入主线；未部署/上架                                                                         | 离线结构验证；实际模型接线见 ANAL-05 |
| `ANAL-05` | SGEC 接线：Adapter、OpenAI-compatible Provider、HTTPS transport、严格 JSON/超时/取消/关闭、整批拒绝/duplicate/unknown/blank/confidence 保真；validator 改用模型目录鉴权 | [PR203](https://github.com/sunpcm/EchoTalk/pull/203)、[test_sgec_adapter.py](backend/tests/test_sgec_adapter.py)、[test_sgec_pipeline.py](backend/tests/test_sgec_pipeline.py)           | 代码：#203 已合入；真实语法开关默认关闭<br>自动：严格结构、超时及拒绝分支有回归<br>真实：隔离应用与语音结束后的 SGEC 推理均返回 HTTP 200<br>交付：已合入主线，未部署 | 人工 Gold/费用账单/真人链路          |
| `ANAL-06` | 未实现：发音真实评估的音频切片采集设计                                                                                                                                  | —                                                                                                                                                                                        | 代码：未实现<br>自动：未测试<br>真实：未验<br>交付：未交付                                                                                                           | 全部                                 |

PR202 已合入主线的无 Key 预备资产（合成候选与待标模板，非人工 gold；本任务人工 gold=0）：
[SGEC 24 条合成候选](docs/evaluation/sgec_candidates.v1.json)、
[场景目标 24 条合成候选](docs/evaluation/goal_candidates.v1.json)、
[语法盲标模板](docs/evaluation/annotation_template.v1.json)、[目标盲标模板](docs/evaluation/goal_annotation_template.v1.json)（各 24 项）、
[盲标指南](docs/GOLD_ANNOTATION_GUIDE.md)、
[真实流程受控工具](backend/scripts/real_flow_acceptance.py)（plan/probe/verify/execute 计划、探测、校验、执行阶段）。
这些资产供隔离验收和后续人工标注复用。11/27 真实模型处理合成数据的结果见上方，生产数据、人工标注仍待核验。

2026-11-26 validator 存在两层不同门禁，详细契约见
[SGEC API 验收 §5](docs/SGEC_API_ACCEPTANCE.md#5-sgec-api-脱敏只读前检)：生产
`ProviderValidationService` 对 `GET /v1/models?sub_type=chat` 只要求 HTTP `200`；
`siliconflow_preflight execute` 在 `200` 之外还要求合法 schema 与选定模型在列。历史
`/v1/user/info` 仅作前检诊断，`410`/`401`/网络失败都不否定已通过的新目录门禁。

### BKT 与学习事件

| 稳定 ID  | 已做内容                                                                                                                      | 代码归属                                                                                                                                                                                                      | 自动化与真实边界                                                                                                                                                     | 剩余项                                  |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `BKT-01` | 10 项 SEED_SKILLS、bkt-v1 四参数冻结；synthetic 事件记账但不读/建/改真实知识状态                                              | [bkt_model.py](backend/services/knowledge/bkt_model.py)、[test_bkt_model.py](backend/tests/test_bkt_model.py)                                                                                                 | 代码：已实现<br>自动：全量矩阵<br>真实：隔离 PG 合成链 BKT 更新通过；生产真实知识/教学质量未验<br>交付：已合入主线；未部署/上架                                      | 生产真实知识/教学质量                   |
| `BKT-02` | B2 学习事件：幂等键、Job→User 锁序、同事务、七键 coverage、unmapped 跳过、来源版本非空门禁、ALWAYS identity+shape 约束        | [PR202](https://github.com/sunpcm/EchoTalk/pull/202)、[test_b2_learning_event_write.py](backend/tests/test_learning_event_write.py)、[test_b2_ledger_hardening.py](backend/tests/test_b2_ledger_hardening.py) | 代码：已实现<br>自动：#210 在专用 PG 验证六个外键拒写、拒删；全量矩阵及合成 PG<br>真实：11/27 隔离 PG 应用链/云语音分别写入预期事件<br>交付：已合入主线；未部署/上架 | 生产真实数据/迁移边界未验               |
| `BKT-03` | replay：RR READ ONLY、watermark、算法版本映射、完整批次校验                                                                   | [test_b2_learning_event_replay.py](backend/tests/test_b2_learning_event_replay.py)、[test_learning_event_replay.py](backend/tests/test_learning_event_replay.py)                                              | 代码：已实现<br>自动：全量矩阵及合成 PG<br>真实：11/27 应用链与云语音均完成 RR READ ONLY replay<br>交付：已合入主线；未部署/上架                                     | 生产 replay 未验                        |
| `BKT-04` | 失败重试沿同 Job 幂等，不开放成功后重分析                                                                                     | [analysis_jobs.py](backend/services/analysis_jobs.py)、[test_analysis_jobs.py](backend/tests/test_analysis_jobs.py)                                                                                           | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                                                                        | —                                       |
| `BKT-05` | 隐私导出/删除已适配事件                                                                                                       | [test_user_data_export.py](backend/tests/test_user_data_export.py)、[test_user_account_deletion.py](backend/tests/test_user_account_deletion.py)                                                              | 代码：已实现<br>自动：全量矩阵<br>真实：11/27 隔离账户的 V3 export、删除与清理通过<br>交付：已合入主线；未部署/上架                                                  | 生产维护/备份恢复未验                   |
| `BKT-06` | 开发期口径：不承接旧测试 Job/状态、不 baseline/回填、不从 knowledge_states 倒推；新真实观察从 p_init=.1 开始；无 cutover 准入 | [test_b2_ledger_hardening.py](backend/tests/test_b2_ledger_hardening.py)、[B2 契约](docs/B2_LEDGER_CONTRACT.md)                                                                                               | 代码：开发期口径已实现<br>自动：全量矩阵及合成 PG<br>真实：`b2_ledger_hardening` 合成链已通过<br>交付：生产另定；未交付                                              | 真实用户迁移/retention/生产清理另定计划 |

### GOAL 场景目标

| 稳定 ID   | 已做内容                                                                                                                       | 代码归属                                                                                                                                                                                                                | 自动化与真实边界                                                                       | 剩余项          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------- |
| `GOAL-01` | 版本化 catalog、事务 snapshot、append-only run/results、evidence 顺序/digest、deterministic-goal-v2、四终态、失败/重试独立呈现 | [goal_rules.py](backend/services/goal_rules.py)、[test_goal_evaluation.py](backend/tests/test_goal_evaluation.py)、[test_session_goal_snapshot.py](backend/tests/test_session_goal_snapshot.py)                         | 代码：已实现<br>自动：全量矩阵及合成 PG<br>真实：未验<br>交付：已合入主线；未部署/上架 | 真实教学        |
| `GOAL-02` | 结果摘要只给达成/已评/总数 + unknown/not_assessed，不显示百分比                                                                | [use-session-goals-query.ts](apps/vite-app/src/data/use-session-goals-query.ts)、[api.goals-view.test.ts](apps/vite-app/src/lib/api.goals-view.test.ts)、[goal-results.spec.ts](apps/vite-app/e2e/goal-results.spec.ts) | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架          | —               |
| `GOAL-03` | include_goals opt-in；3/10 目录有目标                                                                                          | [teaching_materials.json](backend/data/teaching_materials.json)、[test_goal_rules.py](backend/tests/test_goal_rules.py)                                                                                                 | 代码：已实现<br>自动：全量矩阵<br>真实：gold=0，未验<br>交付：已合入主线；未部署/上架  | 真实教学/gold=0 |

### WEEK 周报与学习趋势

| 稳定 ID   | 已做内容                                                                                    | 代码归属                                                                                                                                                                                                                                                                                       | 自动化与真实边界                                                                                                                     | 剩余项                 |
| --------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `WEEK-01` | rolling7 按本地自然日、started_at 归属；次数/每日历史/grammarTop3，Top3 排除 demo/synthetic | [sessions.py](backend/routers/sessions.py)、[test_session_weekly_progress.py](backend/tests/test_session_weekly_progress.py)、[test_weekly_grammar.py](backend/tests/test_weekly_grammar.py)                                                                                                   | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                                        | —                      |
| `WEEK-02` | 已记录会话时长 opt-in + 合计与每日三态显示，指标是 ended_at-started_at                      | [sessions.ts](apps/vite-app/src/lib/api/sessions.ts)、[sessions.py](backend/routers/sessions.py)、[WeeklyProgress.duration.test.tsx](apps/vite-app/src/components/dashboard/WeeklyProgress.duration.test.tsx)、[时长专项验收](docs/verification/cross-platform/CP-06-WEEKLY-DURATION-LOCAL.md) | 代码：已实现<br>自动：Chromium/WebKit 各两例经真实 HTTP、FastAPI、专用合成 PG 验到界面<br>真实：真实学习数据待验<br>交付：已合入主线 | 不等于有效说话时长     |
| `WEEK-03` | 未实现：掌握度环比/发音/焦虑/语速趋势                                                       | —                                                                                                                                                                                                                                                                                              | 代码：未实现<br>自动：未测试<br>真实：未验<br>交付：未交付                                                                           | 全部（口径与真实输入） |
| `WEEK-04` | 未实现：下周重点与会后到下一通练习的完整闭环                                                | —                                                                                                                                                                                                                                                                                              | 代码：未实现<br>自动：未测试<br>真实：未验<br>交付：未交付                                                                           | 全部                   |

### BYOK、设置、UI 与诊断

| 稳定 ID   | 已做内容                                                                         | 代码归属                                                                                                                                                                                                                             | 自动化与真实边界                                                                                                                                           | 剩余项                         |
| --------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `BYOK-01` | 设置持久化/水合/草稿/校验、free 默认 custom、多 Provider Key 并行验证、失败短路  | [user.py](backend/routers/user.py)、[user_settings_service.py](backend/services/user_settings_service.py)、[test_settings_parallel_validation.py](backend/tests/test_settings_parallel_validation.py)                                | 代码：已实现<br>自动：全量矩阵<br>真实：11/27 免费账号 STT/LLM/TTS 均 `verified`（dev 认证）<br>交付：已合入主线；未部署/上架                              | 真实 OIDC/轮换撤销/设备入口    |
| `BYOK-02` | Fernet 版本化 keyring/懒解密、role 目录、显示 metadata、SDK 连接策略/错误码映射  | [test_settings_lazy_decryption.py](backend/tests/test_settings_lazy_decryption.py)、[provider_registry.py](backend/livekit_agent/provider_registry.py)、[test_provider_registry.py](backend/tests/test_provider_registry.py)         | 代码：已实现<br>自动：全量矩阵<br>真实：11/27 加密存储与准入通过；轮换/撤销未验<br>交付：已合入主线；未部署/上架                                           | 真实轮换/撤销                  |
| `BYOK-03` | 三主题暖/冷/暗、持久化/同步、键盘焦点、safe area/动态视口/字号/触控目标/取消动效 | [SettingsAppearance.tsx](apps/vite-app/src/components/settings/SettingsAppearance.tsx)、[theme-contrast.spec.ts](apps/vite-app/e2e/theme-contrast.spec.ts)、[theme-transitions.spec.ts](apps/vite-app/e2e/theme-transitions.spec.ts) | 代码：主题与局部可访问性<br>自动：全量矩阵<br>真实：11/28 本机 Web 复核账号暖色持久化；产品 WCAG/设备读屏/深色实测未验<br>交付：已合入主线；未完成设备验收 | 全产品 WCAG/设备读屏/深色实测  |
| `BYOK-04` | i18n 脚手架：中文文案集中 zh-CN.ts 和 skillLabels                                | [zh-CN.ts](apps/vite-app/src/i18n/zh-CN.ts)、[no-hardcoded-copy.test.ts](apps/vite-app/src/i18n/no-hardcoded-copy.test.ts)                                                                                                           | 代码：单语言脚手架<br>自动：全量矩阵<br>真实：多语言未验<br>交付：已合入主线；正式 i18n 未交付                                                             | 正式 i18n 框架/语言切换/多语言 |
| `BYOK-05` | SettingsDiagnostics 本地脱敏诊断导出及白名单 record                              | [SettingsDiagnostics.tsx](apps/vite-app/src/components/settings/SettingsDiagnostics.tsx)、[SettingsDiagnostics.test.tsx](apps/vite-app/src/components/settings/SettingsDiagnostics.test.tsx)                                         | 代码：已实现<br>自动：全量矩阵<br>真实：未验<br>交付：已合入主线；未部署/上架                                                                              | 非自动上传遥测/线上监控        |

### PLAT iOS / macOS / 工程与未来项

| 稳定 ID   | 已做内容                                                                                                       | 代码归属                                                                                                                                                                                                 | 自动化与真实边界                                                                                                                                             | 剩余项                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `PLAT-01` | iOS Capacitor 共享 React：工程/AudioSession/safearea/生命周期/build+sync/CI Simulator                          | [App.xcodeproj](apps/vite-app/ios/App/App.xcodeproj)、[Info.plist](apps/vite-app/ios/App/App/Info.plist)、[capacitor.config.ts](apps/vite-app/capacitor.config.ts)                                       | 代码：部分<br>自动：CI 无签名模拟器编译<br>真实：11/28 配对 iPhone 11 的开发签名包安装、前台启动、USB 读推荐/设置/会话列表均成功<br>交付：开发包，未正式分发 | 当前版真机登录、音频、中断、发布签名和 TestFlight；iOS 扩展暂停 |
| `PLAT-02` | macOS：生产 Web 产物/同步脚本、Tauri M1 认证/媒体探针、native probe CI                                         | [探针 README](tools/macos-m1-native-probe/README.md)、[AUTH 验证](docs/verification/cross-platform/MACOS-M1-NATIVE-AUTH.md)                                                                              | 代码：探针<br>自动：探针 CI<br>真实：局部历史证据<br>交付：未接产品 UI；未发行                                                                               | 未接产品 UI，未发行桌面客户端                                   |
| `PLAT-03` | 工程：Node22/pnpm10.26、Python3.12/uv0.9.18、依赖锁/角色分组、Docker 分离、PG 持久队列、Compose 一次性迁移 DAG | [pyproject.toml](backend/pyproject.toml)、[Dockerfile](backend/Dockerfile)、[docker-compose.yml](docker-compose.yml)、[test_compose_startup_contract.py](backend/tests/test_compose_startup_contract.py) | 代码：已实现<br>自动：全量矩阵<br>真实：整栈未验<br>交付：已合入主线；未部署                                                                                 | 真实整栈起栈/宿主入口/生产                                      |
| `PLAT-04` | CI 门禁：单元/E2E/PG、OpenAPI/Agent 漂移、iOS/macOS 编译、mass deletion guard                                  | [ci.yml](.github/workflows/ci.yml)、[PR Guard](.github/workflows/pr-guard.yml)                                                                                                                           | 代码：CI 与 PR Guard 工作流已合入<br>自动：主线 CI 和 PR 检查已验<br>保护：main 要求前端、后端两项检查，分支须为最新，评审对话须解决                         | 和 PLAT-T3 一并决定是否调整必需检查                             |
| `PLAT-05` | 未实现：数字人前端与音视频同步                                                                                 | —                                                                                                                                                                                                        | 代码：未实现<br>自动：未测试<br>真实：未验<br>交付：未交付                                                                                                   | 全部                                                            |
| `PLAT-06` | 未实现：Android/Windows 平台最小验证                                                                           | —                                                                                                                                                                                                        | 代码：未实现<br>自动：未测试<br>真实：未验<br>交付：未交付                                                                                                   | 全部                                                            |
| `PLAT-07` | 未实现：后台语音/跨设备接力/托盘/全局快捷键/自动更新                                                           | —                                                                                                                                                                                                        | 代码：未实现<br>自动：未测试<br>真实：未验<br>交付：未交付                                                                                                   | 全部                                                            |

## 可行动待办

每项给稳定任务 ID，标明关联模块、当前状态、下一步与验收条件、卡点/前提、是否待用户裁定。
“本地 ID”指未在 GitHub 单独开单，仅在本总账维护；11/23 的有界恢复不等于扩大 iOS 或其他待裁定范围。

| 任务 ID    | 关联模块                      | 当前状态                                                                       | 下一步与验收条件                                                                                                                                                                                                                                                         | 卡点/前提                         | 待裁定 |
| ---------- | ----------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ------ |
| `AUTH-T1`  | AUTH-03                       | 独立 macOS 探针已实现，产品集成未完成                                          | 原生认证/长期凭据/并发续期接入共享产品，验证账号切换、取消/错误回调、音频安全清理；真机组合闭环                                                                                                                                                                          | 真实 IdP 与设备；iOS 产品集成暂停 | 是     |
| `AUTH-T2`  | AUTH-04/05                    | API 已实现，前端入口未接                                                       | 前端导出/注销入口，生产数据验证                                                                                                                                                                                                                                          | 产品 UI 决策                      | 是     |
| `VOICE-T1` | VOICE-01/06/07/08、SESS-01/02 | 云单房间合成语音和三档提示受控验收已通过；真人与真实提示提供方仍待测           | 单房间保持 `CALL_LEASE_MODE=disabled`。核客户端、后端和 Agent 版本，酒店场景三档各做两轮，记录抢话、提示可说性与换题相关性。补验真人 5 分钟 5 轮、真实 OIDC、拒绝权限、弱网和中断，以及重启、切换账号后旧会话与媒体的隔离。Cloud 多端待 SESS-T1 完成。                   | 真人媒体/设备/失败类授权          | 是     |
| `SESS-T1`  | SESS-02                       | 基础单房间已验；Cloud 产品启动/恢复/UI 仍待接线                                | 产品共享启动/恢复/UI 接线；Cloud 多端真实接管/旧端媒体撤销/失效清理                                                                                                                                                                                                      | 真实环境                          | 是     |
| `DOC-T1`   | DOC-03                        | 真机文件选择未验                                                               | DocTalk 真机文件导入，验证取消不丢草稿、读取失败/空文件/编码/超限提示                                                                                                                                                                                                    | iOS 设备                          | 是     |
| `ANAL-T1`  | ANAL-03/05                    | 真实 SGEC 已合入，隔离推理与严格契约已验；人工 Gold、真人反馈与账单待验        | 用合成候选开始双人独立标注，复核原句可定位、误纠与漏纠；另核供应商账单。真实发音依赖 ANAL-T2。                                                                                                                                                                           | 教学标注与账单权限                | 是     |
| `ANAL-T2`  | ANAL-06                       | 未实现                                                                         | 设计音频切片采集（存储/保留期/授权/删除）                                                                                                                                                                                                                                | 隐私口径                          | 是     |
| `BKT-T1`   | BKT-06                        | 合成 PG 应用/语音账本与只读 replay 已验；真实生产未验                          | 另定生产变更计划（迁移/维护窗口/备份恢复/retention）                                                                                                                                                                                                                     | 生产授权                          | 是     |
| `GOAL-T1`  | GOAL-01/03                    | 技术已实现，真实教学未验                                                       | 人工 gold 与真实教学泛化                                                                                                                                                                                                                                                 | 教学标注                          | 是     |
| `WEEK-T1`  | WEEK-03/04                    | [剩余指标设计](docs/WEEKLY_REMAINING_METRICS_DESIGN.md)待确认，尚未实现        | 明确有效时长/掌握度环比/发音/焦虑语速/下周重点口径并实现                                                                                                                                                                                                                 | 指标口径与真实输入                | 是     |
| `BYOK-T1`  | BYOK-01/02                    | STT/LLM/TTS 真实 `verified`、加密存储/准入已通过；轮换/撤销未验                | 在真实 OIDC/浏览器/设备入口补验轮换、撤销、脱敏、失败短路与不静默回退                                                                                                                                                                                                    | 真实 IdP/设备/操作授权            | 是     |
| `BYOK-T2`  | BYOK-04                       | i18n 框架未实施                                                                | 正式 i18n 框架、语言切换、多语言                                                                                                                                                                                                                                         | 范围决策                          | 是     |
| `BYOK-T3`  | BYOK-03                       | 深色可读性/设备读屏未验                                                        | 全产品可访问性审计，覆盖暖/冷/暗深浅主题的对比度、键盘与读屏；真实 iOS/macOS 设备读屏、深色模式实测；以真实 IdP/LiveKit/媒体环境可用为前提                                                                                                                               | 产品恢复后的设备与真实环境授权    | 是     |
| `PLAT-T1`  | PLAT-01                       | 11/28 旧版开发包已签名并在手机启动，三个读取接口均为 200                       | 复测含 #208/#209 的客户端和 Agent；确认麦克风、可听到的 AI 答复、会后报告、登录和中断。发布签名/TestFlight 单独验。                                                                                                                                                      | 设备与签名；iOS 扩展暂停          | 是     |
| `PLAT-T2`  | PLAT-02                       | macOS 未接产品 UI                                                              | CP-03 方案定案后接产品 UI 与设备验证                                                                                                                                                                                                                                     | 设备证据                          | 是     |
| `PLAT-T3`  | PLAT-04                       | 核实 main 严格要求 test-frontend、test-backend 和评审对话解决；PR Guard 会运行 | 仓库当前未把 mass-deletion-guard 列为必需检查。由维护者决定是否增列，以及是否调整机器人推送权限。                                                                                                                                                                        | 仓库保护策略决策                  | 是     |
| `PLAT-T4`  | PLAT-03                       | 真实整栈未验                                                                   | 真实 Compose 起栈/宿主入口/生产部署，验证发布回滚与回退                                                                                                                                                                                                                  | 环境与部署授权                    | 是     |
| `PLAT-T5`  | PLAT-05                       | 未实现                                                                         | 数字人前端与音视频同步 + 独立设计                                                                                                                                                                                                                                        | 范围决策                          | 是     |
| `PLAT-T6`  | PLAT-06/07                    | 未实现                                                                         | Android/Windows/后台语音/接力等按需立项                                                                                                                                                                                                                                  | 产品范围                          | 是     |
| `OPS-T1`   | 工程                          | 历史 WebKit 偶发问题；定向复测未重现，原因仍待定位                             | 若再现则取证、确认根因并修复。修复后按原断言、零重试重复运行 WebKit weekly-grammar 至少 20 次，全部通过后关闭。详见 [WebKit 调查](docs/history/2026-11-16-weekly-gc-investigation.md)。                                                                                  | 复现与根因                        | 否     |
| `OPS-T2`   | 部署                          | 未验                                                                           | #102 Chroma CVE 旧部署适用性核验；部署日志 Key 排查与轮换                                                                                                                                                                                                                | 部署环境                          | 是     |
| `OPS-T4`   | 依赖/安全                     | FastAPI 0.163.2 和 Vite 7.3.8 已合入；iOS、Rollup 分开跟踪                     | 在 #207 复核 Capacitor 8.5.0 与 SwiftPM，独立升级、重建并验证登录回跳与分发；另评 Rollup 4.55.1 的构建风险。LiveKit/OpenAI SDK、Turn Detector 和 `language_hint` 待 RF-12 完成后按 #30、#116 的真人基线对测（选型见 #127）。Vitest/TypeScript 升级留作工具链兼容性评估。 | 原生验收/分发；语音栈须有对照数据 | 是     |

已收尾的 `OPS-T3`：旧分支已清理、历史提交已从备份恢复验证。主工作区跟踪远端 main，两棵验收工作树保留至各自迁移或退役，复核条件见 [AGENTS.md](AGENTS.md)。

## GitHub 议题

2026-12-02 核对时有 21 条开放议题。下表按后续工作归并，列出每条议题的去向；GitHub 上的关闭或删除留待维护者决定。[实时开放列表](https://github.com/sunpcm/EchoTalk/issues?q=is%3Aissue+is%3Aopen)

| 主议题                                                                 | 仍需回答的问题                                                              | 相关开放简报及处理建议                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#207](https://github.com/sunpcm/EchoTalk/issues/207) 依赖安全         | FastAPI、Vite 已修。跟进 iOS 原生补丁、重建分发，单独评估 Rollup。          | [#146](https://github.com/sunpcm/EchoTalk/issues/146)、[#200](https://github.com/sunpcm/EchoTalk/issues/200) 的重复项由 #207 承接。                                                                                                                                                                                                                                                                              |
| [#102](https://github.com/sunpcm/EchoTalk/issues/102) 旧 ChromaDB 部署 | 默认代码和 Compose 已移除依赖；仍需核旧镜像、容器、入口及历史卷。           | 按 OPS-T2 收部署证据后再决定关闭。                                                                                                                                                                                                                                                                                                                                                                               |
| [#123](https://github.com/sunpcm/EchoTalk/issues/123) 历史日志         | 日志脱敏和 LiveKit 升级已合入；按日志保留期核验旧部署，有暴露再按归属轮换。 | 历史处置及凭据撤销须保留证据。                                                                                                                                                                                                                                                                                                                                                                                   |
| [#30](https://github.com/sunpcm/EchoTalk/issues/30) 语音与话轮         | 同条件测首个可听回复、停顿与插话、弱网和多轮稳定性。                        | [#116](https://github.com/sunpcm/EchoTalk/issues/116) 卡死与延迟、[#132](https://github.com/sunpcm/EchoTalk/issues/132) 迟到转录、[#198](https://github.com/sunpcm/EchoTalk/issues/198) 连续通话、[#205](https://github.com/sunpcm/EchoTalk/issues/205) SDK 转录兼容归入对测；[#127](https://github.com/sunpcm/EchoTalk/issues/127) 的选型结论已在[语音选型文档](docs/REALTIME_VOICE_SELECTION.md)留存，可归档。 |
| [#206](https://github.com/sunpcm/EchoTalk/issues/206) 反馈可信度       | 核对语法原句、误纠漏纠与任务判定，真实发音还需音频授权和采集。              | [#120](https://github.com/sunpcm/EchoTalk/issues/120) 来源与发音、[#135](https://github.com/sunpcm/EchoTalk/issues/135) 原句证据与置信度合并评估。                                                                                                                                                                                                                                                               |
| [#115](https://github.com/sunpcm/EchoTalk/issues/115) 场景与下一练     | 12 月 12 日本地版已支持真实错项复练、自选和下一练。文档追问、职场模拟待验。 | [#130](https://github.com/sunpcm/EchoTalk/issues/130) 卡壳提示、[#189](https://github.com/sunpcm/EchoTalk/issues/189) 文档追问、[#204](https://github.com/sunpcm/EchoTalk/issues/204) 职场目标归入此处；抢话体验也交 #30。                                                                                                                                                                                       |

周报 [#126](https://github.com/sunpcm/EchoTalk/issues/126)、[#156](https://github.com/sunpcm/EchoTalk/issues/156)、[#201](https://github.com/sunpcm/EchoTalk/issues/201) 可作历史资料，先确认其中独有待办均已承接。早期 Vite 议题 [#63](https://github.com/sunpcm/EchoTalk/issues/63) 已关闭，未计入上述 21 条。

## 产品待裁定事项

- 有效说话时长、掌握度环比、发音/焦虑/语速趋势、下周重点的指标口径与数据来源。
- 发音真实评估的会话音频切片采集（存储、保留期、授权、删除）。
- 真实生产变更计划（迁移、维护窗口、备份恢复、法定保留、真实数据授权）。
- 阶段 C 预发布环境（账号、密钥、费用）；参考[隔离预发布资源与费用决策](docs/STAGING_RESOURCE_COST_PLAN.md)。
- 原生系统认证/Keychain、macOS 方案定案（CP-03）、真实 IdP 配置。
- 是否把 PR Guard 加入 main 必需检查，以及是否收紧机器人推送权限（PLAT-T3）。
- Android/Windows、数字人、后台持续语音等后置候选是否进入范围。

## 维护规则

- 根 `README.md` 记录已验证现状、开发启动/配置命令与安全边界，不承载待办。
- `docs/README.md` 只做文档导航，不维护第二份进度。
- 功能/进度/待办/卡点/开单只在本页维护；历史归档见 `docs/`。
- 稳定 ID 用于跨文档追踪，新增小功能或待办沿用 `{域}-{NN}` 或 `{域}-T{NN}` 顺序，不重复、不删除历史 ID。
