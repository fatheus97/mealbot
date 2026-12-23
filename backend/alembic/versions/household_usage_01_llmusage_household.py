"""llmusage.household_id

One subscription covers a household (docs/household-design.md, Phase 2), so its
AI allowance is the household's too. Each usage row keeps the household it was
spent in, because summing the current members' rows would let a household reset
its allowance by swapping a member.

* ``household_id``: ON DELETE CASCADE, backfilled from the user's household.
  Nullable: a joiner's earlier rows belong to no household any more.
* ``user_id`` becomes nullable, ON DELETE SET NULL (it was CASCADE), so deleting
  a member's account does not hand their spend back. A person alone still takes
  their rows along: the trigger deletes the household, and that takes the rows.
* An index for the sum behind the allowance: household and time.

Rows the old backend writes during the deploy have no household. The allowance
of whoever pays counts their own rows by user as well, so nothing is lost there.

Revision ID: household_usage_01
Revises: apple_subscription_01
Create Date: 2026-12-23
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "household_usage_01"
down_revision: Union[str, Sequence[str], None] = "apple_subscription_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _lock() -> None:
    # "user" first, as every request reads it first (household_02).
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute('LOCK TABLE "user", household, llmusage IN ACCESS EXCLUSIVE MODE')


def upgrade() -> None:
    _lock()
    op.add_column("llmusage", sa.Column("household_id", sa.Integer(), nullable=True))
    op.execute(
        'UPDATE llmusage SET household_id = u.household_id FROM "user" u '
        "WHERE u.id = llmusage.user_id"
    )
    op.create_foreign_key(
        "llmusage_household_id_fkey", "llmusage", "household",
        ["household_id"], ["id"], ondelete="CASCADE",
    )
    op.create_index("ix_llmusage_household_created", "llmusage", ["household_id", "created_at"])
    op.alter_column("llmusage", "user_id", nullable=True)
    op.drop_constraint("llmusage_user_id_fkey", "llmusage", type_="foreignkey")
    op.create_foreign_key(
        "llmusage_user_id_fkey", "llmusage", "user", ["user_id"], ["id"], ondelete="SET NULL"
    )


def downgrade() -> None:
    _lock()
    # Whose they were is gone, and the old schema has no place for them.
    op.execute("DELETE FROM llmusage WHERE user_id IS NULL")
    op.drop_constraint("llmusage_user_id_fkey", "llmusage", type_="foreignkey")
    op.create_foreign_key(
        "llmusage_user_id_fkey", "llmusage", "user", ["user_id"], ["id"], ondelete="CASCADE"
    )
    op.alter_column("llmusage", "user_id", nullable=False)
    op.drop_index("ix_llmusage_household_created", table_name="llmusage")
    op.drop_constraint("llmusage_household_id_fkey", "llmusage", type_="foreignkey")
    op.drop_column("llmusage", "household_id")
