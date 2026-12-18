"""add mealplan.shopping_ticked

Saved shopping ticks (B3): the ticked lines of a plan's shopping list, as a
JSONB list of app.utils.shopping_item_key keys. Existing plans start with
nothing ticked, which is what they show today (ticks were never saved).

NOT NULL with a constant server default, so the ADD COLUMN only changes the
catalog (Postgres 11 and later stores the default instead of rewriting the
table). It still needs an ACCESS EXCLUSIVE lock, which waits behind any open
transaction that read the table, so the migration gives up after 5 s instead
(a timeout rolls back; run it again). "user" is locked first, as date_kind_01
and fridge_units_01 do, for the same deadlock reason.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: shopping_ticks_01
Revises: fridge_units_01
Create Date: 2026-12-18
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "shopping_ticks_01"
down_revision: Union[str, Sequence[str], None] = "fridge_units_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", mealplan IN ACCESS EXCLUSIVE MODE')
    op.add_column(
        "mealplan",
        sa.Column(
            "shopping_ticked", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")
        ),
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", mealplan IN ACCESS EXCLUSIVE MODE')
    op.drop_column("mealplan", "shopping_ticked")
