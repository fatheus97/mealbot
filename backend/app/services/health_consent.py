"""Explicit consent to process diets, allergens and ingredients to avoid.

Those fields are GDPR Art. 9 data: allergies and some diets (diabetic,
low-FODMAP, baby food) concern health, halal and kosher reveal religious belief.
The only Art. 9 condition that fits a meal planner is the user's explicit
consent (Art. 9(2)(a)), so:

* a request that carries any of them is refused (403) until the user has
  consented to the CURRENT consent text (app.core.legal.HEALTH_CONSENT_VERSION);
  a request without them needs no consent, so a plain plan stays available to
  anyone who declines (Art. 7(4));
* every grant and withdrawal is recorded (User columns for the current state,
  HealthConsentEvent for the history);
* withdrawing removes the fields from the user's saved plans, because nothing
  else lets us keep them, and a plan saved after the withdrawal (its generation
  was already running) is stored without them;
* a plan whose fields were removed is marked (``health_data_removed``) and can
  no longer be regenerated or repeated: the model would get no allergy
  constraints, and the copied meals could not be screened against any;
* the model-performance copy (app.services.telemetry) never keeps them: it is a
  different purpose, which this consent does not cover.

Where a saved plan keeps them (household_03, docs/household-design.md): one
``planhealth`` row per contributor, with the four fields EMPTY in the stored
request and ``health_contributors`` naming whose rows they are (household_04
emptied the blobs of the plans saved before). Readers rebuild the request from
the rows (merged_request_json), and three rules make them fail closed:
``health_data_removed`` wins over every row and the blob; a contributor without
a row left reads as removed; a plan with no rows at all reads its blob as the
creator's row. household_04 left no such blob carrying data, so that last rule
only keeps one from ever being read as empty.

"Balanced" is not a diet for this purpose: it was the default every plan got
before the diet selector became multi-select (#296), so it reveals nothing.

``taste_preferences``, the Cook Now note and fridge contents are deliberately
not covered: they are not health data as asked for, and gating them would put
the consent in front of every user. The privacy policy ("What you create in the
app") asks people to put health details in the diet and allergy fields instead.
"""

import json
import logging
from collections.abc import Container, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from typing import Protocol, Self

from fastapi import status
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col, delete, select

from app.core.ages import AgeBand, age_band, months_old, people_to_cook_for, portion, youngest_of
from app.core.diet_foods import with_diet_allergens
from app.core.dietary import Allergen, DietType
from app.core.errors import LocalizedHTTPException
from app.core.legal import HEALTH_CONSENT_VERSION
from app.core.request_context import user_date_var
from app.core.user_today import users_today
from app.models.db_models import (
    DietaryProfile,
    HealthConsentEvent,
    HouseholdPerson,
    MachineGeneration,
    MealPlan,
    PersonDiet,
    PlanHealth,
    User,
)
from app.models.plan_models import (
    DietaryProfileBody,
    DietaryProfileRead,
    MealPlanRequest,
    SingleRecipeRequest,
    WhoEats,
    avoid_ingredients_cap,
)
from app.services.fridge_service import _KITCHEN_LOCKED, lock_kitchen
from app.services.kitchen import (
    HouseholdId,
    Kitchen,
    household_members,
    household_people,
    households_enabled,
    person_diets,
    unheld_draft,
)

logger = logging.getLogger(__name__)

#: The request fields this consent covers, as they are named in every stored
#: request blob (MealPlanRequest, SingleRecipeRequest, CookRecipeRequest).
#: alembic health_data_consent_01 holds a frozen copy; adding a field here
#: needs a migration that strips it from old telemetry rows too, unless none
#: can hold it (traces: stripped since the day it exists).
HEALTH_FIELDS: tuple[str, ...] = ("diet_type", "diet_types", "allergens", "avoid_ingredients", "traces")

#: Server-written key of a stored request: the entered_by_user_id of each of
#: the plan's planhealth rows. Not a request field, so no client can send it.
CONTRIBUTORS = "health_contributors"

#: What the telemetry copy drops: the covered fields, and who contributed them.
_NOT_FOR_TELEMETRY: tuple[str, ...] = (*HEALTH_FIELDS, CONTRIBUTORS)


class CarriesHealthFields(Protocol):
    diet_type: DietType | None
    diet_types: list[DietType]
    allergens: list[Allergen]
    avoid_ingredients: list[str]
    traces: list[Allergen]


def carries_health_data(request: CarriesHealthFields) -> bool:
    return bool(
        (request.diet_type is not None and request.diet_type != DietType.BALANCED)
        or any(diet != DietType.BALANCED for diet in request.diet_types)
        or request.allergens
        or request.avoid_ingredients
    )


def _blob_carries(data: dict[str, object]) -> bool:
    """carries_health_data for a stored request blob, read without validating
    it (an old blob may predate a schema change)."""
    diets = data.get("diet_types")
    return bool(
        data.get("diet_type") not in (None, DietType.BALANCED.value)
        or (isinstance(diets, list) and any(d != DietType.BALANCED.value for d in diets))
        or data.get("allergens")
        or data.get("avoid_ingredients")
    )


def has_health_consent(user: User) -> bool:
    """Consent to the current text. One given to an older version does not
    count: the text it agreed to named fewer recipients or purposes."""
    return (
        user.health_consent_at is not None
        and user.health_consent_version == HEALTH_CONSENT_VERSION
    )


def require_health_consent(user: User, request: CarriesHealthFields) -> None:
    """403 ``health_consent_required`` when the request carries diet data and
    the user has not consented. Call it before the request is stored or sent to
    an LLM."""
    if carries_health_data(request) and not has_health_consent(user):
        raise LocalizedHTTPException(status.HTTP_403_FORBIDDEN, "health_consent_required")


def strip_health_fields(request_json: str | None) -> str | None:
    """The request blob without the consent-covered fields (and who contributed
    them), for telemetry. Never raises; a blob that is not a JSON object is
    dropped (None), since it cannot be shown to be clean."""
    if request_json is None:
        return None
    try:
        data = json.loads(request_json)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    if not any(key in data for key in _NOT_FOR_TELEMETRY):
        return request_json
    for key in _NOT_FOR_TELEMETRY:
        data.pop(key, None)
    return json.dumps(data)


def _cleared(request_json: str, *, force: bool = False) -> str | None:
    """A saved plan's request with the fields emptied, not removed, so the blob
    still validates as a request, and marked ``health_data_removed`` so the plan
    is never regenerated without its allergy constraints. None when it has
    nothing to clear (or is not a JSON object). ``force`` marks it even when
    the blob itself carries nothing: its planhealth rows did.

    alembic health_data_consent_01 holds a frozen copy of this rule (without
    ``force``)."""
    try:
        data = json.loads(request_json)
    except ValueError:
        return None
    if not isinstance(data, dict) or not (force or _blob_carries(data)):
        return None
    data["diet_type"] = None
    data["diet_types"] = []
    data["allergens"] = []
    data["avoid_ingredients"] = []
    data.pop("traces", None)
    data["health_data_removed"] = True
    return json.dumps(data)


def _says_removed(data: dict[str, object]) -> bool:
    return data.get("health_data_removed") is True


@dataclass(frozen=True)
class HealthEntry:
    """One contributor's health data for a plan: a planhealth row apart from
    its plan, so it can be written to a new one."""

    entered_by_user_id: int
    subject_user_id: int | None
    diet_types: list[str]
    allergens: list[str]
    avoid_ingredients: list[str]
    #: The saved person without an account it is about (PlanHealth.subject_person_id).
    #: Negative for a baby nobody chose: what it must not eat counts, its age does not.
    subject_person_id: int | None = None
    traces: list[str] = field(default_factory=list)

    @classmethod
    def typed_by(cls, user_id: int, request: CarriesHealthFields) -> Self:
        """What ``user_id`` typed into a validated request (diet_types already
        reconciled from a legacy diet_type). Typed per generation, so it may
        describe anyone at the table: no subject."""
        return cls(
            entered_by_user_id=user_id,
            subject_user_id=None,
            diet_types=[d.value for d in request.diet_types],
            allergens=[a.value for a in request.allergens],
            avoid_ingredients=list(request.avoid_ingredients),
            traces=[a.value for a in request.traces],
        )

    @classmethod
    def of(cls, row: PlanHealth) -> Self:
        return cls(
            entered_by_user_id=row.entered_by_user_id,
            subject_user_id=row.subject_user_id,
            diet_types=list(row.diet_types),
            allergens=list(row.allergens),
            avoid_ingredients=list(row.avoid_ingredients),
            traces=list(row.traces),
            subject_person_id=row.subject_person_id,
        )

    @classmethod
    def of_person(cls, diet: PersonDiet) -> Self:
        """What is saved about somebody without an account."""
        return cls(
            entered_by_user_id=diet.entered_by_user_id,
            subject_user_id=None,
            diet_types=list(diet.diet_types),
            allergens=list(diet.allergens),
            avoid_ingredients=list(diet.avoid_ingredients),
            traces=list(diet.traces),
            subject_person_id=diet.person_id,
        )

    def typed(self) -> bool:
        """Typed for one plan, about nobody who is saved."""
        return self.subject_user_id is None and self.subject_person_id is None

    def people(self) -> set[int]:
        """The accounts this entry's row points at."""
        if self.subject_user_id is None:
            return {self.entered_by_user_id}
        return {self.entered_by_user_id, self.subject_user_id}

    def carries(self) -> bool:
        """Health data in the consent's sense ("balanced" alone is not)."""
        return _blob_carries(
            {
                "diet_types": self.diet_types,
                "allergens": self.allergens,
                "avoid_ingredients": self.avoid_ingredients,
            }
        )


@dataclass(frozen=True)
class StoredRequest:
    """A request as a new plan stores it: the blob, and the planhealth rows to
    add once the plan has an id (add_rows)."""

    request_json: str
    entries: tuple[HealthEntry, ...]

    def add_rows(self, session: AsyncSession, plan: MealPlan) -> None:
        if plan.id is None:
            raise ValueError("add_rows needs a flushed plan")
        session.add_all(
            PlanHealth(
                meal_plan_id=plan.id,
                entered_by_user_id=e.entered_by_user_id,
                subject_user_id=e.subject_user_id,
                subject_person_id=e.subject_person_id,
                diet_types=e.diet_types,
                allergens=e.allergens,
                avoid_ingredients=e.avoid_ingredients,
                traces=e.traces,
            )
            for e in self.entries
        )


def merge_entries(entries: Sequence[HealthEntry]) -> tuple[list[str], list[str], list[str]]:
    """The diets, allergens and ingredients to avoid that ``entries`` add up
    to, in their order (the one-off entry first, then each eater's profile).
    One entry comes back exactly as stored, so a household of one reads and
    prompts what it did before; several become their union, first occurrence
    first. The plan request validator checks its caps BEFORE it deduplicates,
    so a concatenation of two rows could fail it; a union of diets or
    allergens cannot (each enum is within its cap). The avoid list can, and
    resolve_eaters refuses that before anything is generated."""
    if len(entries) == 1:
        only = entries[0]
        return list(only.diet_types), list(only.allergens), list(only.avoid_ingredients)

    def union(lists: list[list[str]]) -> list[str]:
        return list(dict.fromkeys(v for values in lists for v in values))

    return (
        union([e.diet_types for e in entries]),
        union([e.allergens for e in entries]),
        union([e.avoid_ingredients for e in entries]),
    )


def merged_traces(entries: Sequence[HealthEntry]) -> list[str]:
    """merge_entries for traces, which no request to a model carries."""
    return list(dict.fromkeys(a for e in entries for a in e.traces))


def _profile_entry(profile: DietaryProfile) -> HealthEntry:
    """An eater's saved profile as their own entry: entered by them, about
    them. Values outside today's enums raise rather than being dropped: a
    dropped allergen would be screened for nobody."""
    return HealthEntry(
        entered_by_user_id=profile.user_id,
        subject_user_id=profile.user_id,
        diet_types=[DietType(d).value for d in profile.diet_types],
        allergens=[Allergen(a).value for a in profile.allergens],
        avoid_ingredients=list(profile.avoid_ingredients),
        traces=list(profile.traces),
    )


@dataclass(frozen=True)
class Eaters:
    """What is saved about the people who eat: an entry each, and the band of
    the youngest child among them (MealPlanRequest.child_age)."""

    entries: list[HealthEntry]
    youngest: AgeBand | None
    #: False while somebody has no entry here: their consent lapsed, or nobody has
    #: said what they must avoid. What is checked against ``entries`` is then not
    #: checked for them, and whoever reads the result has to be told.
    complete: bool = True
    #: What the children among them eat makes it less than one portion a head.
    portions: float | None = None


async def _eaters(session: AsyncSession, user: User, who: WhoEats, *, strict: bool) -> Eaters | None:
    """What is saved about each eater as an entry of its own: a member's profile,
    entered by and about them, and what a member has saved about somebody without
    an account. None for a ``user`` who cooks for nobody else, neither a member
    (shared households off, or alone in theirs) nor a saved person: a saved
    profile does not apply to someone alone. A missing list means everybody, so
    an old client never leaves anybody's allergies out.

    An eater with nothing saved is an entry too, an empty one: the plan has to
    know who it is for, or an allergy they save later could never reach it
    (with_saved_now).

    ``strict``, before a model call: an eater who is not a member is one 422
    for every such id, naming nobody, so ids say nothing about other
    households; an eater whose profile carries health data without a current
    consent is a 403 naming them (their consent covers their entry, not the
    generator's). Otherwise nothing is refused and both are skipped: only what
    may be stored now is returned (request_to_store still re-checks it).

    Saved people count whether or not PEOPLE_ENABLED is on: it hides the screens,
    and an allergy must not vanish with them. Refused about them, besides the
    two above: one nobody has said anything about (a member without a profile
    has nothing to avoid, here nobody was asked), and a baby under six months."""
    kitchen = Kitchen.of(user)
    members = await household_members(session, kitchen) if households_enabled() else [user]
    saved = {p.id: p for p in await household_people(session, kitchen.household_id) if p.id is not None}
    # A list names people, also an empty one: a form still open after the last saved
    # person was deleted elsewhere means "only me", with what is saved about me.
    if len(members) < 2 and not saved and who.people is None:
        return None
    by_id = {m.id: m for m in members if m.id is not None}
    wanted = list(by_id) if who.eaters is None else list(dict.fromkeys(who.eaters))
    people = list(saved) if who.people is None else list(dict.fromkeys(who.people))
    if strict and not (by_id.keys() >= {*wanted} and saved.keys() >= {*people}):
        raise LocalizedHTTPException(422, "plan_eaters_invalid")
    entries = await _saved_entries(
        session, user, {m: by_id[m] for m in sorted(wanted) if m in by_id}, strict=strict
    )
    today = users_today(user_date_var.get())
    bands = {p: age_band(saved[p].born, today) for p in sorted(people) if p in saved}
    named = who.people is not None
    if strict and named:
        _require_old_enough([saved[p] for p in bands], today)
    # Whoever sends no list never chose the baby, and one meal of baby food for
    # everybody is not what they asked for: its allergies count, its age does not,
    # and it stops no plan by being unknown.
    babies = set() if named else {p for p, band in bands.items() if band == AgeBand.BABY}
    all_members = len(entries) == len(by_id.keys() & {*wanted})
    about, all_people = await _person_entries(
        session, user, [saved[p] for p in bands], strict=strict, not_chosen=babies
    )
    shares = [portion(saved[p].born, today) for p in bands if p not in babies]
    return Eaters(
        [*entries, *about],
        youngest_of({band for p, band in bands.items() if p not in babies}),
        complete=all_members and all_people,
        portions=len(by_id.keys() & {*wanted}) + sum(shares) if any(s < 1 for s in shares) else None,
    )


def portions_of(eaters: Eaters, people_count: int) -> float | None:
    """MealPlanRequest.portions for a dish cooked for ``people_count``. A number set by hand above what the
    people come to is guests, one below it is what they said."""
    if not eaters.portions:
        return None
    more = people_count - people_to_cook_for(eaters.portions)
    return None if more < 0 else round(min(10, eaters.portions + more), 2)


def _require_old_enough(people: Sequence[HouseholdPerson], today: date) -> None:
    """422 for a baby under six months: nothing we make is for it."""
    for person in people:
        if person.born is not None and months_old(person.born, today) < 6:
            raise LocalizedHTTPException(422, "person_too_young", name=person.name)


async def _person_entries(
    session: AsyncSession,
    user: User,
    people: Sequence[HouseholdPerson],
    *,
    strict: bool,
    not_chosen: Container[int | None] = (),
) -> tuple[list[HealthEntry], bool]:
    """As _saved_entries, for people without an account: what is saved about
    each, under the consent of the member who entered it, and whether that is
    everything there is to know about all of them. Those ``not_chosen`` may be
    unknown."""
    saved = await person_diets(session, [p.id for p in people])
    entries = []
    complete = True
    for person in people:
        assert person.id is not None
        about = -person.id if person.id in not_chosen else person.id
        if person.id not in saved:
            if about < 0:
                entries.append(HealthEntry(Kitchen.of(user).user_id, None, [], [], [], subject_person_id=about))
            elif strict:
                raise LocalizedHTTPException(422, "person_diet_unknown", name=person.name)
            complete = False
            continue
        diet, enterer = saved[person.id]
        entry = HealthEntry.of_person(diet)
        if entry.carries() and not has_health_consent(enterer):
            if not strict:
                complete = False
                continue
            if enterer.id == user.id:
                raise LocalizedHTTPException(status.HTTP_403_FORBIDDEN, "health_consent_required")
            raise LocalizedHTTPException(
                status.HTTP_403_FORBIDDEN, "person_consent_required", name=person.name, email=enterer.email
            )
        entries.append(replace(entry, subject_person_id=about))
    return entries, complete


async def _saved_entries(
    session: AsyncSession, user: User, eaters: Mapping[int, User], *, strict: bool
) -> list[HealthEntry]:
    """_eaters for members already known, by id."""
    saved = {
        profile.user_id: profile
        for profile in (
            await session.execute(
                select(DietaryProfile).where(col(DietaryProfile.user_id).in_(eaters))
            )
        ).scalars()
    }
    entries = []
    for eater_id, eater in eaters.items():
        entry = (
            _profile_entry(saved[eater_id])
            if eater_id in saved
            else HealthEntry(eater_id, eater_id, [], [], [])
        )
        if entry.carries() and not has_health_consent(eater):
            if not strict:
                continue
            if eater.id == user.id:
                raise LocalizedHTTPException(
                    status.HTTP_403_FORBIDDEN, "health_consent_required"
                )
            raise LocalizedHTTPException(
                status.HTTP_403_FORBIDDEN, "household_member_consent_required", email=eater.email
            )
        entries.append(entry)
    return entries


async def resolve_eaters[R: (MealPlanRequest, SingleRecipeRequest)](
    session: AsyncSession, user: User, payload: R
) -> tuple[R, list[HealthEntry]]:
    """Who a plan or a Cook Now recipe is generated for
    (docs/household-design.md, "Diets, allergies and consent"): the request
    the model gets, and the entries a save stores.

    For someone who cooks for nobody else nothing changes: the typed fields are
    the request and the one entry, as before. Otherwise what is saved about each
    eater is an entry of its own, after the typed one, and the model gets their
    union and the age of the youngest child. Refused before any model call,
    besides _eaters' strict refusals: a union longer than a request may carry
    (422; no silent truncation)."""
    union, entries = await _eaters_union(session, user, payload)
    return (payload if union is None else payload.model_copy(update=union)), entries


async def _eaters_union(
    session: AsyncSession, user: User, payload: MealPlanRequest | SingleRecipeRequest
) -> tuple[dict[str, object] | None, list[HealthEntry]]:
    """resolve_eaters' entries, and the fields its merged request replaces
    (None: payload is the request as it is)."""
    typed = HealthEntry.typed_by(Kitchen.of(user).user_id, payload)
    saved = await _eaters(session, user, payload, strict=True)
    if saved is None:
        return None, [typed]
    entries = [typed, *saved.entries]
    union = _fields(*merged_within_cap(entries, type(payload)))
    if isinstance(payload, MealPlanRequest):
        union["portions"] = portions_of(saved, payload.people_count)
    return {**union, "child_age": saved.youngest}, entries


def _fields(diets: list[str], allergens: list[str], avoid: list[str]) -> dict[str, object]:
    """Merged lists as the request fields they replace."""
    return {
        "diet_types": [DietType(d) for d in diets],
        "diet_type": DietType(diets[0]) if diets else None,
        "allergens": [Allergen(a) for a in allergens],
        "avoid_ingredients": avoid,
    }


def merged_within_cap(
    entries: Sequence[HealthEntry], model: type[BaseModel]
) -> tuple[list[str], list[str], list[str]]:
    """merge_entries, refusing a union of avoid lists longer than one ``model``
    request may carry (422, never truncated: the request validator would cut
    it silently)."""
    diets, allergens, avoid = merge_entries(entries)
    cap = avoid_ingredients_cap(model)
    if len(avoid) > cap:
        raise LocalizedHTTPException(
            422,
            "household_avoid_too_long",
            count_given=str(len(avoid)),
            maximum=str(cap),
        )
    return diets, allergens, avoid


async def repeat_entries(
    session: AsyncSession,
    user: User,
    source: Sequence[HealthEntry],
    who: WhoEats,
) -> Eaters | None:
    """What a repeat's copy stores for more than one eater (check-in Q11), or
    None for a ``user`` who cooks for nobody else, where the copy keeps the
    source's entries as before.

    The source's one-off entries (typed for that plan, about nobody saved) stay,
    under their author's consent: a 403 naming them if it lapsed. What is saved
    about every current eater replaces what the source was generated with,
    refused like Generate (_eaters, strict). Their union must fit one plan
    request."""
    saved = await _eaters(session, user, who, strict=True)
    if saved is None:
        return None
    one_off = [entry for entry in source if entry.typed()]
    await _require_entries_consent(session, user, one_off)
    entries = [*one_off, *saved.entries]
    merged_within_cap(entries, MealPlanRequest)
    return replace(saved, entries=entries)


async def eater_entries(
    session: AsyncSession, user: User, payload: SingleRecipeRequest
) -> Eaters:
    """What a Cook Now save stores, after resolve_eaters checked its
    generation: the typed entry, then what is saved about each eater NOW
    (re-merged at save time). Refuses nothing: the meal is cooked and the
    fridge must be updated (check-in Q10). An eater who left, withdrew or
    whose consent lapsed since is left out, the others are kept."""
    typed = HealthEntry.typed_by(Kitchen.of(user).user_id, payload)
    saved = await _eaters(session, user, payload, strict=False)
    if saved is None:
        return Eaters([typed], payload.child_age)
    return replace(saved, entries=[typed, *saved.entries])


@dataclass(frozen=True)
class ToWarnAbout:
    """What a finished recipe is read for: allergies, those of a gluten-free or
    dairy-free diet among them, and the youngest child."""

    allergens: list[Allergen]
    youngest: AgeBand | None
    #: Eaters.complete.
    complete: bool = True

    @classmethod
    def of(cls, eaters: Eaters) -> Self:
        diets, allergens, _ = merge_entries(eaters.entries)
        return cls(
            with_diet_allergens(map(Allergen, allergens), map(DietType, diets)), eaters.youngest, eaters.complete
        )


async def saved_in_the_household(session: AsyncSession, user: User) -> ToWarnAbout:
    """What is saved in ``user``'s household, to warn about in a recipe that was made
    for nobody in particular (the cookbook). Nothing for someone alone, like
    everywhere else. Refuses nothing: someone whose consent lapsed is left out, and
    ``complete`` says so."""
    return ToWarnAbout.of(await _eaters(session, user, WhoEats(), strict=False) or Eaters([], None))


async def require_contributor_consent(
    session: AsyncSession, user: User, rows: Sequence[PlanHealth], request: CarriesHealthFields
) -> None:
    """A stored plan's health data goes back to the model (regenerate) only
    under the consent of each person who entered it. For a household of one
    that person is the user, exactly as before. A plan with no rows reads its
    blob as its creator's row. The user may be someone else, who un-confirmed
    the plan, but household_04 left no such blob with data in it."""
    if not rows:
        require_health_consent(user, request)
        return
    await _require_entries_consent(session, user, [HealthEntry.of(row) for row in rows])


async def _require_entries_consent(
    session: AsyncSession, user: User, entries: Sequence[HealthEntry]
) -> None:
    """403 unless each person who entered health data among ``entries``
    consents now: the user as health_consent_required, anyone else named by
    email."""
    people = {entry.entered_by_user_id for entry in entries if entry.carries()}
    if user.id in people and not has_health_consent(user):
        raise LocalizedHTTPException(status.HTTP_403_FORBIDDEN, "health_consent_required")
    others = people - {user.id}
    if not others:
        return
    for other in (
        await session.execute(
            select(User).where(col(User.id).in_(others)).order_by(col(User.id))
        )
    ).scalars():
        if not has_health_consent(other):
            raise LocalizedHTTPException(
                status.HTTP_403_FORBIDDEN, "household_member_consent_required", email=other.email
            )


async def with_saved_now(
    session: AsyncSession, user: User, rows: Sequence[PlanHealth], request: MealPlanRequest
) -> MealPlanRequest:
    """A stored plan's ``request`` for a meal the model writes for it NOW
    (regenerate, "something is missing"): with what is saved about its people
    since, on top of what the plan was made with. Someone diagnosed on Wednesday
    must not get peanuts from Monday's plan.

    Only adds: what was taken out of a profile stays with this plan, so a member
    who swapped one diet for another gets both here, and the plan of a child who
    had a birthday keeps the stricter age. A lapsed consent refuses it by name
    (_saved_entries, strict). No cap on the avoid list: the union is
    for this one call and never stored."""
    now = await _saved_now(session, user, rows, strict=True)
    if not now.entries and now.youngest is None:
        return request
    stored = HealthEntry.typed_by(Kitchen.of(user).user_id, request)
    return request.model_copy(update={
        **_fields(*merge_entries([stored, *now.entries])),
        "child_age": youngest_of({request.child_age, now.youngest}),
    })


async def saved_about_its_people(session: AsyncSession, user: User, plan: MealPlan) -> ToWarnAbout:
    """What is saved now about ``plan``'s people (_saved_now), for the warning after
    an edit. Refuses nothing, as saved_in_the_household, and is the same for a plan
    that lost its diets and allergies: one member's withdrawal takes every row, and
    then nothing says any more whom the plan is for. The others' allergies are
    still saved."""
    if plan.id is None:
        raise ValueError("saved_about_its_people needs a persisted plan")
    rows = (await plan_health_rows(session, [plan.id])).get(plan.id, [])
    if _lost(plan, rows):
        return await saved_in_the_household(session, user)
    return ToWarnAbout.of(await _saved_now(session, user, rows, strict=False))


def _lost(plan: MealPlan, rows: Sequence[PlanHealth]) -> bool:
    """Whether ``plan`` lost its diets and allergies, or cannot be read."""
    try:
        data = json.loads(merged_request_json(plan, rows))
    except ValueError:
        return True
    return not isinstance(data, dict) or _says_removed(data)


async def made_for(session: AsyncSession, plan: MealPlan) -> tuple[list[DietType], list[Allergen]] | None:
    """The diets and allergies ``plan`` was made for, everybody's together as the
    recipes keep to them; None when it lost them."""
    rows = (await plan_health_rows(session, [plan.id])).get(plan.id, []) if plan.id is not None else []
    if _lost(plan, rows):
        return None
    diets = {d for row in rows for d in row.diet_types}
    allergens = {a for row in rows for a in row.allergens}
    return [d for d in DietType if d.value in diets], [a for a in Allergen if a.value in allergens]


async def traces_to_avoid(session: AsyncSession, user: User, plans: Sequence[MealPlan]) -> list[Allergen]:
    """What somebody ``plans`` are for must avoid even in traces, for the line at a
    recipe and in the shopping list: as the plans were made, and as saved about
    their people since. About everybody in the household where a plan no longer
    says whom it is for, also about the only one left in it: one line too many
    harms nobody."""
    by_plan = await plan_health_rows(session, [p.id for p in plans if p.id is not None])
    rows: list[PlanHealth] = []
    lost = False
    for plan in plans:
        theirs = by_plan.get(plan.id, []) if plan.id is not None else []
        rows += theirs
        lost = lost or _lost(plan, theirs)
    if not lost:
        now = (await _saved_now(session, user, rows, strict=False)).entries
    elif everybody := await _eaters(session, user, WhoEats(), strict=False):
        now = everybody.entries
    else:
        now = await _saved_entries(session, user, {Kitchen.of(user).user_id: user}, strict=False)
    traces = set(merged_traces([*map(HealthEntry.of, rows), *now]))
    return [a for a in Allergen if a.value in traces]


async def _saved_now(
    session: AsyncSession, user: User, rows: Sequence[PlanHealth], *, strict: bool
) -> Eaters:
    """What is saved today about everybody ``rows`` are about, also about the one
    who is alone by now: this plan was made with their profile, and the other
    person leaving must not take their allergy out of it. Somebody nobody says
    anything about any more is refused like in a new plan (``strict``)."""
    kitchen = Kitchen.of(user)
    entries: list[HealthEntry] = []
    complete = True
    if (about := {row.subject_user_id for row in rows} - {None}) and households_enabled():
        members = await household_members(session, kitchen)
        eaters = {m.id: m for m in members if m.id is not None and m.id in about}
        entries += await _saved_entries(session, user, eaters, strict=strict)
        complete = len(entries) == len(eaters)
    today = users_today(user_date_var.get())
    people: list[HouseholdPerson] = []
    not_chosen: set[int | None] = set()
    if ids := {row.subject_person_id for row in rows if row.subject_person_id is not None}:
        people = [
            p for p in await household_people(session, kitchen.household_id)
            if p.id is not None and {p.id, -p.id} & ids
        ]
        not_chosen = {p.id for p in people} - ids
        if strict:
            _require_old_enough([p for p in people if p.id in ids], today)
        about_them, all_people = await _person_entries(session, user, people, strict=strict, not_chosen=not_chosen)
        entries += about_them
        complete = complete and all_people
    # Chosen, a baby counts too: a month of birth corrected since makes the plan a baby's.
    return Eaters(
        entries,
        youngest_of(
            {age_band(p.born, today) for p in people if p.id in ids}
            | {age_band(p.born, today) for p in people if p.id in not_chosen} - {AgeBand.BABY}
        ),
        complete=complete,
    )


async def plan_health_rows(
    session: AsyncSession, plan_ids: Sequence[int]
) -> dict[int, list[PlanHealth]]:
    """Each plan's planhealth rows, in the order they were written."""
    rows = (
        await session.execute(
            select(PlanHealth)
            .where(col(PlanHealth.meal_plan_id).in_(plan_ids))
            .order_by(col(PlanHealth.id))
        )
    ).scalars().all()
    by_plan: dict[int, list[PlanHealth]] = {}
    for row in rows:
        by_plan.setdefault(row.meal_plan_id, []).append(row)
    return by_plan


def merged_request_json(
    plan: MealPlan, rows: Sequence[PlanHealth], *, shown_to: int | None = None
) -> str:
    """``plan.request_json`` with its health data put back from ``rows`` (all
    of the plan's planhealth rows), as the blob held it before household_03:
    diet_type mirrors diet_types[0], in the order typed, and no
    ``health_contributors`` (other members' ids, which the export must not
    show; every other reader validates the request, which ignores the key).

    * ``health_data_removed`` wins: the four fields come back empty, whatever
      rows are left. So does a contributor in ``health_contributors`` without
      a row: lost is lost, and the other contributors' rows go unread, though
      the export still shows someone their own, since they are stored.
    * No rows at all: the blob as it is, so a blob carrying data is its
      creator's row (household_04 left none). A carrying blob with no creator
      to cover it reads as removed.
    * Otherwise the rows' lists, row after row. ``shown_to`` keeps only the
      rows that person entered or is the subject of (the export, Art. 15(4)),
      and on a plan someone else made, nothing else of its request: what they
      typed is theirs to export.

    A blob that is not a JSON object comes back unchanged, so the caller's
    validation fails on it exactly as before."""
    raw = plan.request_json
    try:
        data = json.loads(raw)
    except ValueError:
        return raw
    if not isinstance(data, dict):
        return raw
    contributors = data.pop(CONTRIBUTORS, None)
    entered = {row.entered_by_user_id for row in rows}
    lost = isinstance(contributors, list) and any(c not in entered for c in contributors)
    unowned = not rows and plan.created_by_user_id is None and _blob_carries(data)
    flagged = _says_removed(data)
    if flagged or lost or unowned:
        data.update(
            diet_type=None, diet_types=[], allergens=[], avoid_ingredients=[], traces=[],
            health_data_removed=True,
        )
    if rows and not flagged and (not lost or shown_to is not None):
        shown = [
            HealthEntry.of(row) for row in rows
            if shown_to is None or shown_to in (row.entered_by_user_id, row.subject_user_id)
        ]
        diets, allergens, avoid = merge_entries(shown)
        lists = {
            "diet_types": diets, "allergens": allergens, "avoid_ingredients": avoid, "traces": merged_traces(shown),
        }
        # A blob without the fields (a cookbook favourite, which household_03
        # still gave an empty row) stays without them. diet_type mirrors
        # diet_types[0], as the request validator stored it: the export shows
        # this dict without validating it.
        if any(lists.values()) or any(key in data for key in HEALTH_FIELDS):
            data.update(lists, diet_type=diets[0] if diets else None)
    if shown_to is not None and plan.created_by_user_id != shown_to:
        data = {key: data[key] for key in (*HEALTH_FIELDS, "health_data_removed") if key in data}
    return json.dumps(data)


async def stored_request_json(session: AsyncSession, plan: MealPlan) -> str:
    """merged_request_json for one plan, its rows read now."""
    if plan.id is None:
        raise ValueError("stored_request_json needs a persisted plan")
    rows = (await plan_health_rows(session, [plan.id])).get(plan.id, [])
    return merged_request_json(plan, rows)


async def _consent_now(session: AsyncSession, user: User) -> bool:
    """has_health_consent on the row as committed NOW, not on ``user`` as it
    was loaded at the start of the request."""
    row = (
        await session.execute(
            select(col(User.health_consent_at), col(User.health_consent_version)).where(
                col(User.id) == user.id
            )
        )
    ).one_or_none()
    return (
        row is not None
        and row[0] is not None
        and row[1] == HEALTH_CONSENT_VERSION
    )


async def request_to_store(
    session: AsyncSession, user: User, request: BaseModel, entries: Sequence[HealthEntry]
) -> StoredRequest:
    """The request as it may be saved with a plan, whose health data is
    ``entries``: the blob holds the four HEALTH_FIELDS empty and names the
    contributors; the rows hold the data (StoredRequest.add_rows, after flush).

    A request already marked ``health_data_removed`` (a client sending the
    flag; repeat refuses a removed plan before it gets here) keeps no rows:
    removed wins in every reader, so a row would hold data nothing reads.

    A generation can run for minutes after its consent checks. Every person
    the entries name is read again here. Whoever's entry carries health data
    must still exist, still be a member of this household and still consent.
    If any of them is not, the plan is saved without the data (no rows) and
    marked: its meals were built around that person's allergies, and saving
    the others alone would let a regenerate drop them silently. An entry
    without health data ("balanced" alone) is kept while its person is still
    a member, and dropped otherwise: it loses nothing, and its row would point
    at an account that may be gone.

    Those user rows are read FOR KEY SHARE, so an account delete (which takes
    no kitchen lock) waits for this save instead of failing its foreign keys.
    Call this before deleting anything that points at them
    (clear_unconfirmed_plans): a delete that locks such a row first and the
    account second would deadlock with a save that holds them the other way.

    ``health_contributors`` names the people whose entries carry data: only
    data that existed can be lost, so deleting a member who had nothing saved
    leaves the plan as it was. A plan saved marked still names them: it was
    built around their data, and an edit of it says that data is gone
    (check-in Q12). Removed wins in every reader, so nothing else reads it.

    The caller must hold lock_kitchen, which withdraw() takes too, so the two
    never interleave: a withdrawal committed first is seen by this read, and
    one that waited for the lock clears this plan along with the rest."""
    kitchen = Kitchen.of(user)
    if session.info.get(_KITCHEN_LOCKED) != kitchen.household_id:
        raise RuntimeError("request_to_store needs lock_kitchen held for this household")
    data = request.model_dump(mode="json")
    data.update(diet_type=None, diet_types=[], allergens=[], avoid_ingredients=[], traces=[])
    kept = () if _says_removed(data) else tuple(entries)
    saver = HealthEntry(kitchen.user_id, None, [], [], [])
    present, consenting = await _lock_people(session, kitchen, [saver, *kept])
    # Whoever said a child has nothing to avoid may have left since the generation
    # began. The plan is still for that child (_hand_over).
    kept = tuple(
        HealthEntry(kitchen.user_id, None, [], [], [], subject_person_id=e.subject_person_id)
        if _only_says_who(e) and e.entered_by_user_id not in present else e
        for e in kept
    )
    if all(
        e.entered_by_user_id in consenting and e.people() <= present
        for e in kept
        if e.carries()
    ):
        kept = tuple(e for e in kept if e.people() <= present)
        named = kept
    else:
        data["health_data_removed"] = True
        named, kept = kept, ()
    data[CONTRIBUTORS] = list(dict.fromkeys(e.entered_by_user_id for e in named if e.carries()))
    return StoredRequest(request_json=json.dumps(data), entries=kept)


def _only_says_who(entry: HealthEntry) -> bool:
    """An entry about somebody without an account that holds no health data: all it
    says is that the plan is for them, which an allergy saved later needs
    (_saved_now)."""
    return entry.subject_person_id is not None and not entry.carries()


async def _hand_over(
    session: AsyncSession, user_id: int, rows: Sequence[PlanHealth]
) -> None:
    """The rows ``user_id`` entered that only say who a plan is for go to another
    member of the household before theirs are deleted. Staged; none left, none
    moved."""
    theirs = [
        row for row in rows if row.entered_by_user_id == user_id and _only_says_who(HealthEntry.of(row))
    ]
    if not theirs:
        return
    heir = await session.scalar(
        select(col(User.id))
        .where(
            col(User.household_id).in_(
                select(col(MealPlan.household_id)).where(col(MealPlan.id) == theirs[0].meal_plan_id)
            ),
            col(User.id) != user_id,
        )
        .order_by(col(User.id))
        .limit(1)
        .with_for_update(read=True, key_share=True)
    )
    if heir is None:
        return
    for row in theirs:
        row.entered_by_user_id = heir
        # "Balanced" is no health data, but it is what the one who left wrote.
        row.diet_types, row.allergens, row.avoid_ingredients = [], [], []
        session.add(row)
    await session.flush()


async def _lock_people(
    session: AsyncSession, kitchen: Kitchen, entries: Sequence[HealthEntry]
) -> tuple[set[int], set[int]]:
    """Of the people ``entries`` name: who still exists in this household, and
    who of those consents NOW. Locks their user rows FOR KEY SHARE (see
    request_to_store), which blocks a delete and no ordinary update."""
    people = {person for e in entries for person in e.people()}
    if not people:
        return set(), set()
    rows = (
        await session.execute(
            select(
                col(User.id),
                col(User.household_id),
                col(User.health_consent_at),
                col(User.health_consent_version),
            )
            .where(col(User.id).in_(people))
            # One order for every save, should the lock mode ever conflict.
            .order_by(col(User.id))
            # Both flags: key_share alone renders FOR NO KEY UPDATE.
            .with_for_update(read=True, key_share=True)
        )
    ).all()
    present = {
        user_id
        for user_id, household_id, _, _ in rows
        if user_id is not None and household_id == kitchen.household_id
    }
    consenting = {
        user_id
        for user_id, _, consent_at, version in rows
        if user_id is not None
        and user_id in present
        and consent_at is not None
        and version == HEALTH_CONSENT_VERSION
    }
    return present, consenting


async def grant(session: AsyncSession, user: User, version: str) -> None:
    """Record consent to ``version``, which must be the current text: a tab
    loaded before a deploy that changed it gets 409 instead of filing consent
    to a sentence it never showed. Granting the same version twice keeps the
    first timestamp. Commits.

    Serialized with withdraw() on lock_kitchen and decided on a fresh read of
    the user: two requests at once log one event, and the history's last
    entry always matches the account."""
    if version != HEALTH_CONSENT_VERSION:
        raise LocalizedHTTPException(status.HTTP_409_CONFLICT, "health_consent_version_stale")
    assert user.id is not None
    await lock_kitchen(session, Kitchen.of(user))
    await session.refresh(user)
    if has_health_consent(user):
        return
    user.health_consent_at = datetime.now(UTC)
    user.health_consent_version = HEALTH_CONSENT_VERSION
    session.add(user)
    session.add(HealthConsentEvent(user_id=user.id, granted=True, version=HEALTH_CONSENT_VERSION))
    await session.commit()
    logger.info("health_consent_granted user_id=%s version=%s", user.id, HEALTH_CONSENT_VERSION)


async def withdraw(session: AsyncSession, user: User) -> int:
    """Withdraw consent and remove the covered fields from everything stored
    for this user: the planhealth rows they entered or that describe them
    (each such plan marked ``health_data_removed``), blobs that still carry
    the fields, and (defensively, the write path already strips them)
    telemetry rows. Returns how many plans changed. Commits. A generation
    still running saves its plan without them (request_to_store).

    Takes lock_kitchen first, like every save of a request, so a plan saved
    concurrently is either seen and cleared here or sees the withdrawal. The
    user is re-read under it: the copy loaded with the request may predate a
    grant or withdrawal that just committed, and deciding on it would log a
    second withdrawal or none at all.
    """
    assert user.id is not None
    await lock_kitchen(session, Kitchen.of(user))
    await session.refresh(user)
    previous = user.health_consent_version
    rows = (
        await session.execute(
            select(PlanHealth).where(
                or_(
                    col(PlanHealth.entered_by_user_id) == user.id,
                    col(PlanHealth.subject_user_id) == user.id,
                )
            )
        )
    ).scalars().all()
    carrying = {row.meal_plan_id for row in rows if HealthEntry.of(row).carries()}
    plans = (
        # A blob that carries the data itself (household_04 left none, but the
        # readers would use one) is covered by the consent of the member who
        # generated the plan.
        await session.execute(
            select(MealPlan).where(
                or_(
                    col(MealPlan.created_by_user_id) == user.id,
                    col(MealPlan.id).in_(carrying),
                )
            )
        )
    ).scalars().all()
    changed = 0
    removed = set(carrying)
    for plan in plans:
        assert plan.id is not None
        cleared = _cleared(plan.request_json, force=plan.id in carrying)
        if cleared is not None:
            plan.request_json = cleared
            session.add(plan)
            changed += 1
            removed.add(plan.id)
    # A plan marked removed loses every row, other contributors' too: removed
    # wins in every reader, so they would be health data nothing reads. Rows
    # without health data ("balanced" alone) stay on a plan that keeps
    # regenerating as before.
    if removed:
        await session.execute(delete(PlanHealth).where(col(PlanHealth.meal_plan_id).in_(removed)))
    generations = (
        await session.execute(
            select(MachineGeneration).where(
                col(MachineGeneration.user_id) == user.id,
                col(MachineGeneration.request_json).is_not(None),
            )
        )
    ).scalars().all()
    for gen in generations:
        stripped = strip_health_fields(gen.request_json)
        if stripped != gen.request_json:
            gen.request_json = stripped
            session.add(gen)
    if user.health_consent_at is not None:
        session.add(
            HealthConsentEvent(
                user_id=user.id, granted=False, version=previous or HEALTH_CONSENT_VERSION
            )
        )
    # The saved profile goes too, whatever HOUSEHOLDS_ENABLED says now: a flag
    # turned off again must not strand data whose consent was withdrawn.
    await session.execute(delete(DietaryProfile).where(col(DietaryProfile.user_id) == user.id))
    # And what they saved about people without an account, who read as unknown
    # until somebody fills them in again.
    await session.execute(
        delete(PersonDiet).where(col(PersonDiet.entered_by_user_id) == user.id)
    )
    user.health_consent_at = None
    user.health_consent_version = None
    session.add(user)
    await session.commit()
    logger.info("health_consent_withdrawn user_id=%s plans_cleared=%s", user.id, changed)
    return changed


async def forget_before_delete(session: AsyncSession, user_id: int) -> int:
    """Clear what deleting this account would leave stored with nothing to read
    it. Staged, just before the delete, after anything that can refuse. Returns
    how many plans were marked ``health_data_removed``.

    The delete cascades this person's planhealth rows, both the ones they entered
    and the ones about them. A plan naming them in ``health_contributors`` then
    reads as lost, and so does one where someone else had only a row about them.
    Lost reads as removed everywhere, yet its other rows would stay stored,
    unread, until their people withdrew or left. So mark those plans removed and
    delete their rows, as a withdrawal does. A plan whose blob carries the data
    with no rows reads as unowned once its creator goes NULL: clear it too.

    Locks the rows of the household's accounts first, as a leave and a join do
    (household.lock_member_rows), and only then touches plans: _hand_over needs
    another member's row, and two deletes that each held their own would
    deadlock."""
    home = select(col(User.household_id)).where(col(User.id) == user_id).scalar_subquery()
    await session.execute(
        select(col(User.id)).where(col(User.household_id) == home).order_by(col(User.id))
        .with_for_update(key_share=True)
    )
    await session.execute(
        select(col(User.id)).where(col(User.id) == user_id).with_for_update()
    )
    # Their unconfirmed plans: listed for nobody once they are gone, yet holding
    # a request (taste preferences, notes) until another member generates.
    # Leaving deletes them too (household.move_to_own_household), and the
    # privacy policy says so for both. One a partner holds stays with the
    # partner: it was a confirmed plan of the shared kitchen, or is theirs.
    await session.execute(
        delete(MealPlan).where(
            or_(
                col(MealPlan.created_by_user_id) == user_id,
                col(MealPlan.unconfirmed_by_user_id) == user_id,
            ),
            unheld_draft(user_id),
        )
    )
    theirs = select(col(PlanHealth.meal_plan_id)).where(
        or_(
            col(PlanHealth.entered_by_user_id) == user_id,
            col(PlanHealth.subject_user_id) == user_id,
        )
    )
    plans = (
        await session.execute(
            select(MealPlan).where(
                or_(col(MealPlan.id).in_(theirs), col(MealPlan.created_by_user_id) == user_id)
            )
        )
    ).scalars().all()
    rows = await plan_health_rows(session, [p.id for p in plans if p.id is not None])
    removed: set[int] = set()
    for plan in plans:
        assert plan.id is not None
        try:
            data = json.loads(plan.request_json)
        except ValueError:
            continue
        if not isinstance(data, dict) or _says_removed(data):
            continue
        plan_rows = rows.get(plan.id, [])
        left = {
            row.entered_by_user_id
            for row in plan_rows
            if user_id not in (row.entered_by_user_id, row.subject_user_id)
        }
        named = data.get(CONTRIBUTORS)
        lost = isinstance(named, list) and any(c not in left for c in named)
        unowned = not plan_rows and plan.created_by_user_id == user_id and _blob_carries(data)
        if lost or unowned:
            cleared = _cleared(plan.request_json, force=True)
            if cleared is not None:
                plan.request_json = cleared
                session.add(plan)
                removed.add(plan.id)
    if removed:
        await session.execute(delete(PlanHealth).where(col(PlanHealth.meal_plan_id).in_(removed)))
    await _hand_over(session, user_id, [r for plan_id, rs in rows.items() if plan_id not in removed for r in rs])
    return len(removed)


async def anyone_lacks_consent(
    session: AsyncSession, household_ids: Sequence[HouseholdId]
) -> bool:
    """Whether someone holding health data on these households' plans, or about
    the people without an account there, has not confirmed the current consent. A
    join shows each side's data to the other, under a text they may not have
    agreed to. A row is whoever it names, and a plan without rows whose blob
    carries the data is its creator's, as in merged_request_json."""
    plans = (
        await session.execute(
            select(
                col(MealPlan.id), col(MealPlan.request_json), col(MealPlan.created_by_user_id)
            ).where(col(MealPlan.household_id).in_(household_ids))
        )
    ).all()
    rows = await plan_health_rows(
        session, [plan_id for plan_id, _, _ in plans if plan_id is not None]
    )
    holders = {
        diet.entered_by_user_id
        for diet in (
            await session.execute(
                select(PersonDiet)
                .join(HouseholdPerson, col(HouseholdPerson.id) == col(PersonDiet.person_id))
                .where(col(HouseholdPerson.household_id).in_(household_ids))
            )
        ).scalars()
        if HealthEntry.of_person(diet).carries()
    }
    for plan_id, request_json, creator in plans:
        if plan_id in rows:
            entries = [HealthEntry.of(row) for row in rows[plan_id]]
            holders |= {who for e in entries if e.carries() for who in e.people()}
        elif creator is not None:
            try:
                data = json.loads(request_json)
            except ValueError:
                continue
            if isinstance(data, dict) and _blob_carries(data):
                holders.add(creator)
    if not holders:
        return False
    lacking = await session.execute(
        select(col(User.id))
        .where(
            col(User.id).in_(holders),
            or_(
                col(User.health_consent_at).is_(None),
                col(User.health_consent_version).is_distinct_from(HEALTH_CONSENT_VERSION),
            ),
        )
        .limit(1)
    )
    return lacking.first() is not None


def _without_contributors(request_json: str, gone: set[int]) -> str:
    """The stored request with these people out of ``health_contributors``. A
    contributor with no row reads as lost, so a plan that should keep working
    must stop naming whoever's rows just went on purpose."""
    try:
        data = json.loads(request_json)
    except ValueError:
        return request_json
    if not isinstance(data, dict) or not isinstance(data.get(CONTRIBUTORS), list):
        return request_json
    data[CONTRIBUTORS] = [c for c in data[CONTRIBUTORS] if c not in gone]
    return json.dumps(data)


async def remove_leaver_health(
    session: AsyncSession, user_id: int, household_id: HouseholdId
) -> int:
    """Take someone leaving a household out of the health data on its plans.
    Staged; the caller holds the kitchen lock and commits. Returns how many plans
    were marked ``health_data_removed``.

    Not what withdrawing does, because they are still staying consented, just
    somewhere else, and the plans stay behind with people who need them:

    - A row about them goes, and they come out of ``health_contributors``, so the
      plan keeps working for whoever stays. Marking it removed would delete every
      row, so one person leaving would stop the other regenerating or repeating
      most shared plans and silence edit warnings about their own allergens.
    - A carrying row they entered about anyone else, a one-off for a child above
      all, may describe someone still eating there. Fail closed: the plan is
      marked removed, and all its rows go, because removed wins in every reader.
    - A blob that still carries the data itself is covered by the consent of the
      member who generated the plan, so it goes the same way (see withdraw).
    - A row carrying nothing just goes, unless it says that the plan is for
      somebody without an account (_hand_over).
    """
    rows = (
        await session.execute(
            select(PlanHealth)
            .join(MealPlan, col(MealPlan.id) == col(PlanHealth.meal_plan_id))
            .where(
                col(MealPlan.household_id) == household_id,
                or_(
                    col(PlanHealth.entered_by_user_id) == user_id,
                    col(PlanHealth.subject_user_id) == user_id,
                ),
            )
        )
    ).scalars().all()
    plans = (
        await session.execute(
            select(MealPlan).where(
                col(MealPlan.household_id) == household_id,
                or_(
                    col(MealPlan.created_by_user_id) == user_id,
                    col(MealPlan.id).in_({row.meal_plan_id for row in rows}),
                ),
            )
        )
    ).scalars().all()
    about_someone_else = {
        row.meal_plan_id
        for row in rows
        if row.subject_user_id != user_id and HealthEntry.of(row).carries()
    }
    removed: set[int] = set()
    for plan in plans:
        assert plan.id is not None
        cleared = _cleared(plan.request_json, force=plan.id in about_someone_else)
        if cleared is not None:
            plan.request_json = cleared
            session.add(plan)
            removed.add(plan.id)
    if removed:
        await session.execute(delete(PlanHealth).where(col(PlanHealth.meal_plan_id).in_(removed)))
    kept = [row for row in rows if row.meal_plan_id not in removed]
    await _hand_over(session, user_id, kept)
    kept = [row for row in kept if user_id in (row.entered_by_user_id, row.subject_user_id)]
    if not kept:
        return len(removed)
    await session.execute(delete(PlanHealth).where(col(PlanHealth.id).in_([r.id for r in kept])))
    # Only who lost their last row here: someone already named with no row is a
    # deleted member, and keeping that plan read as removed is the point.
    still_there = (
        await session.execute(
            select(col(PlanHealth.meal_plan_id), col(PlanHealth.entered_by_user_id)).where(
                col(PlanHealth.meal_plan_id).in_({row.meal_plan_id for row in kept})
            )
        )
    ).all()
    for plan in plans:
        entered = {row.entered_by_user_id for row in kept if row.meal_plan_id == plan.id}
        if plan.id in removed or not entered:
            continue
        gone = entered - {who for plan_id, who in still_there if plan_id == plan.id}
        if gone:
            plan.request_json = _without_contributors(plan.request_json, gone)
            session.add(plan)
    return len(removed)


def profile_read(profile: DietaryProfile | None) -> DietaryProfileRead | None:
    """A saved dietary profile as the API and the export show it; None when the
    person has none."""
    if profile is None:
        return None
    return DietaryProfileRead(
        diet_types=list(profile.diet_types),
        allergens=list(profile.allergens),
        avoid_ingredients=list(profile.avoid_ingredients),
        traces=list(profile.traces),
        updated_at=profile.updated_at,
    )


def kept_traces(sent: list[str] | None, allergens: list[str], saved: Sequence[str]) -> list[str]:
    """The traces to save: as sent, or by a screen that does not know them yet, as
    they were. One tick stands for all the allergies, a new one too."""
    if sent is not None:
        return sent
    return allergens if saved else []


def profile_carries(profile: DietaryProfile | None) -> bool:
    """Whether a saved profile is health data in the consent's sense, the rule
    Generate refuses an eater by ("balanced" alone is not). Reads the stored
    lists without validating them, so a value a later release dropped still
    counts."""
    return profile is not None and _blob_carries(
        {
            "diet_types": list(profile.diet_types),
            "allergens": list(profile.allergens),
            "avoid_ingredients": list(profile.avoid_ingredients),
        }
    )


async def save_profile(
    session: AsyncSession, user: User, body: DietaryProfileBody
) -> DietaryProfile:
    """Save ``user``'s own dietary profile, replacing the one before. Commits.

    Health data in it needs the person's consent as committed NOW, read under
    lock_kitchen, which withdraw() takes too: a withdrawal that committed first
    is seen here, and one that waited for the lock deletes this profile along
    with the rest. Deciding on ``user`` as the request loaded it could save a
    profile after the consent was gone. A profile with nothing but "balanced"
    needs no consent, as a request with nothing more does not."""
    assert user.id is not None
    await lock_kitchen(session, Kitchen.of(user))
    data = body.model_dump(mode="json")
    if _blob_carries(data) and not await _consent_now(session, user):
        raise LocalizedHTTPException(status.HTTP_403_FORBIDDEN, "health_consent_required")
    profile = await session.get(DietaryProfile, user.id)
    data["traces"] = kept_traces(data["traces"], data["allergens"], profile.traces if profile else [])
    if profile is None:
        profile = DietaryProfile(user_id=user.id, **data)
    else:
        profile.diet_types = data["diet_types"]
        profile.allergens = data["allergens"]
        profile.avoid_ingredients = data["avoid_ingredients"]
        profile.traces = data["traces"]
        profile.updated_at = datetime.now(UTC)
    session.add(profile)
    await session.commit()
    logger.info("dietary_profile_saved user_id=%s", user.id)
    return profile


async def delete_profile(session: AsyncSession, user: User) -> None:
    """Delete ``user``'s saved dietary profile, if any. Commits. Allowed with
    HOUSEHOLDS_ENABLED off: removing your own data never waits for a feature."""
    await session.execute(delete(DietaryProfile).where(col(DietaryProfile.user_id) == user.id))
    await session.commit()
