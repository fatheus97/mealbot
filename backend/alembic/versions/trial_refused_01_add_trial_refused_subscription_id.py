"""add User.trial_refused_subscription_id

Gate B of the trial-abuse guard used to end a reused card's trial at once
(trial_end=now), which billed a customer whom Checkout had just told nothing
was due today. It now cancels that subscription without any invoice and
records which one here, so the app can say why there is no trial, a late
"trialing" webhook can't revive it, and the notice email goes out once.

Nullable, no default: every existing row reads as "no trial refused".

Descriptive revision id, per the #272/#273 collision.

Revision ID: trial_refused_01
Revises: feedback_context_01
Create Date: 2026-12-16
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "trial_refused_01"
down_revision: Union[str, Sequence[str], None] = "feedback_context_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "user", sa.Column("trial_refused_subscription_id", sa.String(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("user", "trial_refused_subscription_id")
