# Repository Guidelines

## Project Structure & Module Organization

EchoTalk is a pnpm/Turborepo monorepo with a Python backend. The sole product frontend and Capacitor client live in `apps/vite-app`; brand SVG assets are in `docs/assets/branding` and reusable tooling configuration is under `packages/configs`. FastAPI, LiveKit, PostgreSQL analysis worker, SQLAlchemy, and Alembic code lives in `backend/`. Architecture notes and phase-specific manual checks belong in `docs/`; the root `TODO.md` is the single source of truth for feature/subfeature status, progress, unverified items, backlog, blockers, and issue tracking.

## Build, Test, and Development Commands

- `pnpm install`: install all workspace dependencies (CI uses Node 22; pnpm 10.26).
- `pnpm dev:vite`: run the product HTTPS client.
- `pnpm build`: build all Turbo packages and applications.
- `pnpm lint && pnpm typecheck && pnpm format:check`: run the frontend quality gates.
- `cd backend && uv venv && uv pip install -r requirements.txt`: prepare the Python 3.12 environment.
- `cd backend && uvicorn main:app --reload --port 8000`: run the API locally.
- `cd backend && .venv/bin/ruff format --check . && .venv/bin/ruff check .`: validate backend formatting and linting.
- `docker compose up -d --build`: start the complete local stack.

## Coding Style & Naming Conventions

Prettier enforces 100-character lines, semicolons, double quotes, trailing commas, and LF endings. ESLint uses `@biu/eslint-config`; justify any suppression. Use two spaces in TypeScript/CSS, PascalCase for React components, `useCamelCase` for hooks, camelCase for variables, and kebab-case package directories. Python follows Ruff with 88-character lines; use snake_case for modules/functions and PascalCase for classes. Route frontend copy through `apps/vite-app/src/i18n/`.

## Testing Guidelines

The Vite app has real Vitest tests and Playwright + Fake API E2E; the backend uses pytest with PostgreSQL integration cases. Shared configuration packages do not expose placeholder test scripts. Run lint, typecheck, build, and the relevant flow in `docs/PHASE_*_MANUAL_TEST.md`. Name future frontend tests `*.test.ts(x)` and backend tests `test_*.py`; prefer Vitest/React Testing Library and pytest. Add regression tests for defects.

## Commit & Pull Request Guidelines

History follows Conventional Commit-style subjects such as `feat: ...`, `fix: ...`, and `feat(phase6): ...`. Keep commits focused and imperative. Pull requests should summarize behavior, list verification commands, link the issue or phase document, call out migrations/configuration changes, and include UI screenshots. Husky runs lint-staged formatting and ESLint fixes before commit.

## Security & Configuration

Never commit `.env`, credentials, provider API keys, or user data. Use local environment overrides, preserve explicit dev/OIDC isolation and fail-closed authentication unless the task explicitly changes authentication, and review Alembic migrations before applying them outside development.

## 本地 worktree 与分支的保留条件

清理前用 `git worktree list --verbose` 查看工作树及锁定原因，用 `git config --local --get-regexp '^branch\..*\.description$'` 查看分支备注。锁和备注仅在本机生效。2026-12-01 清理时保留了以下项目。

- `.review/worktrees/cp00` 是常驻验收环境。[评审手册 §2](./docs/agent-review-loop.md) 要求原 `backend/.venv` 和 `.review/rf07-venv` 只读且禁止删除。只有在用户明确解除这项保护、替代环境通过专用数据库和验收脚本验证、固定路径引用已迁移且原始基线已保全后，才可解锁清理。
- `.review/worktrees/real-acceptance-20261123` 和分支 `codex/real-acceptance-20261123` 供设备和 Web 验收使用。两条验收链都已迁移并验证或已退役，且没有进程或启动配置引用旧路径后，可解锁清理。
- 主工作目录检出的 `codex/roadmap-overnight-20261112` 曾保留[11 月 5 日的议题分诊草稿](./docs/history/2026-11-05-issue-triage.md)。草稿已归档。确认工作区干净且主目录已安全切换分支后，可删除旧分支，保留主工作目录。
- 本地 `main@e5aabb4` 有 7 个远端主线没有的历史提交。同步前用 `git log --left-right --oneline main...origin/main` 复核差异，保留可恢复副本，并取得对齐本地 `main` 的明确确认。

每次验收环境迁移、退役或分支合并收尾时，复核受影响的条目。在已授权的清理范围内，条件满足就于本轮检查未提交及忽略文件，保全仍需保留的资料，再解锁并移除对应的关联工作树、清理已集成的任务分支，更新本节和本机备注。条件未满足时保留锁和具体原因。

## Agent 协作规范（评审 / 实施分离）

始终使用中文回答。由本地 `.review/prompts/` 驱动的任务遵守
[`docs/agent-review-loop.md`](./docs/agent-review-loop.md)，本节优先于历史阶段文档中的旧流程。

- 权威顺序：PRD → 跨系统契约 → 实施计划 → 代码与测试；prompt 是指令，不是事实依据。
- 修改前核对 prompt 指定的绝对 worktree、分支、HEAD 和工作树状态；不符就报告，不自行 pull、stash、reset 或切分支。
- 实施只能改指定 lane；主 checkout、其他 lane 及未授权仓库只读。一个 prompt 只执行一轮范围。
- 实施交付停在 Review；独立评审 APPROVED 后可按需 commit 并 push 到该任务分支。不
  pull、rebase 或改写他人分支，不 merge 到 main、部署或发布，除非用户另行授权。
- 云端会话（Claude Code on the web）没有本地 `.review/`，容器会被回收：可 commit 并 push 到
  会话指定的 `claude/...` 分支以保存产出，该分支即待评审交付，合并前须经用户评审；证据写进
  报告或 PR 描述；测试库只用环境内专用的 PostgreSQL 15.19 容器，不读写 `.env`。
- 验收命令经 prompt 指定的 ev.sh，证据与报告只写指定本地目录，不读取 reviewer-probes。
- 独立评审由架构 Agent 亲自执行；不信交付报告，自查 diff、全部测试树与证据，结论为 APPROVED 或 CHANGES REQUESTED。
- 用户已确认 prompt、报告与证据仅保存在主 checkout 的 `.review/`，不纳入 Git。
- 测试仅使用手册 §3 确认的专用库；迁移先独立审查，再按既有授权执行。禁止应用库、QA、生产及其他 lane 的库。
- 新依赖/工具安装、真实外部依赖访问和服务操作遵守用户授权，未知条件报告为未验证，不编造通过。
- 文档冲突无法判定、产品口径变化或已上线契约行为漂移：停下、列证据、等用户裁定。

必跑测试树为 Vite Vitest、Vite Playwright 和 backend pytest；目录、解释器、环境与命令见手册 §2。
未授权或缺失依赖导致不能执行时必须列为阻断，不能把 skip、缓存日志或占位任务当作通过。
