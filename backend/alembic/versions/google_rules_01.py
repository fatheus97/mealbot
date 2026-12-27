"""who sold each Google Play charge and who pays its VAT

New columns on googleorder, which is empty until somebody buys in the Android app,
and the table of rules they are filled from.

The first rules cover the EU only. Until 28 February 2027 Google sells there; from
1 March 2027 the developer does. That Google keeps paying the VAT after that day is
an assumption: Google has not said so. To be checked in March 2027.

Additive: the old backend knows neither the columns nor the table.

Revision ID: google_rules_01
Revises: fridge_at_home_01
Create Date: 2026-12-27
"""
from collections.abc import Sequence
from datetime import date
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "google_rules_01"
down_revision: Union[str, Sequence[str], None] = "fridge_at_home_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

EU = (
    "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE"
).split()
RULES = [
    {"country": country, "valid_from": since, "seller": seller, "vat_payer": "google"}
    for country in EU
    for since, seller in ((date(2026, 1, 1), "google"), (date(2027, 3, 1), "developer"))
]


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    for column in (
        sa.Column("account_token", sa.Uuid(), nullable=True),
        sa.Column("product_id", sa.String(), nullable=True),
        sa.Column("offer_id", sa.String(), nullable=True),
        sa.Column("paid_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revenue_milliunits", sa.BigInteger(), nullable=True),
        sa.Column("seller", sa.String(), nullable=True),
        sa.Column("vat_payer", sa.String(), nullable=True),
        sa.Column("last_event_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("answer", sa.Text(), nullable=True),
    ):
        op.add_column("googleorder", column)
    rules = op.create_table(
        "googlecountryrule",
        sa.Column("country", sa.String(), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=False),
        sa.Column("seller", sa.String(), nullable=False),
        sa.Column("vat_payer", sa.String(), nullable=False),
        sa.CheckConstraint(
            "seller IN ('google', 'developer')", name="ck_googlecountryrule_seller"
        ),
        sa.CheckConstraint(
            "vat_payer IN ('google', 'developer')", name="ck_googlecountryrule_vat_payer"
        ),
        sa.PrimaryKeyConstraint("country", "valid_from"),
    )
    op.bulk_insert(rules, RULES)


def downgrade() -> None:
    op.drop_table("googlecountryrule")
    for column in (
        "answer", "last_event_at", "vat_payer", "seller", "revenue_milliunits",
        "paid_until", "offer_id", "product_id", "account_token",
    ):
        op.drop_column("googleorder", column)
