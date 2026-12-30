"""A dish offered for a meal of a running plan, before anybody said yes to it.

It is not stored: the screen gets it signed and sends it back, with a yes to have
it in the plan or with a no to be offered another one. So a dish nobody wanted
leaves nothing behind, and what comes back is what the screens here have passed."""

from datetime import UTC, datetime, timedelta

import jwt
from pydantic import BaseModel, ValidationError

from app.core.config import settings
from app.core.errors import LocalizedHTTPException
from app.core.meal_types import MealType
from app.core.security import ALGORITHM
from app.models.plan_models import PlannedMeal, TurnedDown

_AUDIENCE = "meal-proposal"  # no other token of ours passes for one, nor this for a session
_GOOD_FOR = timedelta(days=1)


class SignedProposal(BaseModel):
    plan_id: int
    day: int
    meal_type: MealType
    #: The rows it was written for: the meal it takes the place of, then the leftovers
    #: planned of that one, or the meals of the day it joins. While those stand, the
    #: rest of the plan may change: somebody at home edits Friday, or moves the meal.
    replaces: bool
    rows: list[int]
    #: What the replaced meal said: not to lose what somebody wrote into it meanwhile.
    dish: str
    language: str
    #: The allergies, diets and ages the dish was screened for, as a digest. Somebody at
    #: home can add an allergy while it waits for a yes, and then it does not go in.
    screened_for: str
    meal: PlannedMeal
    #: What was turned down on the way to it, with the words said to each.
    turned_down: list[TurnedDown]


def sign_proposal(offer: SignedProposal) -> str:
    claims = {"aud": _AUDIENCE, "exp": datetime.now(UTC) + _GOOD_FOR, "offer": offer.model_dump(mode="json")}
    return jwt.encode(claims, settings.secret_key, algorithm=ALGORITHM)


def read_proposal(token: str, plan_id: int) -> SignedProposal:
    """409 for one that is too old, not ours or of another plan."""
    try:
        claims = jwt.decode(token, settings.secret_key, algorithms=[ALGORITHM], audience=_AUDIENCE, options={"require": ["exp"]})
        offer = SignedProposal.model_validate(claims.get("offer"))
    except (jwt.PyJWTError, ValidationError) as exc:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile") from exc
    if offer.plan_id != plan_id:
        raise LocalizedHTTPException(409, "plan_changed_meanwhile")
    return offer
