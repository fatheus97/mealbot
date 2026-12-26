"""add feedbackreport.admin_comment

What the admin typed next to Accept; it goes to the top of the ticket.

Additive and nullable: the old backend's INSERTs during the deploy do not name
the column.

Revision ID: feedback_admin_comment_01
Revises: feedback_ai_consent_01
Create Date: 2026-12-25
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "feedback_admin_comment_01"
down_revision: Union[str, Sequence[str], None] = "feedback_ai_consent_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("feedbackreport", sa.Column("admin_comment", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("feedbackreport", "admin_comment")
