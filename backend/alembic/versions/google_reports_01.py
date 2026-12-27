"""Google Play's monthly earnings reports, their lines and the payouts

Three new tables, so the old backend is not touched. See GoogleReport in
app/models/db_models.py.

Revision ID: google_reports_01
Revises: learned_food_01
Create Date: 2026-12-27
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "google_reports_01"
down_revision: Union[str, Sequence[str], None] = "learned_food_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "googlereport",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("month", sa.Date(), nullable=False, index=True),
        sa.Column("sha256", sa.String(), nullable=False, unique=True),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("imported_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "googlereportline",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "report_id", sa.Integer(), sa.ForeignKey("googlereport.id"), nullable=False, index=True
        ),
        sa.Column("order_id", sa.String(), nullable=True, index=True),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("sold_on", sa.Date(), nullable=False),
        sa.Column("country", sa.String(), nullable=True),
        sa.Column("currency", sa.String(), nullable=False),
        sa.Column("amount", sa.Numeric(), nullable=False),
        sa.Column("fee_percent", sa.Numeric(), nullable=True),
        sa.Column("czk_rate", sa.Numeric(), nullable=True),
        sa.Column("rate_day", sa.Date(), nullable=True),
        sa.Column("row", sa.Text(), nullable=False),
    )
    op.create_table(
        "googlepayout",
        sa.Column("month", sa.Date(), primary_key=True),
        sa.Column("paid_on", sa.Date(), primary_key=True),
        sa.Column("currency", sa.String(), primary_key=True),
        sa.Column("amount", sa.Numeric(), nullable=False),
        sa.Column("payer", sa.String(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("googlepayout")
    op.drop_table("googlereportline")
    op.drop_table("googlereport")
