"""put the food planned for uncooked meals back into the fridge

Confirming a plan used to take its food out of the fridge and keep it on each
meal (mealentry.consumed_snapshot_json) until the meal was cooked. The fridge is
now what is at home: a meal still to cook only has a claim on it
(app/services/planned_food.py), and cooking takes the food.

So for every uncooked meal of a confirmed, unfinished plan, what it kept goes
back as fridge rows and its list is emptied. "[]", not NULL: the version before
this one reads NULL as "rebuild it from the recipe". It also works on this data
as it is, since its cook takes from the fridge whatever a meal lacks, so the
downgrade has nothing to do. One case is not covered: a plan finished before
this, reopened after it and finished again on the version before gives its food
back a second time.

A shopping line ticked before this shows unticked once when another meal had
already taken that food: its tick names only the meals that lacked it
(services/shopping.py, _covers). Nothing to buy is hidden, and no household had
a tick stored on the day this was written.

fridge_version goes up with the rows: a fridge screen left open across the
deploy would otherwise save its old list over them. fridge_written_at does not,
since nobody checked the fridge.

Revision ID: fridge_at_home_01
Revises: drop_is_demo_01
Create Date: 2026-12-27
"""
import json
import logging
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = "fridge_at_home_01"
down_revision: Union[str, Sequence[str], None] = "drop_is_demo_01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

logger = logging.getLogger("alembic.runtime.migration")

_HOLDING = """
    FROM mealentry e JOIN mealplan p ON p.id = e.meal_plan_id
    WHERE p.kind = 'planned' AND p.confirmed_at IS NOT NULL AND p.finished_at IS NULL
      AND e.cooked_at IS NULL AND e.leftover_of_day_index IS NULL
      AND e.consumed_snapshot_json IS NOT NULL AND e.consumed_snapshot_json <> '[]'
"""

# The row the app's own merge would add to, but only of the same date kind:
# which of two kinds wins is the app's rule, and two rows are fine.
_ADD = sa.text("""
    UPDATE stockitem SET quantity_grams = quantity_grams + :grams, need_to_use = need_to_use OR :soon
    WHERE id = (
        SELECT id FROM stockitem
        WHERE household_id = :household AND lower(btrim(name)) = lower(btrim(CAST(:name AS varchar)))
          AND expiration_date IS NOT DISTINCT FROM CAST(:on AS date)
          AND date_kind IS NOT DISTINCT FROM CAST(:kind AS varchar)
        ORDER BY id LIMIT 1
    )
""")
_NEW = sa.text("""
    INSERT INTO stockitem
        (household_id, name, quantity_grams, need_to_use, expiration_date, date_kind, unit, piece_grams)
    VALUES (:household, :name, :grams, :soon, CAST(:on AS date), :kind, :unit, :piece)
""")


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    bind = op.get_bind()
    households = bind.execute(
        sa.text(f"SELECT DISTINCT p.household_id {_HOLDING} ORDER BY 1")
    ).scalars().all()
    for household in households:
        # The app's kitchen lock (fridge_service.lock_kitchen): the old backend
        # still serves while this runs. Taken before the meals are read.
        bind.execute(
            sa.text("SELECT pg_advisory_xact_lock(CAST(:ns AS integer), CAST(:key AS integer))"),
            {"ns": 0x4B544348, "key": household},
        )
        meals = bind.execute(
            sa.text(f"SELECT e.id, e.consumed_snapshot_json {_HOLDING} AND p.household_id = :h ORDER BY e.id"),
            {"h": household},
        ).all()
        for meal_id, stored in meals:
            try:
                batches = [
                    {
                        "household": household,
                        "name": str(b["name"]),
                        "grams": float(b["quantity_grams"]),
                        "soon": bool(b.get("need_to_use", False)),
                        "on": b.get("expiration_date"),
                        "kind": b.get("date_kind") if b.get("expiration_date") else None,
                        "unit": b.get("unit") or "g",
                        "piece": b.get("piece_grams"),
                    }
                    for b in json.loads(stored)
                ]
            except (ValueError, KeyError, TypeError, AttributeError):
                logger.warning("Meal entry %s has an unreadable list of its food; left as it is", meal_id)
                continue
            for batch in batches:
                if batch["grams"] <= 0:
                    continue
                if bind.execute(_ADD, batch).rowcount == 0:
                    bind.execute(_NEW, batch)
            bind.execute(
                sa.text("UPDATE mealentry SET consumed_snapshot_json = '[]' WHERE id = :id"), {"id": meal_id}
            )
        bind.execute(
            sa.text("UPDATE household SET fridge_version = fridge_version + 1 WHERE id = :h"), {"h": household}
        )


def downgrade() -> None:
    """Nothing to undo: see the note on a rollback above."""
