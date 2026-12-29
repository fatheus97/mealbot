"""add learnedname

Food names a scan read and our table lacks, and what people say of a name it gave
(services/food_names.py; owner, 2026-12-29).

A new table only: no lock on any other, and the old backend never names it.

Revision ID: learned_names_01
Revises: provider_bill_01
Create Date: 2026-12-29
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "learned_names_01"
down_revision: Union[str, Sequence[str], None] = "provider_bill_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "learnedname",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("lang", sa.String(length=2), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("seen", sa.Integer(), server_default="0", nullable=False),
        sa.Column("good", sa.Integer(), server_default="0", nullable=False),
        sa.Column("bad", sa.Integer(), server_default="0", nullable=False),
        sa.Column("first_seen_on", sa.Date(), nullable=False),
        sa.Column("last_seen_on", sa.Date(), nullable=False),
        sa.Column("shelf", sa.String(length=100), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("lang", "name", name="uq_learnedname_lang_name"),
    )


def downgrade() -> None:
    op.drop_table("learnedname")
