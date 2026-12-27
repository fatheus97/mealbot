"""add learnedfood: ingredient names a nightly job matched to a row of Ciqual

A new table, so nothing running reads it yet. See LearnedFood in
app/models/db_models.py and docs/nutrition-design.md.

Revision ID: learned_food_01
Revises: fridge_at_home_01
Create Date: 2026-12-27
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "learned_food_01"
down_revision: Union[str, Sequence[str], None] = "fridge_at_home_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "learnedfood",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("lang", sa.String(length=2), nullable=False),
        sa.Column("key", sa.String(length=200), nullable=False),
        sa.Column("english", sa.String(length=200), nullable=False),
        sa.Column("food", sa.String(length=60), nullable=True),
        sa.Column("other_food", sa.String(length=60), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("lang", "key", name="uq_learnedfood_lang_key"),
    )


def downgrade() -> None:
    op.drop_table("learnedfood")
