# GitHub Issue 评估（2026-11-05）

> 历史记录。以下评估基于 2026 年 11 月 5 日可见的代码和议题状态。随后 [#125](https://github.com/sunpcm/EchoTalk/pull/125) 合入日志脱敏，[#131](https://github.com/sunpcm/EchoTalk/pull/131) 更新 LiveKit 和认证依赖，[#203](https://github.com/sunpcm/EchoTalk/pull/203) 接入语法分析。当前待办见[项目 TODO](../../TODO.md)。

对照 `main@d39be78`（2026-11-02）逐条核对 7 个 open issue。只读评估：未改代码、未改依赖、未在 GitHub 上发评论或关 issue。

## 总览

| Issue                                                                    | 类型 | 结论                                                                                                              | 建议动作                                                   | 优先级   |
| ------------------------------------------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------- |
| [#63](https://github.com/sunpcm/EchoTalk/issues/63) Vite dev-server 漏洞 | 安全 | **已修复**：[#92](https://github.com/sunpcm/EchoTalk/pull/92) 于 2026-10-20 合并，锁文件为 `vite@7.3.7`（≥7.3.5） | 附证据后关闭                                               | —        |
| [#123](https://github.com/sunpcm/EchoTalk/issues/123) 工程与安全简报     | 情报 | 三条发现都核实了；**LiveKit 日志泄 Key 需要处理**                                                                 | 拆出 1 个安全 issue（方案 A）和 1 个技术债 issue（方案 B） | P1       |
| [#102](https://github.com/sunpcm/EchoTalk/issues/102) ChromaDB CVE       | 安全 | 代码侧已经不适用（RF-05 删除了 Chroma）；部署侧是否已清理仍未知                                                   | 按现有评论补部署证据后关闭                                 | P2       |
| [#120](https://github.com/sunpcm/EchoTalk/issues/120) 学习科学简报       | 情报 | 方向对，但**有一处事实偏差**（见下文）                                                                            | 修正这一点，按方案 C 排序                                  | P2       |
| [#116](https://github.com/sunpcm/EchoTalk/issues/116) 实时语音简报       | 情报 | 和 #30 大量重复                                                                                                   | 并入 #30，在 #116 里链接过去                               | P3       |
| [#30](https://github.com/sunpcm/EchoTalk/issues/30) 语音栈现代化评估     | 评估 | 合理，但受 RF-12 门槛约束，现在不能做                                                                             | 保持开放；把安全升级从里面拆出来（方案 A）                 | P3       |
| [#115](https://github.com/sunpcm/EchoTalk/issues/115) 产品竞品简报       | 情报 | 合理，属于产品口径，需要你来裁定                                                                                  | 候选方案 D，等你决定                                       | 产品决策 |

---

## 方案 A：LiveKit Agents 日志泄露 API Key（来自 #123，P1）

### 核实结果

- 上游公告 [GHSA-q77r-q2p5-68vf](https://github.com/livekit/agents/security/advisories/GHSA-q77r-q2p5-68vf)：影响 `livekit-agents <1.6.10`，在 `1.6.10` 修复。官方定级 **medium**，#123 写的是 🔴。由于 BYOK 场景下泄露的可能是用户自己的 Key，按项目实际风险定为 P1 是合理的。
- 我们锁定的是 `livekit-agents==1.4.3`，`livekit-plugins-{deepgram,cartesia,openai,silero}==1.4.3`，在受影响范围内。
- 补丁 [livekit/agents#6740](https://github.com/livekit/agents/pull/6740) 的思路：WebSocket 握手失败时，不再把 aiohttp 原始异常串进异常链（`from None`），因为 `RequestInfo` 带着鉴权头，URL 里还可能带 `?api_key=`；连接池预热失败时只记录异常类型。
- EchoTalk 自己的日志已经脱敏（`safe_session_id`、`safe_code`，`CredentialResolver` 的 repr 掩码等）。**泄露路径在框架和插件内部的异常与 traceback 日志里，不在我们的代码里。**

### 关键发现：1.6.10 不需要升 OpenAI 大版本

据 PyPI 元数据，`livekit-agents 1.6.10` 要求 `openai>=2,<3`，`livekit-plugins-openai 1.6.10` 要求 `openai>=2.50`。我们锁的 `openai 2.54.0` 满足这两个条件。真正需要跟着升的只有：

| 包                 | 当前   | 1.6.10 要求                                                          |
| ------------------ | ------ | -------------------------------------------------------------------- |
| `livekit`（rtc）   | 1.1.2  | ==1.1.14                                                             |
| `livekit-api`      | 1.1.0  | >=1.2.0,<2                                                           |
| `livekit-protocol` | 1.1.27 | >=1.1.21                                                             |
| 新增传递依赖       | —      | `livekit-local-inference`、`opentelemetry-*`、`prometheus-client` 等 |

所以 **1.6.10 可以作为安全落点**，和 #30/#116 讨论的 1.8.x 现代化（要动 `openai>=3.19`）彻底分开，不必等 RF-12 的四个前置项。这和 [#63](https://github.com/sunpcm/EchoTalk/issues/63) 的处理方式一致：先打安全补丁，架构升级另外审。

### 实施步骤

1. **先做止血，不改依赖。** 在 Agent 启动时，给 `livekit.agents` 和 `livekit.plugins` 两个 logger 加一个脱敏 `logging.Filter`。它负责：
   - 去掉 `?api_key=`、`&jwt_token=`、`Authorization:`、`Token ` 后面的值；
   - 同时检查 `record.msg`、`record.args` 和格式化后的 `exc_text`。

   这一步可以单独评审、单独回滚，用 Canary Key 写回归测试，而且升级之后仍然保留，作为纵深防御。

   > **状态（2026-11-05）：本地已实现，未提交。**
   >
   > - 新增 `backend/livekit_agent/log_redaction.py`。它包装 `logging.Logger.makeRecord`，不用 `LogRecordFactory`：`extra=` 字段是在 factory 返回之后才写入记录的，factory 看不到。
   > - 安装位置：`bootstrap.main()` 第一行（主进程），以及 `entrypoint()` 开头（Job 子进程；spawn/forkserver 方式启动的子进程不继承主进程的设置）。
   > - `plugin_factory._validate_api_key` 会登记清洗后的 Key，供精确替换。
   > - 脱敏本身出错时，整条日志内容丢弃，绝不放行原文。
   > - 回归测试：`tests/test_log_redaction.py` 共 21 例。覆盖 Cartesia URL、Deepgram Authorization 头、异常链 traceback、LiveKit `JsonFormatter`、IPC 转发、asyncio 未取回异常和 `extra` 字段。变异验证：去掉钩子后，10 个依赖钩子的用例全部失败。
   > - 完整 backend pytest 只做了离线运行：536 passed；66 failed 和 28 errors 全部是占位数据库不可达导致，PG 集成用例未在专用测试库上跑。

2. **再升级到 1.6.10。** `livekit-agents` 和四个插件一起升到 `==1.6.10`，`livekit` 升到 `1.1.14`，`livekit-api` 升到 `>=1.2.0`。用 `uv lock` 重新生成锁文件，再导出 `requirements.txt`。不混入 Turn Detector、模型更换或 OpenAI 3。
3. **轮换排查（人工，属于部署侧）。** 在各环境的 Agent 日志和日志汇聚里检索 Deepgram、Cartesia、OpenRouter、SiliconFlow 的 Key 前缀，以及 `api_key=` 和 `WSServerHandshakeError`。命中后：
   - 平台 Key 直接轮换；
   - BYOK Key 通知对应用户，或者把凭据标记为需要重新验证。
4. **验收：**
   - backend pytest 全量通过（ProviderValidationService、CredentialResolver、ProviderRegistry、error_mapper）；
   - Vite Vitest 和 Playwright 通过；
   - 跑一次真实 LiveKit 会话冒烟，基础轨和自定义轨各一次；
   - 故意配一个错的 Key，触发握手失败，确认日志里没有 Canary 明文。
5. **回滚：** 依赖 manifest 和锁文件原子回退；第 1 步的脱敏 Filter 保留。

## 方案 B：python-jose 迁移到 PyJWT（来自 #123，技术债，P3）

- 核实结果：`backend/auth.py:80` 先用白名单把 `alg` 限制在 `RS256`/`ES256`，`:95` 再以 `algorithms=[algorithm]` 调用解码。这正是公告里的缓解条件，**目前没有可利用面**。
- `python-jose` 只在 `auth.py` 和 `tests/test_auth.py` 里用到。`pyjwt 2.15.1` 已经在锁文件中（livekit-agents 依赖它），`tests/test_call_leases.py` 也已经在用它。
- 方案：把 `jwt.decode` 换成 `jwt.PyJWK(jwk).key` 加 `jwt.decode(..., algorithms=[alg], audience=..., issuer=..., options={"require": ["exp", "sub"]})`，异常换成 `jwt.PyJWTError`。另外补一个回归用例：伪造 HS256 token，且 `kid` 指向 RSA 公钥。迁移完从 `pyproject.toml` 删掉 `python-jose`。
- 不紧急，可以和下一次后端依赖整理一起做。

## Rollup（来自 #123，低）

`rollup@4.55.1` 只在构建期使用，没有外部输入决定 chunk 名，风险很低。下次 Vite 7.3.x 补丁更新时确认解析到 `>=4.59.0` 即可，不单独开 issue。

## #102 ChromaDB

代码侧核实结果和 2026-11-02 的那条评论一致：`docker-compose.yml`、`pyproject.toml`、运行时代码里都没有 Chroma，只在 `tests/test_rag_service.py:355` 里作为“禁止导入”的断言出现。剩下的验收只能在部署环境完成：确认实际运行的镜像和 SHA、确认没有残留的 Chroma 容器、端口或 ingress、确认历史卷已备份或清理。**这些我无法从本地验证**，补齐证据后就可以关闭。

## 方案 C：会后分析真实信号（来自 #120，P2）

### 事实修正

#120 说“下游 BKT 和推荐吃的信号目前全是合成的”，这不准确。实际情况是：

- `services/analysis_jobs.py:173` 只在 assessment 不是 synthetic 时才调用 `update_knowledge`；
- `services/analysis_service.py:284` 在发音或任一语法错误是 synthetic 时也会直接 return。

也就是说，**合成信号被挡在 BKT 之外，BKT 目前实际上一次都不更新**，而不是在被假数据污染。另外，`USE_MOCK_ELSA=False` 时 `analyze_session` 会直接抛错，整个分析 Job 失败。

这带来一个设计约束：这道门是“全有或全无”。如果语法先换成真实 LLM，而发音仍是 mock，`assessment.is_synthetic=True` 会把真实的语法信号一起挡掉。

### 建议顺序

1. **按来源拆开门控。** 把“任一来源是 synthetic 就整体跳过”改成“按观察来源过滤”：只把 `is_synthetic=False` 的观察喂给 BKT。同时把 `USE_MOCK_ELSA=False` 时的行为从抛错改成“跳过发音，只做语法”。这一步改动小，没有新依赖，是后面两步的前置。
2. **语法换成 LLM SGEC。** 用现有的 OpenAI 兼容通道（SiliconFlow 或 OpenRouter）给用户转录做纠错，输出结构化 JSON：错误片段、改正、规则解释、建议、`confidence`、`skill_tag`。写入时设置 `source="llm_sgec"`、`is_synthetic=False`。`skill_tag` 必须落在 `skills` 表的枚举里，否则丢弃。BKT 按 `confidence` 设阈值。需要一个离线评测集，把“纠错对不对”和“解释好不好”分开打分（SPFG 的结论）。
3. **发音这条线，先做音频采集，再做 provider 选型。** 目前后端没有会话音频落盘或 egress 实现（`agent.py` 里的 `record_utterance` 是情绪分析的文本接口）。必须先单独设计“会后挑 3–5 句用户音频切片”，包括存储、保留期限、用户授权和删除。之后才谈得上比较 Azure unscripted、Speechace，以及 OpenPronounce 跟读。**不要用通用音频 LLM 给发音打分**：2601.16230 显示它会系统性高估差发音。

> #120 下的 [CHIVOX-Speech 评论](https://github.com/sunpcm/EchoTalk/issues/120#issuecomment-6647456173) 是供应商推广，不是来自项目的需求。它说“BYOK 直接接入”并不成立：当前 BYOK 只有 STT、LLM、TTS 三个槽位，没有发音 provider 槽位，也没有音频采集链路。可以把驰声作为第 3 步选型时的候选之一，但不建议现在回复或接入。是否隐藏这条评论，由你决定。

## #30 / #116 语音栈现代化

- 仍然有效：Agents 和插件 1.4.3，Deepgram/Cartesia 构造器没有显式指定模型（`plugin_factory.py:109,169`），只有 Silero VAD。
- #30 里“Docker 用 Python 3.11”这条已经过时：现在 `backend/Dockerfile` 用的是 `python:3.12-slim`。
- TODO 显示 RF-04、RF-07、RF-09、RF-12 都还没勾选，所以按项目规则，1.8.x 升级、Turn Detector、Flux、Sonic 3.6、Qwen3.8 评估**现在不能开工**。
- #116 新增的三个点（`e2e_latency` 基线、STT fallback 与卡死检测、Deepgram `language_hint`）都应该作为候选项追加到 #30 的 benchmark 矩阵里；#116 本身作为情报记录关闭即可。`language_hint` 需要先确认 LiveKit deepgram 插件是否透传这个参数。
- 方案 A 落地后，#30 的基线变成 1.6.10，要在 #30 里注明。

## 方案 D：产品闭环（来自 #115，等待产品裁定）

下面三个方向都改变产品口径，按项目规则应该由你来定，这里只给出评估：

1. **场景交际目标 + Task Completion（建议最先做）。** 在 `backend/data/teaching_materials.json` 的场景条目里增加 `goals[]`（目前没有这个字段）。会后让 LLM 根据转录逐条判定是否完成。成本低，能直接提升进度感，和方案 C 第 2 步共用同一条 LLM 分析通道。
2. **文档追问模板（DocTalk）。** 为面试官式、研讨式提供结构化追问 checklist prompt。只改 prompt，不需要改数据模型。
3. **跨会话记忆 → 自动补练。** 依赖 BKT 真的被更新，所以要等方案 C 的第 1、2 步完成之后再做。

## 建议执行顺序

1. 关闭 #63（附 #92 和锁文件证据）。
2. 方案 A：先做第 1 步（脱敏 Filter），再做第 2 步（升到 1.6.10），同时人工排查日志、轮换 Key。
3. 方案 C 第 1 步（按来源门控），然后第 2 步（语法 LLM 化）。
4. 方案 D 第 1 步（场景目标），等你确认产品口径。
5. #102 补部署证据后关闭；#116 并入 #30 后关闭；方案 B 在下次依赖整理时顺带做。
