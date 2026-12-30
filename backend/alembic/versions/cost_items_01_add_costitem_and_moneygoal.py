"""add costitem and moneygoal

What we pay for apart from the AI, and the month we want to be in profit by: the
admin's Costs tab (owner, 2026-12-30).

New tables only: no lock on any other, and the old backend never names them.

Revision ID: cost_items_01
Revises: rests_01
Create Date: 2026-12-30
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "cost_items_01"
down_revision: Union[str, Sequence[str], None] = "rests_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "costitem",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("category", sa.String(length=20), nullable=False),
        sa.Column("every", sa.String(length=10), nullable=False),
        sa.Column("czk", sa.Numeric(10, 2), nullable=False),
        sa.Column("starts", sa.Date(), nullable=False),
        sa.Column("ends", sa.Date(), nullable=True),
        sa.Column("note", sa.String(length=200), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "moneygoal",
        sa.Column("id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("in_profit_by", sa.Date(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    op.drop_table("moneygoal")
    op.drop_table("costitem")
