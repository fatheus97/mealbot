"""add user.tastes: favourite breakfasts, lunches, dinners and cuisines

Nullable and without a default, so nothing is rewritten and the code running
during the deploy does not notice. See Tastes in app/models/plan_models.py.

Revision ID: user_tastes_01
Revises: google_reports_01
Create Date: 2026-12-28
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "user_tastes_01"
down_revision: str | Sequence[str] | None = "google_reports_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("user", sa.Column("tastes", postgresql.JSONB(astext_type=sa.Text()), nullable=True))


def downgrade() -> None:
    op.drop_column("user", "tastes")
