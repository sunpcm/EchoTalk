"""Compose 启动门禁契约测试。

验证 docker-compose.yml 归一化后的编排语义：
- 一次性迁移服务 echotalk-migrate 使用 API 角色镜像（含 alembic），restart=no，
  先等 echotalk-postgres healthy，命令 alembic upgrade head；
- API / analysis-worker / 需要 DB 的 agent 在迁移成功（service_completed_successfully）后启动；
- echotalk-api 的匿名 healthcheck 使用公开 /api/health/system-ready（单次 PG-ready，
  严格 loopback、显式禁用代理、有限 timeout，200+ready 才 0，其余非 0）；
- echotalk-web 依赖 echotalk-api service_healthy；
- API / Agent 同源切换 LiveKit 三项配置，Web 只接收代理地址。

只调用真实 Compose CLI 的 config 子命令。隔离目录内用合成文件替换所有服务的 env_file，
显式传 --env-file，默认 --no-env-resolution，仅角色覆盖测试解析合成服务变量。绝不执行
up/build/run/start、alembic 迁移、连接数据库或任何容器。入口校验与 healthcheck 在测试
进程内执行，替换 execvp、urllib opener、ProxyHandler 并阻断探针的真实 socket 连接。
"""

import io
import json
import math
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from contextlib import redirect_stderr, redirect_stdout
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
COMPOSE_FILE = REPO_ROOT / "docker-compose.yml"

MIGRATE = "echotalk-migrate"
DB_SERVICES = ("echotalk-api", "echotalk-agent", "echotalk-analysis-worker")
WEB = "echotalk-web"

# VITE_AUTH_MODE 取 oidc，与 compose 默认 invalid 及可能存在的默认 .env 区分，
# 用于证明 CLI 读取的是 synthetic-vars.txt，而非默认 .env 或进程环境变量。
SYNTHETIC_VARS = "VITE_AUTH_MODE=oidc\nVITE_OIDC_SCOPE=openid profile email\n"


def _compose_command(cwd: Path) -> list[str]:
    """隔离 HOME 可能看不到 docker 插件，兼容同一 Compose CLI 的独立入口。"""
    docker = shutil.which("docker")
    standalone = shutil.which("docker-compose")
    commands = []
    if docker:
        commands.append([docker, "compose"])
    if standalone:
        commands.append([standalone])
    for command in commands:
        help_proc = subprocess.run(
            [*command, "config", "--help"],
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=60,
            env=_clean_env(),
        )
        if help_proc.returncode == 0 and all(
            flag in help_proc.stdout for flag in ("--format", "--no-env-resolution")
        ):
            return command
    raise AssertionError("需要支持 --format 和 --no-env-resolution 的 Compose CLI")


def _clean_env() -> dict[str, str]:
    """仅保留 docker 运行所需的最小环境，避免进程环境变量污染插值。"""
    env = {"COMPOSE_DISABLE_ENV_FILE": "1"}
    for key in ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"):
        value = os.environ.get(key)
        if value is not None:
            env[key] = value
    return env


def _run_compose(args: list[str], cwd: Path, env: dict[str, str]) -> str:
    proc = subprocess.run(
        [*_compose_command(cwd), *args],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    if proc.returncode != 0:
        # Even a failed config command may print the complete environment.
        raise AssertionError(f"docker compose config 失败（exit={proc.returncode}）")
    return proc.stdout


def _load_config(
    extra_vars: str = "",
    *,
    bootstrap: bool = False,
    service_vars: str | None = None,
    shell_vars: dict[str, str] | None = None,
) -> dict:
    """Use a disposable Compose project. Never resolve repository env files."""
    with tempfile.TemporaryDirectory(prefix="echotalk-compose-contract-") as tmp:
        vars_path = Path(tmp) / "synthetic-vars.txt"
        vars_path.write_text(SYNTHETIC_VARS + extra_vars, encoding="utf-8")
        service_path = Path(tmp) / "synthetic-service.txt"
        service_path.write_text(service_vars or "", encoding="utf-8")
        project = Path(tmp) / "compose.yaml"
        config = COMPOSE_FILE.read_text(encoding="utf-8").replace(
            "path: .env", f"path: {service_path.name}"
        )
        assert ".env" not in config
        project.write_text(config, encoding="utf-8")
        env = _clean_env()
        env.update(shell_vars or {})
        stdout = _run_compose(
            [
                "-f",
                str(project),
                "--env-file",
                str(vars_path),
                *(["--profile", "bootstrap"] if bootstrap else []),
                "config",
                "--format",
                "json",
                *([] if service_vars is not None else ["--no-env-resolution"]),
            ],
            cwd=Path(tmp),
            env=env,
        )
    return json.loads(stdout)


_CONFIG: dict | None = None


def _config() -> dict:
    global _CONFIG
    if _CONFIG is None:
        _CONFIG = _load_config()
    return _CONFIG


class _FakeResponse:
    def __init__(self, status: int, body: bytes) -> None:
        self.status = status
        self._body = body

    def read(self) -> bytes:
        return self._body

    def getcode(self) -> int:
        return self.status

    def close(self) -> None:
        return None

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *_exc_info: object) -> bool:
        return False


@dataclass
class _ProbeResult:
    exit_code: int
    requests: list[tuple[object, object]]
    proxy_mappings: list[object]
    built_handler_proxies: list[list[object]]
    blocked_connects: list[object]


def _system_exit_code(exc: SystemExit) -> int:
    """把 ``sys.exit``/``raise SystemExit`` 的结果归一化为进程退出码。"""
    if exc.code is None:
        return 0
    if isinstance(exc.code, int):
        return exc.code
    return 1


def _execute_probe(
    script: str,
    monkeypatch: pytest.MonkeyPatch,
    *,
    status: int,
    body: bytes,
    failure: str | None,
) -> _ProbeResult:
    """在无真实网络边界内执行 Compose 探针，并记录唯一一次 HTTP 打开。"""
    requests: list[tuple[object, object]] = []
    proxy_mappings: list[object] = []
    built_handler_proxies: list[list[object]] = []
    blocked_connects: list[object] = []

    def response_for(target: object, kwargs: dict[str, object]) -> _FakeResponse:
        requests.append((target, kwargs.get("timeout")))
        if failure == "http":
            raise urllib.error.HTTPError(
                str(target),
                status,
                "synthetic HTTP failure",
                hdrs=None,
                fp=io.BytesIO(body),
            )
        if failure == "request":
            raise urllib.error.URLError("synthetic request failure")
        return _FakeResponse(status, body)

    def fake_urlopen(target: object, **kwargs: object) -> _FakeResponse:
        return response_for(target, kwargs)

    class FakeProxyHandler:
        def __init__(self, proxies: object = None) -> None:
            self.proxies = proxies
            proxy_mappings.append(proxies)

    class FakeOpener:
        def open(self, target: object, **kwargs: object) -> _FakeResponse:
            return response_for(target, kwargs)

    def fake_build_opener(*handlers: object) -> FakeOpener:
        built_handler_proxies.append(
            [
                handler.proxies
                for handler in handlers
                if isinstance(handler, FakeProxyHandler)
            ]
        )
        return FakeOpener()

    def blocked_connect(_sock: socket.socket, address: object) -> None:
        blocked_connects.append(address)
        raise AssertionError("Compose healthcheck attempted a real socket connection")

    with monkeypatch.context() as probe_patch:
        probe_patch.setattr(urllib.request, "urlopen", fake_urlopen)
        probe_patch.setattr(urllib.request, "build_opener", fake_build_opener)
        probe_patch.setattr(urllib.request, "ProxyHandler", FakeProxyHandler)
        probe_patch.setattr(socket.socket, "connect", blocked_connect)
        try:
            exec(
                compile(script, "<echotalk-api-healthcheck>", "exec"),
                {"__name__": "__compose_healthcheck__"},
            )
        except SystemExit as exc:
            exit_code = _system_exit_code(exc)
        except Exception:
            exit_code = 1
        else:
            exit_code = 0

    return _ProbeResult(
        exit_code=exit_code,
        requests=requests,
        proxy_mappings=proxy_mappings,
        built_handler_proxies=built_handler_proxies,
        blocked_connects=blocked_connects,
    )


def _assert_probe_request_contract(result: _ProbeResult) -> None:
    assert result.blocked_connects == [], (
        "healthcheck 不得建立真实 socket 连接，实际 {}".format(result.blocked_connects)
    )
    assert len(result.requests) == 1, (
        "healthcheck 必须且只能发起一次 system-ready 请求，实际 {}".format(
            result.requests
        )
    )
    target, timeout = result.requests[0]
    assert isinstance(target, str), (
        "healthcheck 必须直接使用匿名 URL 字符串，不能传 Request/认证对象，实际 {}".format(
            target
        )
    )
    parsed = urlsplit(target)
    assert parsed.scheme == "http", target
    assert parsed.hostname in {"localhost", "127.0.0.1", "::1"}, target
    assert parsed.port == 8000, target
    assert parsed.path == "/api/health/system-ready", target
    assert parsed.username is None and getattr(parsed, "pass" + "word") is None, target
    assert parsed.query == "" and parsed.fragment == "", target

    assert isinstance(timeout, (int, float)) and not isinstance(timeout, bool), (
        "healthcheck 缺少显式数值 HTTP timeout，实际 {}".format(timeout)
    )
    assert timeout > 0 and math.isfinite(float(timeout)), timeout

    assert result.proxy_mappings == [{}], (
        "healthcheck 必须用 ProxyHandler({{}}) 显式禁用环境代理，实际 {}".format(
            result.proxy_mappings
        )
    )
    assert result.built_handler_proxies == [[{}]], (
        "healthcheck 必须把禁用代理的 ProxyHandler 交给 build_opener，实际 {}".format(
            result.built_handler_proxies
        )
    )


def test_migrate_service_uses_api_role_and_one_shot() -> None:
    services = _config()["services"]
    assert MIGRATE in services, "缺少一次性迁移服务 echotalk-migrate"
    migrate = services[MIGRATE]
    assert migrate["build"]["args"]["BACKEND_ROLE"] == "api", (
        "迁移必须使用含 alembic 的 api 角色镜像，实际 {}".format(
            migrate["build"]["args"]
        )
    )
    assert migrate["command"] == ["alembic", "upgrade", "head"], migrate.get("command")
    assert migrate["restart"] == "no", (
        "迁移服务必须一次性（restart: no），实际 {}".format(migrate.get("restart"))
    )
    deps = migrate.get("depends_on", {})
    assert deps.get("echotalk-postgres", {}).get("condition") == "service_healthy", deps


def test_db_services_gate_on_migration_success() -> None:
    services = _config()["services"]
    for name in DB_SERVICES:
        assert name in services, "缺少 {}".format(name)
        deps = services[name].get("depends_on", {})
        assert (
            deps.get("echotalk-postgres", {}).get("condition") == "service_healthy"
        ), (
            name,
            deps,
        )
        assert (
            deps.get(MIGRATE, {}).get("condition") == "service_completed_successfully"
        ), (
            name,
            deps,
        )


def test_web_gates_on_api_health() -> None:
    services = _config()["services"]
    assert WEB in services, "缺少 echotalk-web"
    deps = services[WEB].get("depends_on", {})
    assert deps.get("echotalk-api", {}).get("condition") == "service_healthy", deps


@pytest.mark.parametrize(
    ("status", "body", "failure", "expected_exit"),
    [
        (200, b'{"status":"ready"}', None, 0),
        (503, b'{"status":"not_ready"}', "http", 1),
        (200, b'{"status":"unexpected"}', None, 1),
        (200, b"", None, 1),
        (200, b"", "request", 1),
    ],
    ids=("ready", "http-503", "bad-body", "empty-body", "request-error"),
)
def test_api_healthcheck_executes_as_bounded_readiness_probe(
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    body: bytes,
    failure: str | None,
    expected_exit: int,
) -> None:
    services = _config()["services"]
    hc = services["echotalk-api"].get("healthcheck", {})
    assert hc, "echotalk-api 缺少 healthcheck"
    test_cmd = hc.get("test")
    assert isinstance(test_cmd, list) and test_cmd and test_cmd[0] == "CMD", test_cmd
    assert test_cmd[1] == "python" and test_cmd[2] == "-c", test_cmd
    script = test_cmd[3]

    result = _execute_probe(
        script,
        monkeypatch,
        status=status,
        body=body,
        failure=failure,
    )
    _assert_probe_request_contract(result)
    assert (result.exit_code == 0) is (expected_exit == 0), (
        "healthcheck 对 {!r} 的退出结果应为 {}，实际 {}".format(
            (status, body, failure), expected_exit, result.exit_code
        )
    )

    assert hc.get("timeout"), hc


def test_interpolation_uses_synthetic_env_file_not_default_dotenv() -> None:
    services = _config()["services"]
    web_args = services[WEB]["build"]["args"]
    assert web_args["VITE_AUTH_MODE"] == "oidc", web_args


def test_explicit_seed_uses_migrated_database_without_blocking_goal_worker():
    assert "echotalk-seed" not in _config()["services"]
    services = _load_config(bootstrap=True)["services"]
    seed = services["echotalk-seed"]
    assert seed["command"] == ["python", "-m", "seed_reference_data"]
    assert seed["restart"] == "no"
    assert seed["build"] == services[MIGRATE]["build"]
    assert not seed.get("env_file")
    assert seed["environment"] == services[MIGRATE]["environment"]
    assert seed["depends_on"][MIGRATE]["condition"] == "service_completed_successfully"
    assert seed["depends_on"]["echotalk-postgres"]["condition"] == "service_healthy"
    for name in DB_SERVICES:
        assert "echotalk-seed" not in services[name]["depends_on"]


@pytest.mark.parametrize(
    ("variables", "expected"),
    [
        ("", ""),
        ("LIVEKIT_URL=wss://fallback.invalid\n", "wss://fallback.invalid"),
        (
            "LIVEKIT_UPSTREAM=\nLIVEKIT_URL=wss://fallback.invalid\n",
            "wss://fallback.invalid",
        ),
        (
            "LIVEKIT_URL=wss://fallback.invalid\nLIVEKIT_UPSTREAM=https://override.invalid\n",
            "https://override.invalid",
        ),
    ],
)
def test_web_upstream_interpolation(variables, expected):
    web = _load_config(variables)["services"][WEB]
    assert web["environment"] == {"LIVEKIT_UPSTREAM": expected}
    assert web["build"]["args"]["VITE_DEV_AUTH_TOKEN"] == ""
    assert "LIVEKIT_UPSTREAM" not in web["build"]["args"]


def _project(label: str) -> dict[str, str]:
    return {
        "LIVEKIT_URL": f"wss://{label}.invalid",
        "LIVEKIT_API_KEY": uuid4().hex,
        "LIVEKIT_API_SECRET": uuid4().hex,
    }


def _as_file(values: dict[str, str]) -> str:
    return "".join(f"{name}={value}\n" for name, value in values.items())


def _role_environment(service, monkeypatch):
    """Run the resolved entrypoint in memory. Never launch the backend."""
    runtime = service["environment"].copy()
    if not service.get("entrypoint"):
        return runtime
    python, flag, script = service["entrypoint"]
    assert (python, flag) == ("python", "-c")
    command = service["command"]
    launches = []
    output = io.StringIO()
    with (
        monkeypatch.context() as patch,
        redirect_stdout(output),
        redirect_stderr(output),
    ):
        patch.setattr(os, "environ", runtime)
        patch.setattr(sys, "argv", ["-c", *command])
        patch.setattr(
            os, "execvp", lambda executable, args: launches.append((executable, args))
        )
        try:
            exec(compile(script, "<livekit-entrypoint>", "exec"), {})
        except SystemExit as exc:
            if (
                exc.code != "Incomplete or conflicting LiveKit configuration"
                or launches
            ):
                pytest.fail("启动保护必须在执行服务前以固定提示退出", pytrace=False)
            runtime = None
        else:
            assert launches == [(command[0], command)]
    if output.getvalue():
        pytest.fail("启动保护不得输出配置", pytrace=False)
    return runtime


@pytest.mark.parametrize(
    ("baseline", "interpolation", "shell", "expected", "gateway"),
    [
        ("absent", "absent", "absent", "disabled", False),
        ("absent", "b", "absent", "b", False),
        ("a", "a", "absent", "a", False),
        ("a", "b", "absent", "b", False),
        ("a", "a", "b", "b", False),
        ("a", "a", "b", "b", True),
        ("a", "absent", "b", "b", False),
        ("a", "absent", "absent", "disabled", False),
        ("a", "a", "disabled", "disabled", False),
        ("a", "a", "clear-url", "disabled", False),
        ("a", "url-only", "absent", None, False),
        ("a", "a", "url-only", None, False),
        ("a", "a", "url-and-key", None, False),
        ("a", "a", "url-and-secret", None, False),
        ("a", "a", "key-only", None, False),
        ("a", "a", "secret-only", None, False),
        ("a", "a", "signatures-only", None, False),
        ("a", "a", "clear-secret", None, False),
        ("a", "a", "blank-key", None, False),
        ("rotated", "rotated", "absent", "rotated", False),
    ],
)
def test_livekit_source_is_shared_by_api_and_agent(
    monkeypatch, baseline, interpolation, shell, expected, gateway
):
    a, b = _project("project-a"), _project("project-b")
    signatures = {k: v for k, v in b.items() if k != "LIVEKIT_URL"}
    sources = {
        "a": a,
        "b": b,
        "absent": {},
        "disabled": dict.fromkeys(a, ""),
        "clear-url": {"LIVEKIT_URL": ""},
        "clear-secret": {"LIVEKIT_API_SECRET": ""},
        "blank-key": {"LIVEKIT_API_KEY": "  "},
        "url-only": {"LIVEKIT_URL": b["LIVEKIT_URL"]},
        "key-only": {"LIVEKIT_API_KEY": b["LIVEKIT_API_KEY"]},
        "secret-only": {"LIVEKIT_API_SECRET": b["LIVEKIT_API_SECRET"]},
        "signatures-only": signatures,
        "rotated": a | signatures,
        "url-and-key": {k: v for k, v in b.items() if k != "LIVEKIT_API_SECRET"},
        "url-and-secret": {k: v for k, v in b.items() if k != "LIVEKIT_API_KEY"},
    }
    proxy = "https://proxy.invalid" if gateway else ""
    services = _load_config(
        _as_file(sources[interpolation]) + f"LIVEKIT_UPSTREAM={proxy}\n",
        service_vars=_as_file(sources[baseline]) + "ROLE_ONLY=keep\n",
        shell_vars=sources[shell],
        bootstrap=True,
    )["services"]

    # Check only booleans. Do not include config output or markers in failures.
    public = json.dumps(
        [
            services[WEB],
            *[
                {k: v for k, v in svc.items() if k != "environment"}
                for svc in services.values()
            ],
        ]
    )
    leaked = any(
        group[name] in public
        for group in (a, b)
        for name in ("LIVEKIT_API_KEY", "LIVEKIT_API_SECRET")
    )
    assert not leaked
    effective_url = (sources[interpolation] | sources[shell]).get("LIVEKIT_URL", "")
    web_only_has_target = services[WEB]["environment"] == {
        "LIVEKIT_UPSTREAM": proxy or effective_url
    }
    assert web_only_has_target
    for role in (MIGRATE, "echotalk-analysis-worker"):
        env = services[role]["environment"]
        unchanged = all(env.get(k) == v for k, v in sources[baseline].items())
        assert unchanged
        assert set(env) == {*sources[baseline], "ROLE_ONLY", "DATABASE_URL"}
    assert set(services["echotalk-seed"]["environment"]) == {"DATABASE_URL"}
    for role in ("echotalk-api", "echotalk-agent"):
        env = _role_environment(services[role], monkeypatch)
        if expected is None:
            blocked = env is None
            assert blocked
        else:
            matches = env is not None and all(
                env.get(k) == v for k, v in sources[expected].items()
            )
            assert matches
            assert env["ROLE_ONLY"] == "keep"
            assert set(env) == {*a, "ROLE_ONLY", "DATABASE_URL"}


@pytest.mark.parametrize(
    ("upstream", "directive"),
    [
        ("", "return 503;"),
        ("wss://example.invalid/", "proxy_pass https://example.invalid/;"),
        ("https://example.invalid:7880", "proxy_pass https://example.invalid:7880/;"),
        ("ws://example.invalid", None),
        ("https://user@example.invalid", None),
        ("https://example.invalid/path", None),
        ("https://example.invalid?value=1", None),
        ("https://example.invalid; return 200", None),
        ("https://example.invalid\nhttps://other.invalid", None),
    ],
)
def test_web_proxy_render_offline(tmp_path, upstream, directive):
    # Run only template rendering, never nginx. Compose config can escape
    # dollars again for round-trip serialization.
    shell, flags, command = _config()["services"][WEB]["command"]
    assert (shell, flags) == ("/bin/sh", "-ec")
    render, start = command.replace("$$", "$").split("exec nginx")
    assert start.strip() == "-g 'daemon off;'"
    template = REPO_ROOT / "apps/vite-app/nginx.conf"
    (tmp_path / "template").write_bytes(template.read_bytes())
    render = render.replace("/etc/nginx/nginx.conf.template", "template").replace(
        "/etc/nginx/conf.d/default.conf", "rendered"
    )
    result = subprocess.run(
        [shell, flags, render],
        cwd=tmp_path,
        env={**_clean_env(), "LIVEKIT_UPSTREAM": upstream},
        capture_output=True,
        text=True,
        timeout=5,
    )
    target = tmp_path / "rendered"
    if directive is None:
        assert result.returncode != 0
        assert "Invalid LIVEKIT_UPSTREAM" in result.stderr
        assert upstream not in result.stderr
        assert not target.exists()
        return
    assert result.returncode == 0, result.stderr
    if not upstream:
        assert "disabled (503)" in result.stderr
    expected = template.read_text().replace(
        "proxy_pass ${LIVEKIT_UPSTREAM}/;", directive
    )
    assert directive in expected
    assert target.read_text() == expected
