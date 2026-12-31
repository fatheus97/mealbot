"""The admin's "How it works" tab: every workflow of the app, its steps, what they
did lately and what was measured about them (``core/workflows.py``)."""

from datetime import date
from typing import Literal

from pydantic import BaseModel

from app.core.workflows import By, State


class Live(BaseModel):
    """A number counted from the database just now."""

    label: str
    value: float
    #: "value of so many": shown with its share.
    of: int | None = None
    unit: Literal["count", "czk", "seconds"] = "count"
    #: As it is today, whatever days were asked for.
    ever: bool = False


class MeasuredOut(BaseModel):
    day: date
    what: str
    before: str | None
    after: str
    how: str
    pr: int | None


class StepOut(BaseModel):
    id: str
    name: str
    what: str
    by: By
    state: State
    #: A file in the repo, and the function in it.
    path: str | None
    function: str | None
    back: str | None
    live: list[Live]
    measured: list[MeasuredOut]


class FlowOut(BaseModel):
    id: str
    group: str
    name: str
    why: str
    #: Steps in one inner list happen at once, or instead of each other.
    stages: list[list[StepOut]]


class WorkflowsResponse(BaseModel):
    since: date
    flows: list[FlowOut]
