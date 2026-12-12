"""Only new, explicitly opted-in sessions can be cancelled during startup."""

import sqlalchemy as sa

from alembic import op

revision: str = "session_startup_pending"
down_revision: str = "voice_presets_v1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "sessions",
        sa.Column(
            "startup_pending", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )


def downgrade() -> None:
    op.drop_column("sessions", "startup_pending")
