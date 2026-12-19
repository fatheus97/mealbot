"""add mealplan.unconfirmed_by_user_id

Who last un-confirmed a plan. They did it to change the plan, so while it is a
draft they hold it along with its creator (app.services.kitchen.visible_to).
Until now it became the creator's draft alone: the member who had just
un-confirmed it got a 404 for it half a minute later.

NULL for every plan there is. A draft un-confirmed before this stays with its
creator, because nothing recorded who did it.

SET NULL like created_by_user_id, so deleting an account leaves the shared plan
in place, and indexed like every foreign key to "user", so that delete does not
scan the table.

Additive and nullable: during the deploy the old backend neither selects the
column nor names it in an INSERT. Both locks are taken up front, "user" first,
as in shopping_ticks_01: every request reads "user" first and mealplan after.

Descriptive revision id (not the rolling-hex sequence) to avoid the parallel-PR
id collision that bit #272 vs #273.

Revision ID: plan_unconfirmed_by_01
Revises: drop_shopping_ticked_01
Create Date: 2026-12-19
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "plan_unconfirmed_by_01"
down_revision: Union[str, Sequence[str], None] = "drop_shopping_ticked_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", mealplan IN ACCESS EXCLUSIVE MODE')
    op.add_column("mealplan", sa.Column("unconfirmed_by_user_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "mealplan_unconfirmed_by_user_id_fkey",
        "mealplan",
        "user",
        ["unconfirmed_by_user_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_mealplan_unconfirmed_by_user_id", "mealplan", ["unconfirmed_by_user_id"]
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", mealplan IN ACCESS EXCLUSIVE MODE')
    # Its index and foreign key go with it.
    op.drop_column("mealplan", "unconfirmed_by_user_id")
