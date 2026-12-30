"""add rulecount

Daily totals of how often our own rules catch something in an answer of the AI.
A day, the name of a rule and a number, nothing about a request or a person.

A new table only: no lock on any other, and the old backend never names it.

Revision ID: rule_count_01
Revises: cost_items_01
Create Date: 2026-12-30
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "rule_count_01"
down_revision: str | Sequence[str] | None = "cost_items_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "rulecount",
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("rule", sa.String(length=30), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("day", "rule"),
    )


def downgrade() -> None:
    op.drop_table("rulecount")
