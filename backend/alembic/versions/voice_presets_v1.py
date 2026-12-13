"""Store a single voice platform credential separately from the custom roles."""

import sqlalchemy as sa

from alembic import op

revision: str = "voice_presets_v1"
down_revision: str = "b2_ledger_hardening"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user_settings",
        sa.Column("voice_revision", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_check_constraint(
        "ck_user_settings_voice_revision", "user_settings", "voice_revision >= 0"
    )
    op.add_column(
        "user_settings",
        sa.Column(
            "voice_preset", sa.String(20), nullable=False, server_default="custom"
        ),
    )
    op.add_column("user_settings", sa.Column("encrypted_platform_key", sa.Text()))
    op.add_column("user_settings", sa.Column("platform_key_version", sa.String(100)))
    op.add_column(
        "user_settings",
        sa.Column(
            "platform_is_valid", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    op.create_check_constraint(
        "ck_user_settings_voice_preset",
        "user_settings",
        "(voice_preset = 'custom' AND encrypted_platform_key IS NULL"
        " AND platform_key_version IS NULL AND NOT platform_is_valid)"
        " OR (voice_preset IN ('siliconflow', 'openrouter')"
        " AND encrypted_platform_key IS NOT NULL AND encrypted_platform_key <> ''"
        " AND platform_key_version IS NOT NULL AND platform_key_version <> '')",
    )


def downgrade() -> None:
    # The old API recomputes the aggregate even on a theme-only PUT.
    # Keep the ciphertext but require revalidation of every retained role.
    op.execute(
        "UPDATE user_settings SET is_custom_verified = false, "
        "stt_is_valid = false, llm_is_valid = false, tts_is_valid = false "
        "WHERE voice_preset <> 'custom'"
    )
    op.drop_constraint("ck_user_settings_voice_preset", "user_settings", type_="check")
    op.drop_column("user_settings", "platform_is_valid")
    op.drop_column("user_settings", "platform_key_version")
    op.drop_column("user_settings", "encrypted_platform_key")
    op.drop_column("user_settings", "voice_preset")
    op.drop_constraint(
        "ck_user_settings_voice_revision", "user_settings", type_="check"
    )
    op.drop_column("user_settings", "voice_revision")
