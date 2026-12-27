<div align="center">
  <img src="docs/assets/branding/echotalk-app-icon.svg" width="128" height="128" alt="EchoTalk Logo" />
  <h1>EchoTalk — AI 英语口语练习平台</h1>
</div>

EchoTalk 通过 LiveKit 让学习者与 AI 练习英语口语。基础轨使用服务端 Provider 配置，自定义轨使用账号验证过的自备密钥（BYOK）。

- **练习推荐场景**时，在首页场景卡上选择「口语难度」（基础、进阶、挑战），再点「进入练习」。档位调整教师的措辞和追问，课程材料保留原有 CEFR 等级。
- **使用 DocTalk** 时，在首页打开「文档对话」，粘贴文本或选取 TXT、Markdown 文件。导入时草稿留在浏览器。点击「开始对话」创建会话时，后端接收并保存正文和对话指令，Agent 随后将两者交给本次对话的语言模型。
- **通话中**可在字幕区上翻查看对话，滚到底部后继续跟随最新发言。宽屏和窄屏每次通话都默认收起回答提示。点击「开启本次通话的回答提示」后，轮到你回答时，Agent 可按最近对话和口语档位生成英文提示，可能产生模型费用。
- **练习结束后**可查看练习手记，也可从日、周记录回看。默认发音由文本模拟，语法由演示规则分析。手记隐藏模拟评分、模拟音素、演示纠错和来源不明的反馈。没有可展示的结果不代表没有错误。真实 SGEC 语法分析需单独配置，支持的错项可直接开始专项复练。首页分别展示纠错和目标用对次数。[语法评估验收手册](docs/SGEC_API_ACCEPTANCE.md)

## 当前状态

功能、子功能、当前进度、未验收、待办、卡点与开单**只在 [TODO](TODO.md) 维护**。
本文只保留项目入口、开发启动/配置命令、目录与安全边界，不重复维护平台验收状态。

平台定位（静态介绍，验收状态见 [TODO](TODO.md)）：

- Web：React/Vite 产品客户端。
- iOS：同一前端的 Capacitor 工程与构建/同步入口。
- macOS：[独立探针](tools/macos-m1-native-probe/README.md)覆盖原生认证与离线媒体接线，正式桌面客户端的交付状态见总账。
- Android / Windows：后续扩展方向，当前无正式交付。

## 架构与目录

复用业务、UI、API 客户端和状态，通过薄平台适配隔离原生 SDK、登录、安全存储、
权限、媒体设备与生命周期。未来 Android/Windows 沿此边界扩展；不提前实现新平台或抽大型 shared-core。
当前适配尚不完整：iOS 有原生生命周期接线，Tauri 仍走 Web 生命周期分支；认证探针尚未接共享 UI。

```text
apps/vite-app/                  React + TypeScript + Zustand，共享产品 UI
  src/                         产品源码入口：App/Dashboard、组件、数据、状态、hooks、i18n、lib、platform
    components/dashboard/      推荐场景、活动会话与学习进度组件
    data/                      只读查询与数据访问 hooks（进度/语法/只读契约）
    lib/api.generated.ts       由真实 OpenAPI 生成的 HTTP API 类型（禁止手改）
    lib/agentAnalysis.generated.ts   G3 同源生成契约（Python 单源，见 agent-analysis.contract.generated.json）
    platform/                  平台识别、地址与生命周期适配
  ios/                         Capacitor iOS 工程
backend/                       FastAPI + SQLAlchemy / Alembic
  livekit_agent/               LiveKit Agent：STT → LLM → TTS
  workers/analysis_worker.py   PostgreSQL 持久化分析任务 Worker
  services/                   分析、BKT 知识追踪、课程与设置等业务
  data/                       版本化离线教学语料（teaching_materials.json）
packages/configs/              共享工具配置
tools/macos-m1-native-probe/    独立的原生认证与媒体探针
docs/                         架构、契约与验收资料
```

API、Agent 和分析 Worker 是独立进程，共用 PostgreSQL；当前不依赖 Redis/Celery。
通话可以选硅基流动中国站或 OpenRouter，一把密钥用于按句识别、对话、回答提示与语音合成。
高级组合保留 Deepgram STT、Cartesia TTS 和 SiliconFlow / OpenRouter LLM。
使用和升级请先读[单平台通话与专项复练](docs/VOICE_PRESETS_AND_PRACTICE.md)。
Provider 目录存在、密钥拨测成功或 readiness 返回 200 都不证明真实语音可用。

## 最小本地开发

以下步骤用于本机开发；真实服务、设备和分发需单独验收。
准备 Python **3.12**（`>=3.12,<3.13`）、uv **0.9.18**、Node **22**、pnpm **10.26.0**，
以及独立本地 PostgreSQL 15 开发实例/空库、可达的 LiveKit 与 Provider 服务。
不要复用应用、QA、生产、其他 lane 或自动化专用测试库。

### 1. 冻结安装与配置

从仓库根执行；后续命令中的 `cd backend` 也均相对仓库根。

```bash
corepack enable pnpm
pnpm install --frozen-lockfile
cd backend
uv sync --frozen --group dev --python 3.12 --no-python-downloads
cd ..
# 已有配置先备份；否则从认证骨架开始
if [ -f .env ]; then
  cp -p .env ".env.backup-$(date +%Y%m%d%H%M%S).local"
else
  cp .env.example .env
fi
```

后端 `config.py` 与 Agent 启动入口读取**仓库根 `.env`**，不是 `backend/.env`；
Vite dev 同样读取根目录。`.env.example` 只是认证/加密骨架，不包含全部运行配置。
编辑根 `.env`，补齐以下值（占位符必须替换）：

```dotenv
DATABASE_URL=postgresql://local_user:local_password@127.0.0.1:5432/echotalk_local_dev
AUTH_MODE=dev
DEV_AUTH_TOKEN=<随机本地开发token>
VITE_AUTH_MODE=dev
VITE_DEV_AUTH_TOKEN=<与DEV_AUTH_TOKEN完全相同>
CREDENTIAL_ENCRYPTION_KEYS={"local-v1":"<独立生成的Fernet密钥>"}
ACTIVE_CREDENTIAL_KEY_VERSION=local-v1
LIVEKIT_URL=wss://<你的LiveKit主机>
LIVEKIT_API_KEY=<LiveKit服务端key>
LIVEKIT_API_SECRET=<LiveKit服务端secret>
# 以下为基础轨的 Provider 配置；自定义轨在账号设置中填写并验证密钥
DEEPGRAM_API_KEY=<STT密钥>
CARTESIA_API_KEY=<TTS密钥>
DEFAULT_LLM_PROVIDER=siliconflow
SILICONFLOW_API_KEY=<LLM密钥>
DEFAULT_LLM_MODEL=<该Provider可用的模型ID>
```

LLM 二选一：使用 OpenRouter 时设 `DEFAULT_LLM_PROVIDER=openrouter`，填写
`OPENROUTER_API_KEY` 并选择其可用模型。凭据只保存在本地，不写入 Git 或日志。
可在 `backend` 执行以下命令分别生成 dev token 和独立加密密钥，再安全填入配置；不要复用示例密钥：

```bash
uv run --frozen python -c "import secrets; print(secrets.token_urlsafe(32))"
uv run --frozen python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

默认 `CALL_LEASE_MODE=disabled`；Cloud 单端占用尚未完成共享通话接线，不要为试通语音擅自开启。

### 2. 初始化隔离开发库

先创建归自己所有的空开发库，并确认根 `.env` 的 `DATABASE_URL` 指向它。
历史初始迁移含 `DROP ... CASCADE`：**不能直接对任意现有库升级**；有数据时先备份、审查迁移并单独制定方案。
以下仅用于已核实的隔离空库，在 `backend` 执行：

```bash
uv run --frozen alembic upgrade head
uv run --frozen alembic current
# 显式写入参考技能；该CLI不读.env，必须单独传入同一开发库URL
DATABASE_URL='postgresql://local_user:local_password@127.0.0.1:5432/echotalk_local_dev' \
  uv run --frozen python -m seed_reference_data
# 只校验离线课程目录并输出摘要，不写数据库
uv run --frozen python -m scripts.seed_corpus
```

### 3. 分终端启动

每个新终端先进入仓库根，再执行对应命令；`uv run --frozen` 明确选择后端项目环境。

```bash
# 终端一：API，仅监听本机
cd backend
uv run --frozen uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

```bash
# 终端二：语音 Agent；启动可能涉及模型资源，须先具备相应依赖/网络条件
cd backend
uv run --frozen python -m livekit_agent dev
```

```bash
# 终端三：持久化分析 Worker，否则结束后的分析任务不会被消费
cd backend
uv run --frozen python -m workers.analysis_worker
```

```bash
# 终端四：Vite HTTPS 客户端，默认仅监听127.0.0.1:5173
pnpm dev:vite
```

访问 `https://localhost:5173`，按本地开发证书配置完成信任并授权麦克风。
新账号默认免费且使用自备密钥。首次练习前在设置中选一个通话平台并保存密钥，也可在高级组合分别配置三个角色。
托管服务需要相应账号权限。仅填写服务端 `.env` 无法为免费账号开通托管。
Web 默认访问同源 `/api`。跨源时给 `VITE_API_BASE_URL` 设置绝对地址，旧环境示例中的 `VITE_API_URL` 对产品客户端无效。
Vite 开发服务器将 `/api` 代理至 `http://localhost:8000`，按 `LIVEKIT_URL` 配置 WebSocket 代理；
真实语音仍依赖 WSS、ICE/TURN 可达性、有效 Provider 与 Agent 注册，不能靠 Mock 开关推定通过。
若浏览器直接跨源访问 API，需将 `https://localhost:5173` 加入后端 `CORS_ORIGINS` JSON 数组；不要使用通配符。

API 存活探测为 `http://localhost:8000/api/health`；它不检查真实语音。
接口定义见 [canonical OpenAPI](backend/openapi.json)，运行中的交互文档为 `http://localhost:8000/docs`。
[Compose](docker-compose.yml) 是另一条启动路径。先读 [Compose 启动契约](docs/COMPOSE_STARTUP_CONTRACT.md)。新库显式运行 `echotalk-seed`，等待迁移成功并核对 10 个技能。直接 `up` 不会播种，技能缺失时分析任务暂停。存量库升级须先核查历史并排空旧版本目标队列。
Web 构建生产包时配置 OIDC 并留空 dev token。Web 语音代理默认与 API、Agent 共用 `LIVEKIT_URL`。显式指定独立 `LIVEKIT_UPSTREAM` 时须核对目标项目。

## 验证入口与安全边界

完整测试树、解释器、专用测试库与证据规则见 [Agent 评审手册 §2/§3](docs/agent-review-loop.md)。
常用入口如下；后端测试必须先绑定获准的独立测试库，禁止回退根 `.env` 的开发/应用库：

```bash
# 仓库根：前端质量与构建
pnpm lint && pnpm typecheck && pnpm format:check && pnpm build
# 仓库根：Vite 客户端 Vitest 和 Fake API 浏览器 E2E
pnpm --filter vite-app test
pnpm --filter vite-app test:e2e
# 仓库根：仅在后端测试环境和数据库已显式隔离后执行
(cd backend && uv run --frozen python -m pytest --cov=. --cov-report=term-missing)
```

Fake API E2E 不代替真实 IdP、LiveKit/Provider、设备或生产验收；各类验收证据须分别记录。
上述开发步骤显式使用 dev token。生产使用 OIDC，校验 issuer、audience 和 JWKS，失败关闭。
原生客户端是 public client，不含 client secret；服务端密钥、用户 Token 和 BYOK 密文不得进入前端包或诊断日志。
构建与 dev 配置隔离：平台构建入口 `pnpm build:web` / `pnpm build:ios` 读取 app 目录配置，
输出隔离在 `dist/<platform>/<mode>`；根 `.env` 不能直接当发布配置，生产包不得含 dev token。

## 文档导航

- [唯一功能/进度/待办/卡点/开单总账](TODO.md)：当前状态与未验收边界以这里为准。
- [文档总索引](docs/README.md)
- [跨平台架构](docs/CROSS_PLATFORM_ARCHITECTURE.md) · [认证生命周期](docs/CROSS_PLATFORM_AUTH_LIFECYCLE.md) · [通话占用契约](docs/CROSS_PLATFORM_CALL_LEASE.md)
- [原生认证验证及未验边界](docs/verification/cross-platform/MACOS-M1-NATIVE-AUTH.md)
- [旧状态页、阶段计划及其替代入口](docs/README.md#历史实现资料)
