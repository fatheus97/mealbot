"""add pagestepcount

Daily totals of the steps on our own pages (owner, Q88): a landing page opened,
registration opened and sent, the demo started. One row per Prague day, step,
page language and link tags. Nothing per visit, so nothing to clean up.

A new table only: no lock on any other, and the old backend never names it.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: page_step_count_01
Revises: plan_unconfirmed_by_01
Create Date: 2026-12-19
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "page_step_count_01"
down_revision: Union[str, Sequence[str], None] = "plan_unconfirmed_by_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "pagestepcount",
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("step", sa.String(length=20), nullable=False),
        sa.Column("locale", sa.String(length=2), nullable=False),
        sa.Column("utm_source", sa.String(length=64), nullable=False),
        sa.Column("utm_campaign", sa.String(length=64), nullable=False),
        sa.Column("utm_content", sa.String(length=64), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint(
            "day", "step", "locale", "utm_source", "utm_campaign", "utm_content"
        ),
    )


def downgrade() -> None:
    op.drop_table("pagestepcount")
