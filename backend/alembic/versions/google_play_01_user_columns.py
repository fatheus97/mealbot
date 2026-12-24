"""add the Google Play subscription columns to user

An Android app subscription is the third source of entitlement
(app.services.google_play_service). Its state sits on "user" like Stripe's and
Apple's, because is_entitled reads nothing else.

google_account_token is the id the app gives Google with a purchase, one random
UUID per account. Its volatile default makes ADD COLUMN rewrite the table so that
every existing row gets its own; "user" is a small table. It also covers the rows
the old backend inserts during the deploy, which does not know these columns.
Everything else is empty until somebody buys in the app.

Additive: the old backend neither selects these columns nor names them in an
INSERT.

Revision ID: google_play_01
Revises: apple_transactions_01
Create Date: 2026-12-23
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "google_play_01"
down_revision: Union[str, Sequence[str], None] = "apple_transactions_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_COLUMNS = (
    "google_account_token",
    "google_purchase_token",
    "google_base_plan_id",
    "google_is_test",
    "google_status",
    "google_expires_at",
    "google_auto_renew",
    "google_asked_ms",
)


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column(
        "user",
        sa.Column(
            "google_account_token",
            sa.Uuid(),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
    )
    op.add_column("user", sa.Column("google_purchase_token", sa.String(), nullable=True))
    op.add_column("user", sa.Column("google_base_plan_id", sa.String(), nullable=True))
    op.add_column(
        "user",
        sa.Column("google_is_test", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column("user", sa.Column("google_status", sa.String(), nullable=True))
    op.add_column(
        "user", sa.Column("google_expires_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "user",
        sa.Column(
            "google_auto_renew", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    op.add_column("user", sa.Column("google_asked_ms", sa.BigInteger(), nullable=True))
    op.create_unique_constraint("user_google_account_token_key", "user", ["google_account_token"])
    op.create_unique_constraint(
        "user_google_purchase_token_key", "user", ["google_purchase_token"]
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # The unique constraints go with their columns.
    for column in reversed(_COLUMNS):
        op.drop_column("user", column)
