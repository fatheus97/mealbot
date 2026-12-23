"""add feedbackreport.ai_consent

Whether the person who sent the report let Claude (Anthropic) read it and
Anthropic train on it. A report without it is never filed to the tickets repo.
Every report from before the question existed gets false: nobody was asked.

Additive, with a server default: the old backend's INSERTs during the deploy do
not name the column.

Revision ID: feedback_ai_consent_01
Revises: apple_transactions_01
Create Date: 2026-12-23
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "feedback_ai_consent_01"
down_revision: Union[str, Sequence[str], None] = "apple_transactions_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "feedbackreport",
        sa.Column("ai_consent", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("feedbackreport", "ai_consent")
