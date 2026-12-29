"""add traces to what somebody must avoid

Those of a person's allergens of which even traces matter
(docs/who-we-cook-for.md, "How strict"), beside the allergens: for a member, for
somebody without an account, and for one plan.

A constant default, so the ADD COLUMN only changes the catalog, and the release
before this one can still insert its rows during the deploy. Locks and timeout as
in opened_packs_01.

Revision ID: traces_01
Revises: opened_packs_02
Create Date: 2026-12-29
"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "traces_01"
down_revision: Union[str, Sequence[str], None] = "opened_packs_02"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLES = ("dietaryprofile", "persondiet", "planhealth")
_LOCK = f'LOCK TABLE "user", {", ".join(_TABLES)} IN ACCESS EXCLUSIVE MODE'


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(_LOCK)
    for table in _TABLES:
        op.add_column(
            table,
            sa.Column("traces", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(_LOCK)
    for table in _TABLES:
        op.drop_column(table, "traces")
