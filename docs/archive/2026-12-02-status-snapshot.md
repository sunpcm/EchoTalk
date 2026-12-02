# 归档：PR203 候选期验收记录与旧议题索引

以下保留总账在 2026 年 12 月 2 日整理前的原始记录，包括 11 月 21 日的议题清单、11 月 26–27 日的供应商验收和 12 月 1 日的功能分支说明。文中的“当前”、开放状态、授权与预算均属于相应记录日期。查今天的交付与待办，请看[项目总账](../../TODO.md)。

如以后清理此快照，原文仍可从 [4268bf4 版 TODO.md](https://github.com/sunpcm/EchoTalk/blob/4268bf4084a3ecd429e87a131ac539e432388c85/TODO.md) 查阅。下文按原样摘录。

**历史测试勘误（2026 年 12 月 2 日核对）**：原“历史验证矩阵”将多次后端测试统归到同一提交。各次运行的实际版本如下。

| 运行日期    | backend pytest | 对应代码                                                                         |
| ----------- | -------------- | -------------------------------------------------------------------------------- |
| 11 月 21 日 | 1729 passed    | PR #203 候选 `cce1d5de`。                                                        |
| 11 月 23 日 | 1778 passed    | 运行日志记录 `HEAD=46391ee` 且有 10 项工作区变更。这批改动随后提交为 `ccc2584`。 |
| 11 月 26 日 | 1787 passed    | 基于 `ccc2584` 的修复，提交为 `5886f47`。随后 `c1a400b` 补记验收文档。           |

## 当前版本与 PR/main 关系

- 唯一主仓 `sunpcm/EchoTalk`；实时 `origin/main` = `8c2c1b995f76a98772665d070586cf98e25385fe`。
- 已合入 `main` 的关键 PR（按时间）：
  - [PR195](https://github.com/sunpcm/EchoTalk/pull/195) `dac4d25`：Overview 概览文档。
  - [PR196](https://github.com/sunpcm/EchoTalk/pull/196) `da37683`：下一阶段决策准备。
  - [PR197](https://github.com/sunpcm/EchoTalk/pull/197) `73ab94d`：B1 / 平台 / 周报时长 / 场景目标。
  - [PR199](https://github.com/sunpcm/EchoTalk/pull/199) `5d36412`：Chromium Promise GC 测试夹具修复。
  - [PR202](https://github.com/sunpcm/EchoTalk/pull/202) `8c2c1b9`：B2 学习事件 / 无 Key 资产。
- 当前 open PR 共 2 条：
  - [PR142](https://github.com/sunpcm/EchoTalk/pull/142)（历史 Draft，head `2de5184`）：A4a 只读查询控制器。相关只读 data 能力后来已通过 PR149 进入 `main`，本 PR 剩余旧分支差异待核对，由用户决定关闭或保留，不自动 merge/close，也不是“A4a 还没开发”。
  - [PR203](https://github.com/sunpcm/EchoTalk/pull/203)：SGEC 接线，当前验收基线
    `c1a400b4c34ada43bc0e9dc02ff9e36266a0202b`，base `main@8c2c1b9`，open/unmerged；
    先前 validator 修复 `5886f47` 已推送到同一 PR；远端 CI 以实际 PR head 为准，
    **不得写成已合 main 或已上线**。
- 2026-11-21 曾暂停 iOS 及全部后续产品开发；2026-11-23 已改为有界恢复：受控读取凭据状态 →
  两次固定只读 GET → 仅按实测做最小修复 → 真实验收 → 再判断新功能。总产品验收预算为
  **10 USD**，仅限隔离验收范围并沿用既有逐步授权；不部署、不扩 iOS、不自动启动服务或超预算。
- 2026-11-28 Web 采用「练习手记」排版。首页突出当前账号的首项推荐，通话中可以收起较早的转录，
  分析报告逐条对照原句和改法。读取报告失败时可以重新读取同一任务。默认暖色使用纸白和墨绿，
  原有冷色与深色偏好沿用。iOS 继续暂停。
- 2026-12-01 本地分支 `codex/speaking-difficulty-20261201` 已支持在推荐课程开始前选择基础（高中）、
  进阶（四级）或挑战（六级）。首次默认基础，同一设备按账号记住选择。三档分别控制语音老师的首轮和后续提问，
  课程材料保留原 CEFR。前端、双浏览器及专用 PostgreSQL 回归通过。真人听说体验和教学难度仍待验收，本次仅本地交付。
- 2026-12-01 功能分支 `codex/contextual-answer-hints-20261201` 已支持根据当前对话和所选难度生成回答提示。
  面板可见时才请求，学生开口或老师换题会清除旧提示。房间 Agent 的生成流程和错误隔离已通过自动化测试，
  真实通话中的分档质量、延迟与真机重连仍待人工验收。
- 2026-11-26 凭据来源：专用 1Password Environment 已整理为唯一 6 字段；旧重复
  Environment 已确认无挂载并进入可逆归档路径。SGEC 进程统一复用单一
  `SILICONFLOW_API_KEY`；本页不记录 Key、账号 ID 或 Environment ID。
- 2026-11-26 只读鉴权：中国站目录 `GET /v1/models?sub_type=chat` 返回 `200`，列出 59 个模型且
  `Qwen/Qwen3-30B-A3B-Instruct-2507` 在列；STT `200`、TTS `200`、LiveKit 过滤房间查询成功。
  同一有效 Key 对历史 `GET /v1/user/info` 返回 `410`，该地址仅保留诊断；另一个旧 Key 返回
  `401`，不能与本次有效 Key 的结果混淆。
- 2026-11-26 生产凭据校验：SiliconFlow、Deepgram、Cartesia 最终真实运行时
  validator 均为 `verified`。Deepgram 初次校验为 `timeout`，此前独立 GET 已返回 `200`，
  提交后最终 validator 复验为 `verified`，故该超时按瞬时失败保留为时间顺序，不是最终结论。
- 2026-11-26 充值前 SGEC 实际发送（历史记录，11/27 已解除）：选定模型一次 POST 返回 HTTP `402`，错误为
  `sgec_llm_transport_failed`，没有有效响应；按
  [官方错误码 FAQ](https://docs.siliconflow.cn/docs/userguide/faqs/error-code)，`402` 表示
  账户欠费，应充值后再试，本轮不自充。本机受限 `.env` 已完成受控注入实测（不记录路径或
  密钥）；目录实际列出的公开 free 模型 `Qwen/Qwen2.5-7B-Instruct` 一次 POST 也返回 HTTP
  `402`。原模型与 free 均无有效推理响应；此前 exit `9` 只是历史未确认试次，不再重试或充值。
- 上述状态只证明充值前时点的鉴权/目录与请求边界。正确 SDK HTTP context 后，Cartesia
  `sonic-3` 合成 16 帧/1.61 秒通过；该音频交给 Deepgram `nova-3` 未识别出文本，
  独立本机 16k、2.053 秒合成句识别通过且预期词语完全匹配。初次两次 `APIConnectionError` 是
  harness 缺少 `http_context.open()`，不作为 Provider 失败。该段所述完整双向 LiveKit 媒体、
  账本及 SGEC 技术链已由 11/27 验收在合成范围内覆盖；人工 Gold 与实际费用仍未核，真人与
  生产边界见下文。
- 2026-11-27 充值后真实验收：SGEC 使用 `Qwen/Qwen3-30B-A3B-Instruct-2507` 推理返回 HTTP
  `200`，计 180 tokens；合成输入 `I go yesterday` 得到预期 past tense finding，身份、
  provider/model version 与严格契约通过，充值前 `402` 不再是当前阻断。
- 2026-11-27 应用链：真实 FastAPI ASGI、隔离 PG15.19（`b2_ledger_hardening`）与免费账号
  实际 STT/LLM/TTS BYOK 串通；三项 Provider 均为真实 `verified`，加密存储与准入、health/
  ready 通过。实际 `chat→end→pending Job→claim/process→succeeded`、双角色转录、预期语法
  finding、`analysis_completed`/`grammar_observation`、BKT、RR READ ONLY replay、V3 export、
  账户删除与清理通过，计 335 tokens。认证使用 dev 模式，非真实浏览器 UI/OIDC。
- 2026-11-27 产品 `PluginFactory` 一条真实串行流式链的 STT→LLM→TTS 三组件通过：合成输入
  2380ms，STT 词语匹配，LLM 计 42 tokens，TTS 输出 16 帧、音频时长 2322ms，实际 elapsed
  2790ms。
- 2026-11-27 LiveKit 云单房间通过：正式 token/dispatch 调用实际产品 Agent entrypoint；job
  request/assignment 的 `enable_recording` 均为 `false` 后才发送合成音频；一轮双向 RTC
  STT/LLM/TTS 成功，输入 3880ms，实际接收 984 帧、其中 220 帧非零。user/agent 各持久化
  1 条转录；结束触发真实 SGEC HTTP `200`（181 tokens），随后 job succeeded、B2 写入 2 个
  事件并完成只读 replay；worker、房间与测试数据库均清理成功。实际语音 dialogue 返回 HTTP
  `200`，其 token 未统计。
- 本轮共 6 次成功 LLM 请求，其中 5 次有统计、合计 738 tokens；云单房间语音 dialogue 的 LLM
  tokens 未统计。Provider 费用账单未核，10 USD 是隔离验收预算，不代表实际扣费。全部使用
  合成数据，未发送或保存真人音频，
  未回显凭据。浏览器 UI、真实 OIDC、真机、5 分钟 5 轮、打断/弱网、凭据轮换/撤销、
  Cloud 多端、生产数据与人工 Gold 均未验；真实发音未接入，状态为 NOT_CALLED。
- 2026-11-27 验收 scope 已通过，未发现新增产品缺陷，也未扩大新功能范围。PR203 仍 open/unmerged；
  本轮只更新进度正本，不表示新文档已随 PR 合入。

## 历史验证矩阵（PR203 候选分支，主控 2026-11-21 实际回读）

以下数字只绑定 PR203 分支 `cce1d5de`，不等同 `main`，也不证明真实外部依赖已验收。

2026-11-23 历史最小修复节点（继续绑定 `cce1d5de`）：backend 全树 1778 passed / 3 warnings /
coverage 81.90%（PG 15.19 专用库）；Vitest 1429、Playwright 326 通过，前端/依赖相关文件
相对该历史 baseline 逐字节未改。另有 132 项定向纯测试、22 项私有探针（原 2 RED 现 GREEN）、
运行时 4 变异 + 前检 4 变异均杀死并原字节恢复为 GREEN。这组历史自动化不证明真实 API。

2026-11-26 当前候选的 backend 全树为 1787 passed / 3 warnings / coverage 81.94%
（PG 15.19 专用库从 tmpfs 空库重建，未变更迁移源码）；独立定向 90、私有 17、Vitest 1429、
Playwright 326 已通过。另有 3 项私有变异（旧 URL、redirect、旧 gate）均
GREEN→RED→恢复 GREEN。远端 CI 以 PR 实际 head 为准，不能用上述历史或局部结果替代。

| 项目                | 结果                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| backend pytest      | 1729 passed / 3 warnings / 82.05% coverage                                                      |
| SGEC PG 定向        | 53 passed（SGEC 21 + 原 pipeline 32）                                                           |
| SGEC 纯模块         | 106 passed                                                                                      |
| 独立 pure / PG 探针 | 95 / 10 passed                                                                                  |
| 私有变异            | 5 项有效变异杀死并原字节恢复                                                                    |
| 文档原 Python smoke | 7 正负例通过                                                                                    |
| 前端 Vitest         | 1429 passed                                                                                     |
| Fake API            | 141 passed                                                                                      |
| build               | 47 passed                                                                                       |
| API types           | 10 passed                                                                                       |
| Playwright E2E      | 326 = Chromium 163 + WebKit 163，0 retry/skip/flaky                                             |
| 远端 CI             | [44895438421](https://github.com/sunpcm/EchoTalk/actions/runs/44895438421) 五 delivery job 成功 |
| PR Guard            | [44895438379](https://github.com/sunpcm/EchoTalk/actions/runs/44895438379) 成功                 |

> iOS job 仅无签名 Simulator 编译，macOS 仅 probe，不等于真机/正式客户端/分发。

## GitHub open issues 索引（17 条，2026-11-21 只读快照）

来源为主控实时只读搜索，完整标题/链接/正文见 `.review/reports/docs-single-source-20261121/OPEN-ISSUES.json`（仅原时点本地证据）。#30、#102 为工程/安全适用性，其余 15 条是 research 情报资料。

| Issue                         | 链接                                          | 性质       |
| ----------------------------- | --------------------------------------------- | ---------- |
| #30 实时语音栈现代化评估      | https://github.com/sunpcm/EchoTalk/issues/30  | 工程评估   |
| #102 ChromaDB CVE 适用性核验  | https://github.com/sunpcm/EchoTalk/issues/102 | 安全适用性 |
| #115 产品与场景竞品简报 11-02 | https://github.com/sunpcm/EchoTalk/issues/115 | research   |
| #116 实时语音情报 11-03       | https://github.com/sunpcm/EchoTalk/issues/116 | research   |
| #120 学习科学与反馈 11-04     | https://github.com/sunpcm/EchoTalk/issues/120 | research   |
| #123 工程与安全 11-05         | https://github.com/sunpcm/EchoTalk/issues/123 | research   |
| #126 周收敛 11-06             | https://github.com/sunpcm/EchoTalk/issues/126 | research   |
| #127 实时语音栈选型结论 11-06 | https://github.com/sunpcm/EchoTalk/issues/127 | research   |
| #130 产品与场景竞品简报 11-09 | https://github.com/sunpcm/EchoTalk/issues/130 | research   |
| #132 实时语音情报 11-10       | https://github.com/sunpcm/EchoTalk/issues/132 | research   |
| #135 学习科学与反馈 11-11     | https://github.com/sunpcm/EchoTalk/issues/135 | research   |
| #146 工程与安全 11-12         | https://github.com/sunpcm/EchoTalk/issues/146 | research   |
| #156 周收敛 11-13             | https://github.com/sunpcm/EchoTalk/issues/156 | research   |
| #189 产品与场景竞品简报 11-16 | https://github.com/sunpcm/EchoTalk/issues/189 | research   |
| #198 实时语音情报 11-17       | https://github.com/sunpcm/EchoTalk/issues/198 | research   |
| #200 工程与安全 11-19         | https://github.com/sunpcm/EchoTalk/issues/200 | research   |
| #201 周收敛 11-20             | https://github.com/sunpcm/EchoTalk/issues/201 | research   |

> research issue 正文里的历史版本（如 `livekit-agents 1.4.3`）与过往“未实现”不自动代表本树；本树当前固定 1.6.10。#200/#201 补丁候选只能作待核建议，不自动升级依赖；语音质量/延迟/费用 benchmark 未做，不引用厂商数字冒充本项目成绩。
