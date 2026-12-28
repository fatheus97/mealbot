"""planhealth.subject_person_id: which saved person without an account a plan's
row is about (docs/who-we-cook-for.md, "Data")

A plain number without a foreign key on purpose, see PlanHealth. Every row there
is keeps NULL: nobody without an account has eaten a plan yet.

Revision ID: household_people_02
Revises: household_people_01
Create Date: 2026-12-28
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "household_people_02"
down_revision: str | Sequence[str] | None = "household_people_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.add_column("planhealth", sa.Column("subject_person_id", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_column("planhealth", "subject_person_id")
