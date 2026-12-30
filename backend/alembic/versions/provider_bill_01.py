"""add providerbill

What an AI provider billed for a month, typed in with
``python -m app.scripts.provider_bill``: the admin page shows it next to what
the app itself used (owner, 2026-12-29).

A new table only: no lock on any other, and the old backend never names it.

Revision ID: provider_bill_01
Revises: traces_01
Create Date: 2026-12-29
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "provider_bill_01"
down_revision: Union[str, Sequence[str], None] = "traces_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "providerbill",
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("czk", sa.Numeric(10, 2), nullable=False),
        sa.Column("read_on", sa.Date(), nullable=False),
        sa.PrimaryKeyConstraint("month", "provider"),
    )


def downgrade() -> None:
    op.drop_table("providerbill")
