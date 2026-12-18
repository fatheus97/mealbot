"""add stockitem.unit and stockitem.piece_grams

Fridge units (B2, ledger Q85 A): the unit an item is shown and typed in, g, ml
or ks (pieces), and for ks the grams of one piece. quantity_grams stays the
stored amount and every calculation keeps reading it, so these two are display
only. Existing rows become "g", which is what they show today.

unit is NOT NULL with a constant server default and piece_grams is nullable with
none, so each ADD COLUMN only changes the catalog (Postgres 11 and later stores
the default instead of rewriting the table). Each still needs an ACCESS
EXCLUSIVE lock, which waits behind any open transaction that read the table, so
the migration gives up after 5 s instead (a timeout rolls back; run it again).
"user" is locked first, as date_kind_01 does, for the same deadlock reason.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: fridge_units_01
Revises: trial_refused_01
Create Date: 2026-12-18
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "fridge_units_01"
down_revision: Union[str, Sequence[str], None] = "trial_refused_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", stockitem IN ACCESS EXCLUSIVE MODE')
    op.add_column(
        "stockitem", sa.Column("unit", sa.String(), nullable=False, server_default="g")
    )
    op.add_column("stockitem", sa.Column("piece_grams", sa.Float(), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", stockitem IN ACCESS EXCLUSIVE MODE')
    op.drop_column("stockitem", "piece_grams")
    op.drop_column("stockitem", "unit")
