"""add stockitem.opened_on

The day a pack in the fridge was opened (docs/opened-packs.md). NULL is a closed
pack, which every stored row is taken for.

Nullable with no default, so the ADD COLUMN only changes the catalog. It still
needs an ACCESS EXCLUSIVE lock, which waits behind any open transaction that
read the table, so the migration gives up after 5 s instead (a timeout rolls
back; run it again). "user" is locked first, as fridge_units_01 does, for the
same deadlock reason.

Revision ID: opened_packs_01
Revises: household_people_02
Create Date: 2026-12-29
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "opened_packs_01"
down_revision: Union[str, Sequence[str], None] = "household_people_02"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", stockitem IN ACCESS EXCLUSIVE MODE')
    op.add_column("stockitem", sa.Column("opened_on", sa.Date(), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", stockitem IN ACCESS EXCLUSIVE MODE')
    op.drop_column("stockitem", "opened_on")
