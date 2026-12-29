"""householdperson and persondiet: the people a household cooks for who have no
account, and what they must avoid (docs/who-we-cook-for.md, "Data")

Two new tables, nothing existing is touched. What they must avoid is a table of
its own because it is health data that goes with the consent, or the account, of
whoever entered it, while the person stays.

Revision ID: household_people_01
Revises: user_tastes_01
Create Date: 2026-12-28
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "household_people_01"
down_revision: str | Sequence[str] | None = "user_tastes_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The foreign keys lock "user" and "household" for a moment: fail fast
    # rather than queue every login behind a slow transaction.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.create_table(
        "householdperson",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("household_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=30), nullable=False),
        sa.Column("born", sa.Date(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["household_id"], ["household.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_householdperson_household_id", "householdperson", ["household_id"])
    op.create_table(
        "persondiet",
        sa.Column("person_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("entered_by_user_id", sa.Integer(), nullable=False),
        sa.Column("vouched_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("diet_types", postgresql.JSONB(), nullable=False),
        sa.Column("allergens", postgresql.JSONB(), nullable=False),
        sa.Column("avoid_ingredients", postgresql.JSONB(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["person_id"], ["householdperson.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["entered_by_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("person_id"),
    )
    op.create_index("ix_persondiet_entered_by_user_id", "persondiet", ["entered_by_user_id"])


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.drop_table("persondiet")
    op.drop_table("householdperson")
