"""add the Apple subscription columns to user

An iPhone app subscription is the second source of entitlement
(app.services.apple_service). Its state sits on "user" like the Stripe mirror
does, because is_entitled reads nothing else.

apple_app_account_token is the id the app gives Apple with a purchase, one random
UUID per account. Its volatile default makes ADD COLUMN rewrite the table so that
every existing row gets its own; "user" is a small table. It also covers the rows
the old backend inserts during the deploy, which does not know these columns.
Everything else is empty until somebody buys in the app.

Additive: the old backend neither selects these columns nor names them in an
INSERT.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: apple_subscription_01
Revises: page_step_count_01
Create Date: 2026-12-19
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "apple_subscription_01"
down_revision: Union[str, Sequence[str], None] = "page_step_count_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_COLUMNS = (
    "apple_app_account_token",
    "apple_original_transaction_id",
    "apple_product_id",
    "apple_environment",
    "apple_status",
    "apple_expires_at",
    "apple_auto_renew",
    "apple_signed_ms",
)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "user",
        sa.Column(
            "apple_app_account_token",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
    )
    op.add_column("user", sa.Column("apple_original_transaction_id", sa.String(), nullable=True))
    op.add_column("user", sa.Column("apple_product_id", sa.String(), nullable=True))
    op.add_column("user", sa.Column("apple_environment", sa.String(), nullable=True))
    op.add_column("user", sa.Column("apple_status", sa.String(), nullable=True))
    op.add_column(
        "user", sa.Column("apple_expires_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "user",
        sa.Column(
            "apple_auto_renew", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    op.add_column("user", sa.Column("apple_signed_ms", sa.BigInteger(), nullable=True))
    op.create_unique_constraint(
        "user_apple_app_account_token_key", "user", ["apple_app_account_token"]
    )
    op.create_unique_constraint(
        "user_apple_original_transaction_id_key", "user", ["apple_original_transaction_id"]
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # The unique constraints go with their columns.
    for column in reversed(_COLUMNS):
        op.drop_column("user", column)
