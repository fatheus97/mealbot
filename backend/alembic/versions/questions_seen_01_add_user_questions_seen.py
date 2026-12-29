"""add user.questions_seen: which version of the onboarding questions they had

So that questions added later can be put once to people who signed up before
them (owner, 2026-12-29). Whoever has already said what they like to eat has had
the first version. A server default, so no row is rewritten and the code running
during the deploy does not notice.

Revision ID: questions_seen_01
Revises: provider_bill_01
Create Date: 2026-12-29
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "questions_seen_01"
down_revision: str | Sequence[str] | None = "provider_bill_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("user", sa.Column("questions_seen", sa.Integer(), server_default="0", nullable=False))
    op.execute('UPDATE "user" SET questions_seen = 1 WHERE tastes IS NOT NULL')


def downgrade() -> None:
    op.drop_column("user", "questions_seen")
