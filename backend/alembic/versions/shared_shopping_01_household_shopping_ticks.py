"""add household.shopping_ticks

One shopping list for every plan (Q86): the household's list is computed on
every read from the meals still to cook, and its ticks live on the household,
as a JSONB object keyed by app.utils.shopping_item_key.

Nothing is carried over from mealplan.shopping_ticked (B3, #770, live since
the morning of the same day). Those ticks name a line of ONE plan's list, with
no amount; the shared line sums every plan's meals against today's fridge, so
an old tick cannot say how much of it was bought, and trusting it would hide an
amount nobody bought. Every household starts with nothing ticked. The old
column stays: a draft's own list still keeps its ticks there.

NOT NULL with a constant server default, so the ADD COLUMN only changes the
catalog, and the BEFORE INSERT trigger that creates a household naming only
created_at keeps working. Both locks are taken up front, "user" first, as
restock_01 does: every request reads "user" first and household after.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: shared_shopping_01
Revises: shopping_ticks_01
Create Date: 2026-12-18
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "shared_shopping_01"
down_revision: Union[str, Sequence[str], None] = "shopping_ticks_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", household IN ACCESS EXCLUSIVE MODE')
    op.add_column(
        "household",
        sa.Column(
            "shopping_ticks", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")
        ),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", household IN ACCESS EXCLUSIVE MODE')
    op.drop_column("household", "shopping_ticks")
