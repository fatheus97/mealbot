"""add the ledger of Google Play's charges

One row per order (app.models.db_models.GoogleOrder). Empty until somebody buys
in the Android app.

Additive: the old backend does not know the table. The foreign key takes a short
lock on "user", so a request that holds it longer than 5 s stops the migration
and not the other way round.

Revision ID: google_orders_01
Revises: google_play_01
Create Date: 2026-12-23
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "google_orders_01"
down_revision: Union[str, Sequence[str], None] = "google_play_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "googleorder",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("order_id", sa.String(), nullable=False),
        sa.Column("purchase_token", sa.String(), nullable=True),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("is_test", sa.Boolean(), nullable=False),
        sa.Column("base_plan_id", sa.String(), nullable=True),
        sa.Column("charged_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("total_milliunits", sa.BigInteger(), nullable=False),
        sa.Column("tax_milliunits", sa.BigInteger(), nullable=True),
        sa.Column("currency", sa.String(), nullable=True),
        sa.Column("country", sa.String(), nullable=True),
        sa.Column("state", sa.String(), nullable=False),
        sa.Column("refunded_milliunits", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("refunded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("asked_ms", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("order_id"),
    )
    op.create_index("ix_googleorder_user_id", "googleorder", ["user_id"])
    op.create_index("ix_googleorder_charged_at", "googleorder", ["charged_at"])


def downgrade() -> None:
    op.drop_table("googleorder")
