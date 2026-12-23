"""add the ledger of Apple's charges

One row per transaction Apple signed (app.models.db_models.AppleTransaction).
Empty until somebody buys in the iPhone app.

Additive: the old backend does not know the table. The foreign key takes a short
lock on "user", so a request that holds it longer than 5 s stops the migration
and not the other way round.

Revision ID: apple_transactions_01
Revises: household_usage_01
Create Date: 2026-12-23
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "apple_transactions_01"
down_revision: Union[str, Sequence[str], None] = "household_usage_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "appletransaction",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("environment", sa.String(), nullable=False),
        sa.Column("transaction_id", sa.String(), nullable=False),
        sa.Column("original_transaction_id", sa.String(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("product_id", sa.String(), nullable=False),
        sa.Column("purchased_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("price_milliunits", sa.BigInteger(), nullable=True),
        sa.Column("currency", sa.String(), nullable=True),
        sa.Column("storefront", sa.String(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("signed_ms", sa.BigInteger(), nullable=False),
        sa.Column("signed_payload", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("environment", "transaction_id", name="uq_appletransaction_env_id"),
    )
    op.create_index(
        "ix_appletransaction_original_transaction_id",
        "appletransaction",
        ["original_transaction_id"],
    )
    op.create_index("ix_appletransaction_user_id", "appletransaction", ["user_id"])
    op.create_index("ix_appletransaction_purchased_at", "appletransaction", ["purchased_at"])


def downgrade() -> None:
    op.drop_table("appletransaction")
