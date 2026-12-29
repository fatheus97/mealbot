"""add mealentry.rest_portions and rest_until: what was left of a cooked meal

Marked by whoever cooked (owner, 2026-12-29), so the app can say what is in the
fridge and until when. Both NULL on every existing row, no default: nothing is
rewritten and the code running during the deploy does not notice.

Revision ID: rests_01
Revises: questions_seen_01
Create Date: 2026-12-29
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "rests_01"
down_revision: str | Sequence[str] | None = "questions_seen_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("mealentry", sa.Column("rest_portions", sa.Integer(), nullable=True))
    op.add_column("mealentry", sa.Column("rest_until", sa.Date(), nullable=True))


def downgrade() -> None:
    op.drop_column("mealentry", "rest_until")
    op.drop_column("mealentry", "rest_portions")
