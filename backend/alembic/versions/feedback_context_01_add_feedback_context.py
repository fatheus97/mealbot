"""add FeedbackReport.context_json

The feedback widget (owner, 2026-12-06) lets a reporter pick the element or
area a report is about. Where on the screen it was made (the picked element,
the nearest heading, viewport, language, app version, the last console errors)
is stored as one JSON text column, like triage_json: validated by
FeedbackContext on the way in and re-validated on every read.

Nullable, no default: every existing row reads as "no context".

Descriptive revision id, per the #272/#273 collision.

Revision ID: feedback_context_01
Revises: ad_attribution_01
Create Date: 2026-12-06
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "feedback_context_01"
down_revision: Union[str, Sequence[str], None] = "ad_attribution_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("feedbackreport", sa.Column("context_json", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("feedbackreport", "context_json")
