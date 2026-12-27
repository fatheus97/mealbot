"""drop user.is_demo and what the demo left behind

The demo is gone from the pages (#1031) and the server (#1032), which unmapped
the column one deploy ago (RETIRED_COLUMNS in app/models/db_models.py). So no
running backend selects it any more.

Demo accounts still in the table go first: without the column nobody could tell
them from real ones. Production had none on 2026-12-27, but a page cached before
#1031 could start one until #1032 went live. The "demo" step goes from the
anonymous daily counts too: nothing shows it.

The downgrade brings the column back, empty. The deleted rows stay deleted.

Revision ID: drop_is_demo_01
Revises: feedback_admin_comment_01
Create Date: 2026-12-27
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "drop_is_demo_01"
down_revision: Union[str, Sequence[str], None] = "feedback_admin_comment_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('DELETE FROM "user" WHERE is_demo')
    op.execute("DELETE FROM pagestepcount WHERE step = 'demo'")
    op.drop_index(op.f("ix_user_is_demo"), table_name="user")
    op.drop_column("user", "is_demo")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("user", sa.Column("is_demo", sa.Boolean(), server_default="false", nullable=False))
    op.create_index(op.f("ix_user_is_demo"), "user", ["is_demo"], unique=False)
