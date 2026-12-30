"""add stockitem.pack_grams

Grams of one pack of a fridge row (docs/opened-packs.md): a scan of 2 x 100 g
stores 200 g with 100 here. NULL is not known, which every stored row is.

Nullable with no default, so the ADD COLUMN only changes the catalog. Locks and
timeout as in opened_packs_01.

Revision ID: opened_packs_02
Revises: opened_packs_01
Create Date: 2026-12-29
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "opened_packs_02"
down_revision: Union[str, Sequence[str], None] = "opened_packs_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", stockitem IN ACCESS EXCLUSIVE MODE')
    op.add_column("stockitem", sa.Column("pack_grams", sa.Float(), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", stockitem IN ACCESS EXCLUSIVE MODE')
    op.drop_column("stockitem", "pack_grams")
