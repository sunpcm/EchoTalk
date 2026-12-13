"""Inspect legacy defaults and rollback without importing or invoking a migration."""

import ast
from pathlib import Path

from models.user import UserSettings

REVISION = "voice_presets_v1"
MIGRATION = (
    Path(__file__).resolve().parents[1] / "alembic" / "versions" / f"{REVISION}.py"
)
FIELDS = {
    "voice_revision",
    "voice_preset",
    "encrypted_platform_key",
    "platform_key_version",
    "platform_is_valid",
}
CONSTRAINTS = {"ck_user_settings_voice_preset", "ck_user_settings_voice_revision"}


def operations(name):
    tree = ast.parse(MIGRATION.read_text(encoding="utf-8"))
    revisions = {
        node.target.id: ast.literal_eval(node.value)
        for node in tree.body
        if isinstance(node, ast.AnnAssign)
    }
    assert revisions == {"revision": REVISION, "down_revision": "b2_ledger_hardening"}
    function = next(
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == name
    )
    assert all(
        isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
        for node in function.body
    )
    return [node.value for node in function.body]


def test_upgrade_preserves_legacy_rows_and_keeps_platform_unconfigured():
    columns = {}
    checks = {}
    upgrade = operations("upgrade")
    for op in upgrade:
        if ast.unparse(op.func) == "op.create_check_constraint":
            name, table, sql = map(ast.literal_eval, op.args)
            assert table == "user_settings"
            checks[name] = sql
            continue
        assert ast.unparse(op.func) == "op.add_column"
        assert ast.literal_eval(op.args[0]) == "user_settings"
        column = op.args[1]
        name = ast.literal_eval(column.args[0])
        columns[name] = {kw.arg: ast.unparse(kw.value) for kw in column.keywords}
        if name == "voice_revision":
            assert ast.unparse(column.args[1]) == "sa.Integer()"
    assert len(upgrade) == len(FIELDS) + len(CONSTRAINTS)
    assert checks.keys() == CONSTRAINTS and columns.keys() == FIELDS
    assert checks["ck_user_settings_voice_revision"] == "voice_revision >= 0"
    assert columns["voice_revision"] == {"nullable": "False", "server_default": "'0'"}
    assert UserSettings.voice_revision.default.arg == 0
    assert columns["voice_preset"] == {
        "nullable": "False",
        "server_default": "'custom'",
    }
    assert columns["platform_is_valid"] == {
        "nullable": "False",
        "server_default": "sa.false()",
    }
    assert not columns["encrypted_platform_key"] and not columns["platform_key_version"]
    assert checks == {
        c.name: str(c.sqltext)
        for c in UserSettings.__table__.constraints
        if c.name in CONSTRAINTS
    }
    assert UserSettings.voice_preset.default.arg == "custom"
    assert UserSettings.platform_is_valid.default.arg is False


def test_downgrade_disables_only_platform_rows_before_removing_platform_columns():
    update, *removed = operations("downgrade")
    assert ast.unparse(update.func) == "op.execute"
    sql = " ".join(ast.literal_eval(update.args[0]).split())
    assert sql == (
        "UPDATE user_settings SET is_custom_verified = false, "
        "stt_is_valid = false, llm_is_valid = false, tts_is_valid = false "
        "WHERE voice_preset <> 'custom'"
    )
    checks = set()
    columns = set()
    for op in removed:
        if ast.unparse(op.func) == "op.drop_constraint":
            name, table = map(ast.literal_eval, op.args)
            checks.add(name)
        else:
            assert ast.unparse(op.func) == "op.drop_column"
            table, name = map(ast.literal_eval, op.args)
            if name == "voice_revision":
                assert "ck_user_settings_voice_revision" in checks
            else:
                assert "ck_user_settings_voice_preset" in checks
            columns.add(name)
        assert table == "user_settings"
    assert len(removed) == len(FIELDS) + len(CONSTRAINTS)
    assert columns == FIELDS and checks == CONSTRAINTS
