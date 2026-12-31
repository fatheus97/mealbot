"""The people a household cooks for who have no account (docs/who-we-cook-for.md)."""
from datetime import date
from typing import Final, Literal

from pydantic import AwareDatetime, BaseModel, Field, field_validator

from app.models.plan_models import DietaryProfileBody, DietaryProfileRead

#: How many people without an account one household can save. A plan is for at
#: most ten eaters anyway (people_count).
MAX_PEOPLE: Final = 10


class PersonBody(BaseModel):
    """POST and PUT /api/household/people: a name (a nickname is enough) and,
    for a child, the month of birth."""

    name: str = Field(min_length=1, max_length=30)
    # Required although it can be null: whoever saves has to say "an adult"
    # (null) or "a child". A child saved as an adult would get no age rules.
    born: date | None

    @field_validator("name", mode="before")
    @classmethod
    def _one_line(cls, v: object) -> object:
        """Shown to the household's members and nobody else, never sent to a
        model, so only what would break a line of text goes."""
        if not isinstance(v, str):
            return v
        return "".join(ch for ch in " ".join(v.split()) if ch.isprintable()).strip()

    @field_validator("born")
    @classmethod
    def _no_day(cls, v: date | None) -> date | None:
        """The day is never asked and never kept."""
        return None if v is None else v.replace(day=1)


class PersonDietBody(DietaryProfileBody):
    """PUT /api/household/people/{id}/diet. All three lists empty means "nothing
    to avoid", which is an answer: without one nobody can cook for this person."""

    #: "I am their parent or guardian, or they agreed."
    vouched: Literal[True]
    #: The saved version this one replaces, None when there was none.
    updated_at: AwareDatetime | None


class PersonRead(BaseModel):
    id: int
    name: str
    born: date | None
    # What they eat of a dish, as a part of a grown-up's portion (core/ages.py).
    portion: float
    # None while nobody has said what they must avoid, or while diet_hidden.
    diet: DietaryProfileRead | None
    # Something is saved, but whoever saved it has no current consent, so it may
    # be neither shown nor replaced, only deleted.
    diet_hidden: bool
    # The reader saved it, so it leaves the household with them.
    diet_yours: bool
