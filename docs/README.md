# 文档导航

首次使用或启动项目请看[产品入口与本地开发](../README.md)。当前状态统一在根目录 `TODO.md` 维护，按需查看[主线交付与验收](../TODO.md#主线交付与验收)、[可行动待办](../TODO.md#可行动待办)或 [GitHub 议题](../TODO.md#github-议题)。

## 架构与治理

- [系统架构](./ARCHITECTURE.md)：当前运行时、数据所有权、部署拓扑与仍然成立的风险。
- [三端架构与交付门禁](./CROSS_PLATFORM_ARCHITECTURE.md)：Web/iOS/macOS 业务规则、网络/认证契约与 §8.2 构建同步契约；状态见 `TODO.md`。
- [Agent 评审手册](./agent-review-loop.md)：三端评审循环、测试树、环境和并行边界。
- [外部 CLI 自动评审接入](./REVIEW_LOOP_AUTOMATION.md)：本地状态门禁、授权、预算、暂停恢复及交付判定。
- [实时语音栈选型与升级决策](./REALTIME_VOICE_SELECTION.md)：媒体、语音与教学职责分层、公开证据、候选路线及验收口径。
- [Compose 启动契约](./COMPOSE_STARTUP_CONTRACT.md)说明数据库、一次性迁移、API 就绪检查与 Web 的启动顺序。

## 有效契约与验收

- [单平台通话与专项复练](./VOICE_PRESETS_AND_PRACTICE.md)说明密钥绑定、并发保存、按句语音、迁移和学习证据。

- 练习交互见[文档导入契约](./CROSS_PLATFORM_DOC_IMPORT.md)和[动态回答提示契约](./CROSS_PLATFORM_ANSWER_RECOMMENDATIONS.md)。前者覆盖文件选取到本地草稿，提交正文和对话指令的边界见[产品入口](../README.md)。
- 真实服务与费用分别查[真实链路验收手册](./REAL_FLOW_ACCEPTANCE.md)、[SGEC 语法评估验收手册](./SGEC_API_ACCEPTANCE.md)和[预发布资源与费用方案](./STAGING_RESOURCE_COST_PLAN.md)。运行范围与结果回查总账。
- macOS 探针分两份记录：[原生认证回跳及取消](./verification/cross-platform/MACOS-M1-NATIVE-AUTH.md)、[离线媒体接线与回归](./verification/cross-platform/MACOS-M1-OFFLINE-MEDIA.md)。
- 跨端局部验收记录：[占用 API](./verification/cross-platform/CP-02-LEASE-API.md)、[独立占用控制器](./verification/cross-platform/CP-02-LEASE-CONTROLLER.md)、[Web 生命周期](./verification/cross-platform/CP-01-WEB-LIFECYCLE.md)。

下列阶段手册仍可按功能选取回归用例。运行环境按[本地开发说明](../README.md)准备，例如 Phase 5 的旧 `JWT_SECRET_KEY` 派生示例已由独立 Fernet 密钥环取代，Phase 7 的 Agent 使用 `python -m livekit_agent dev` 启动。

| 阶段               | 技术说明                                         | 验收手册                                           | 补充设计                                                     |
| ------------------ | ------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------ |
| Phase 5：双轨 BYOK | [PHASE_5_TECH_STACK.md](./PHASE_5_TECH_STACK.md) | [PHASE_5_MANUAL_TEST.md](./PHASE_5_MANUAL_TEST.md) | —                                                            |
| Phase 6：BYOK 校验 | [PHASE_6_TECH_STACK.md](./PHASE_6_TECH_STACK.md) | [PHASE_6_MANUAL_TEST.md](./PHASE_6_MANUAL_TEST.md) | —                                                            |
| Phase 7：DocTalk   | [PHASE_7_TECH_STACK.md](./PHASE_7_TECH_STACK.md) | [PHASE_7_MANUAL_TEST.md](./PHASE_7_MANUAL_TEST.md) | [PHASE_7_DOC_CHAT_DESIGN.md](./PHASE_7_DOC_CHAT_DESIGN.md)   |
| Phase 8：三主题    | [PHASE_8_TECH_STACK.md](./PHASE_8_TECH_STACK.md) | [PHASE_8_MANUAL_TEST.md](./PHASE_8_MANUAL_TEST.md) | [PHASE_8_UI_THEME_UPGRADE.md](./PHASE_8_UI_THEME_UPGRADE.md) |

## 历史实现资料

[12 月 2 日总账快照](./archive/2026-12-02-status-snapshot.md)保留旧 PR 与候选分支验证矩阵、历史凭据验收与合成验收记录，以及旧议题索引。完整原文仍可用 `git show 4268bf4:TODO.md` 查阅。[11 月 5 日议题评估](./history/2026-11-05-issue-triage.md)也按当时基线阅读；议题的现行归类见[总账](../TODO.md#github-议题)。

**11 月 21 日归档中，有三份建议先迁移现行技术文档的引用，再决定去留。**

- [PROJECT_STATUS.md](./archive/2026-11-21-document-consolidation/PROJECT_STATUS.md) 仍被[周报时长](./WEEKLY_RECORDED_DURATION_CONTRACT.md)、[周报其余指标](./WEEKLY_REMAINING_METRICS_DESIGN.md)、[场景目标](./SCENARIO_GOALS_DESIGN.md)、[国际化迁移](./I18N_MIGRATION_DESIGN.md)和 [R2 契约](./R2_FOLLOWUP_CONTRACT.md)引用。当前状态查[根 TODO](../TODO.md)，引证历史验收的链接宜指向对应记录或固定 Git 版本。
- [ARCHITECTURE_ROADMAP.md](./archive/2026-11-21-document-consolidation/ARCHITECTURE_ROADMAP.md) 的数据层设计仍被[前端数据层契约](./FRONTEND_DATA_LAYER_CONTRACT.md)引用。现行架构查[系统架构](./ARCHITECTURE.md)，迁移时保留原引用所需的设计依据。
- [NEXT_PHASE_DECISIONS.md](./archive/2026-11-21-document-consolidation/NEXT_PHASE_DECISIONS.md) 的增量附录仍被[B2 实施计划](./B2_IMPLEMENTATION_PLAN.md)引用。已确认的业务口径查[学习事件设计](./LEARNING_EVENTS_DESIGN.md)和[B2 账本契约](./B2_LEDGER_CONTRACT.md)。

**其余五份已有替代入口，可按用途逐份取舍。**

- [OVERVIEW.md](./archive/2026-11-21-document-consolidation/OVERVIEW.md) 的产品用法与启动步骤查[根 README](../README.md)。
- [归档 TODO.md](./archive/2026-11-21-document-consolidation/TODO.md) 和 [NEXT_ACTIONS.md](./archive/2026-11-21-document-consolidation/NEXT_ACTIONS.md) 的后续工作查[可行动待办](../TODO.md#可行动待办)。
- [MVP_REFACTORING_REMEDIATION_PLAN.md](./archive/2026-11-21-document-consolidation/MVP_REFACTORING_REMEDIATION_PLAN.md) 和 [MACOS_MVP_DEVELOPMENT_PLAN.md](./archive/2026-11-21-document-consolidation/MACOS_MVP_DEVELOPMENT_PLAN.md) 的设计分别查[系统架构](./ARCHITECTURE.md)和[跨平台架构](./CROSS_PLATFORM_ARCHITECTURE.md)，交付范围查[主线交付与验收](../TODO.md#主线交付与验收)。

历史与验收引用需另核。例如[11 月实施记录](./history/2026-11.md)仍引用旧 macOS 计划，[RF-06 验收记录](./verification/cross-platform/RF-06-ROOT-CLEANUP.md)仍引用旧重构计划，归档 TODO 也链接旧行动清单。可用 `git grep -n -F 'PROJECT_STATUS.md'` 替换文件名复查链接及正文引用。[Phase 1–4 技术说明与回归步骤](./archive/)、[历史实施与评审回执](./history/)及[验收记录](./verification/cross-platform/)应按文件判断。

## 文档维护规则

- 不新增阶段 Prompt、临时聊天上下文或重复的全局开发规则。
- 计划、功能、进度、卡点、待办、开单统一落入根目录 `TODO.md`；实现细节和人工验收分别进入对应技术说明与验收手册。
- 命令、端口、依赖、功能状态或安全边界变化时，同一变更内同步更新文档。
- 内容过时时，先在入口标明适用基线和替代文档。维护者决定清理某个文件后，再处理指向它的引用。
