"""drop mealplan.shopping_ticked

Step 2 of retiring the per-plan shopping ticks. #790 unmapped the column and is
deployed, so no running backend selects it and this drop cannot 500 one during
the deploy. The household's shared list holds the ticks since shared_shopping_01,
and a draft's own list has none.

The old ticks go with the column. Nothing has read them since #790, and
shared_shopping_01 says why they could not be carried over. downgrade() brings
the column back empty.

Both locks are taken up front, "user" first, as in shopping_ticks_01: every
request reads "user" first and mealplan after.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: drop_shopping_ticked_01
Revises: shared_shopping_01
Create Date: 2026-12-19
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "drop_shopping_ticked_01"
down_revision: Union[str, Sequence[str], None] = "shared_shopping_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", mealplan IN ACCESS EXCLUSIVE MODE')
    op.drop_column("mealplan", "shopping_ticked")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", mealplan IN ACCESS EXCLUSIVE MODE')
    op.add_column(
        "mealplan",
        sa.Column(
            "shopping_ticked", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")
        ),
    )
