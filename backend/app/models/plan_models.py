from __future__ import annotations

import re
from datetime import date, datetime
from typing import TYPE_CHECKING, Annotated, Final, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    Field,
    JsonValue,
    PrivateAttr,
    ValidationInfo,
    computed_field,
    field_validator,
    model_validator,
)

from app.core.ages import AgeBand, whole_portions
from app.core.dietary import Allergen, DietType
from app.core.meal_types import MealType
from app.core.piece_key import piece_key
from app.core.storage_reference import CookCategory, SourceCode
from app.core.tins import Tin, tin_of

if TYPE_CHECKING:
    from app.models.db_models import MealEntry


def _normalize_canonical_key(v: object) -> object:
    """Normalize a ``canonical_name`` lookup key (mode="before").

    Shared by every model carrying the field so they cannot drift apart. It is a
    LOOKUP KEY, not display text, so case and surrounding whitespace are noise:
    fold them, and collapse an empty result to None so "" and "absent" don't
    become two states the lookup has to handle separately.

    Fence-stripped like the free-text names: the field is reachable from
    CLIENT-submitted PlannedMeals (Cook Now, edit, favorite), not only from LLM
    output, so it gets the same treatment as any other untrusted string.
    """
    if not isinstance(v, str):
        return v
    # _strip_prompt_fence_tags returns a str for a str input.
    cleaned = str(_strip_prompt_fence_tags(v)).strip().lower()
    return cleaned or None


def _strip_prompt_fence_tags(v: object) -> object:
    """Remove < and > from a free-text name (mode="before", so length checks
    apply to the cleaned value).

    These names are templated into LLM prompts wrapped in <user_content> … tags.
    No real food/meal name contains angle brackets, but a value carrying a
    literal </user_content> could forge a break-out of the fence and inject
    instructions. Unlike the sanitize_input fields (whitelist-stripped), these
    have NO character whitelist, so the fence is their only defense — its
    delimiter must be un-forgeable. Names that are only brackets collapse to ""
    and then fail min_length.
    """
    if isinstance(v, str):
        return v.replace("<", "").replace(">", "")
    return v


# The free-text list fields that run through `sanitize_input`. Named once and
# splatted into the @field_validator so the decorator and the guard test in
# test_plan_models.py cannot drift apart.
#
# EVERY field listed here MUST declare its own max_length — that declaration is
# what caps how many entries survive sanitisation (see _declared_max_items).
_MEAL_PLAN_SANITIZED_FIELDS = (
    "taste_preferences",
    "avoid_ingredients",
    "ingredients_to_use",
    "past_meals",
)
_SINGLE_RECIPE_SANITIZED_FIELDS = (
    "taste_preferences",
    "avoid_ingredients",
    "ingredients_to_use",
)

_TASTE_FIELDS = ("breakfasts", "lunches", "dinners", "likes")

# Fallback only for a field that somehow declares no max_length; the guard test
# fails the build before that can reach production.
_DEFAULT_SANITIZED_MAX_ITEMS = 20


def _declared_max_items(model: type[BaseModel], field_name: str | None) -> int:
    """How many entries a sanitised list field keeps, read off its OWN
    ``max_length``.

    `sanitize_input` runs ``mode="before"``, i.e. BEFORE pydantic evaluates
    ``max_length``. So whatever this returns is the real, effective bound and
    the declared one can never fire. Reading the declaration back is what keeps
    the two from disagreeing: they used to, and a hardcoded ``[:20]`` silently
    dropped items 21-50 of every ``avoid_ingredients`` list, which declares 50.
    """
    if field_name is None:  # pragma: no cover — pydantic always supplies it
        return _DEFAULT_SANITIZED_MAX_ITEMS
    for meta in model.model_fields[field_name].metadata:
        max_length = getattr(meta, "max_length", None)
        if max_length is not None:
            return int(max_length)
    return _DEFAULT_SANITIZED_MAX_ITEMS


#: What a sentence may be made of. No < > { } | ` $ \\: it goes into the prompt.
_NOT_IN_A_SENTENCE = re.compile(r"[^\w\s\-,.!?()'\"/]")
#: A wish is a sentence, as long as the note of Cook Now.
_MAX_WISH = 200

#: Not "M&Ms".
_TWO_FOODS = re.compile(r"(?<=\w{3})\s*[,/&+]\s*(?=\w{3})")


def _sanitized_strings(
    model: type[BaseModel], v: object, field_name: str | None
) -> list[str]:
    """The body of every free-text list's ``mode="before"`` validator, so a fix
    lands in all of them (it was once copied, and a fix to one copy was half a
    fix).

    A mode="before" validator receives the raw request body value, so it must
    not assume a list. Iterating blind raised TypeError on a scalar, and
    pydantic converts only ValueError/AssertionError into a 422, so TypeError
    escaped as a 500. A bare string IS iterable, so it never crashed; it
    silently became one entry per character."""
    if v is None:
        return []
    if not isinstance(v, list):
        raise ValueError("must be a list of strings")
    cleaned: list[str] = []
    for item in v:
        if not isinstance(item, str):
            continue
        if field_name == "taste_preferences":
            # Cut, not dropped: "please don't put any mushrooms in it, we can't stand them" was
            # ignored without a word, and so was an allergy said as politely.
            if clean := _NOT_IN_A_SENTENCE.sub("", item)[:_MAX_WISH].strip():
                cleaned.append(clean)
            continue
        if len(item) > 50:
            continue
        # Unicode-aware whitelist: keep letters (incl. Czech/European
        # diacritics), digits, spaces, and a small set of harmless punctuation.
        # Still blocks prompt-injection vectors like { } < > | ` $ \ / etc.
        # "cibule/česnek" are two foods to avoid; as one entry the line below would make them one word.
        for part in _TWO_FOODS.split(item) if field_name == "avoid_ingredients" else [item]:
            if clean := re.sub(r"[^\w\s\-,.]", "", part, flags=re.UNICODE).strip():
                cleaned.append(clean)
    return cleaned[: _declared_max_items(model, field_name)]


def _hide_array_bounds(schema: dict[str, JsonValue]) -> None:
    """Keep ``maxItems``/``minItems`` out of the EMITTED JSON schema. Pydantic
    still enforces the bound — only what we hand the LLM changes.

    Gemini compiles ``response_schema`` into a constrained decoder. An array
    length limit on a list of OBJECTS multiplies out against every bound inside
    those objects, and past some threshold the whole request is rejected with
    400 INVALID_ARGUMENT / "The specified schema produces a constraint that has
    too many states for serving". That is a SERVING-SIDE limit: on 2026-08-02 it
    took out every generation path in prod (/api/plan and /api/recipe/generate,
    both models in the chain) with no deploy of ours — Google tightened it under
    a schema that had been working. Measured against the live API, dropping just
    these two keys is what brings the schema back under the limit; the string
    and integer bounds are affordable and stay visible.

    The bounds exist for the CLIENT-write paths (Cook Now posts a whole
    PlannedMeal — see IngredientAmount), and validation there is untouched. LLM
    output never came near 40 ingredients / 50 steps, so nothing is lost by not
    stating them in the prompt schema.

    Apply to every bounded list on a model that can be an LLM ``response_model``
    — ``test_llm_schemas.py`` fails the build if one is missed.
    """
    schema.pop("maxItems", None)
    schema.pop("minItems", None)


# Calendar scheduling bounds. A plan can be dated a little into the past (you can
# backfill a plan you already started cooking) or the future, but a start_date
# outside a wide, sane window is a typo / overflow / abuse that would junk the
# calendar view — reject it at the API boundary.
_MIN_PLAN_YEAR = 2020
_MAX_PLAN_YEARS_AHEAD = 5


def validate_plan_start_date(v: date | None) -> date | None:
    """Reject clearly-bogus plan start dates. Leap-safe (compares the year, not a
    year-shifted date). ``None`` is always allowed — it means "unscheduled"."""
    if v is None:
        return None
    max_year = date.today().year + _MAX_PLAN_YEARS_AHEAD
    if not (_MIN_PLAN_YEAR <= v.year <= max_year):
        raise ValueError(
            f"start_date year must be between {_MIN_PLAN_YEAR} and {max_year}"
        )
    return v


# --- Dietary restrictions & allergens (slice 1: schema + backward-compat) ---
#
# A user can legitimately stack several dietary patterns and declare all 14 EU
# allergens, but an unbounded list is hostile input (each value is persisted and,
# in later slices, rendered into the prompt) — so bound both at the API boundary.
# The diet cap is the FULL offered vocabulary (every enum member), so selecting
# every diet the multi-select UI renders always validates; it is derived, not a
# magic number, so it can never drift below the vocabulary and 422 a legal combo.
# max_length is checked pre-dedup, so a duplicate-spam list (["vegan"] * 1000)
# still exceeds it and is rejected — the list stays bounded.
_MAX_DIET_TYPES = len(DietType)
_MAX_ALLERGENS = 20  # EU-14 is the real ceiling; small headroom, still bounded.


def _dedup_preserve_order[T](values: list[T]) -> list[T]:
    """De-duplicate keeping first-seen order (StrEnum members are hashable)."""
    seen: set[T] = set()
    out: list[T] = []
    for v in values:
        if v not in seen:
            seen.add(v)
            out.append(v)
    return out


def _reconcile_diet_fields(
    diet_type: DietType | None, diet_types: list[DietType],
) -> tuple[DietType | None, list[DietType]]:
    """Bridge the legacy single ``diet_type`` and the combinable ``diet_types``.

    The canonical field going forward is the *set* ``diet_types``; the prompt
    template still reads a single ``diet_type`` (the prompt redesign is a later
    slice), so the two must stay consistent:

    - A legacy request / stored blob carrying only ``diet_type`` (no
      ``diet_types``) is widened to ``diet_types=[diet_type]`` — degrade-on-read,
      the same shape leftovers uses for ``response_json``.
    - When ``diet_types`` is supplied it is AUTHORITATIVE (a client sending both
      keeps ``diet_types`` and has ``diet_type`` overwritten to match):
      order-preserving de-dup, then ``diet_type`` is mirrored to its first
      element so the unchanged template renders exactly what it did before.
    """
    if not diet_types and diet_type is not None:
        diet_types = [diet_type]
    else:
        diet_types = _dedup_preserve_order(diet_types)
    return (diet_types[0] if diet_types else None), diet_types


# What a fridge date is (StockItem.date_kind): printed on the pack, or our
# estimate. None is legacy or unknown, and counts as use_by everywhere.
DateKind = Literal["use_by", "best_before", "estimated_table", "estimated_ai"]

# The unit a fridge item is shown and typed in (StockItem.unit): grams, ml (the
# grams number, 1 ml = 1 g) or pieces of piece_grams each. Display only: every
# calculation reads quantity_grams.
FridgeUnit = Literal["g", "ml", "ks"]
# A piece heavier than this is a misread, not a piece (a whole ham is ~5 kg).
MAX_PIECE_GRAMS: Final = 5000.0
# A piece lighter than this is a misread count (a peppercorn is ~0.05 g, but
# nobody counts those): a scan under it falls back to grams.
MIN_PIECE_GRAMS: Final = 0.1


def _is_none(value: object) -> bool:
    return value is None


class StockItemDTO(BaseModel):
    # Client-controlled on PUT /fridge and POST /fridge/merge, and each name is
    # templated into the LLM system prompt — so bound it like the other hostile-
    # input string paths (IngredientAmount/PlannedMeal). `ge=0` + allow_inf_nan
    # reject negative / NaN / inf (NaN would otherwise slip past the `qty <= 0`
    # persist filter). Deliberately NO upper cap: this DTO is also reconstructed
    # internally from summed quantities (merge, restore) which can legitimately
    # exceed any single-value cap — a cap there would 500 an ordinary merge.
    name: str = Field(..., min_length=1, max_length=100)
    quantity_grams: float = Field(..., ge=0, allow_inf_nan=False)
    need_to_use: bool = Field(default=False)
    expiration_date: date | None = None
    # A missing key (a client from before the field) keeps the stored kind on
    # PUT, an explicit null clears it: see replace_fridge_items. With no date
    # there is nothing for a kind to describe, so it is dropped.
    date_kind: DateKind | None = None
    # A missing `unit` key (a client from before the field) keeps the stored
    # unit and piece weight on PUT, like date_kind: see replace_fridge_items.
    unit: FridgeUnit = "g"
    # Grams of one piece: required for "ks", dropped for "g" and "ml".
    piece_grams: float | None = Field(
        default=None, gt=0, le=MAX_PIECE_GRAMS, allow_inf_nan=False
    )
    # The day the pack was opened, None for a closed one (docs/opened-packs.md).
    # A missing key keeps the stored day on PUT, like date_kind.
    opened_on: date | None = None
    # Grams of one pack of the row, None when nobody knows. A missing key keeps
    # the stored size on PUT.
    pack_grams: float | None = Field(default=None, ge=1, allow_inf_nan=False)
    # StockItem.id, round-tripped GET -> edit -> PUT so fridge_service can match
    # an incoming item back to the row it came from even if name/expiration_date
    # (its only other identity) changed in the same edit — see
    # replace_fridge_items. Purely an optimistic hint: it's only ever looked up
    # against the CALLING user's own rows, so a client sending a stale, forged,
    # or another user's id just misses the lookup (falls back to no match) —
    # never a cross-user read. None for a not-yet-persisted (add-mode) item.
    id: int | None = None

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        return _strip_prompt_fence_tags(v)

    @model_validator(mode="after")
    def _no_kind_without_a_date(self) -> StockItemDTO:
        # Only assigned when set: an assignment marks the field as sent, and a
        # field an older client never sent must stay unsent (replace_fridge_items).
        if self.expiration_date is None and self.date_kind is not None:
            self.date_kind = None
        return self

    @model_validator(mode="after")
    def _piece_weight_only_for_pieces(self) -> StockItemDTO:
        # Pieces are shown as quantity_grams / piece_grams, so "ks" without a
        # weight has nothing to count by. A weight on g or ml means nothing.
        if self.unit == "ks" and self.piece_grams is None:
            raise ValueError("unit 'ks' needs piece_grams")
        if self.unit != "ks" and self.piece_grams is not None:
            self.piece_grams = None
        return self


class FridgeItemDTO(StockItemDTO):
    """A fridge row as the server answers it. Never read from a client: PUT and
    merge take StockItemDTO, so a row sent back loses this."""

    # How much of the row the meals still to cook will use
    # (app.services.planned_food). quantity_grams is all of it: what is at home.
    planned_grams: float = 0.0

    @computed_field(exclude_if=_is_none)  # type: ignore[prop-decorator]
    @property
    def tin(self) -> Tin | None:
        return tin_of(self.name)


class PantryStapleDTO(BaseModel):
    """A single "always have" pantry-staple name (salt, oil, flour…).

    Client-controlled on PUT /staples. Bounded + fence-stripped like the other
    user-authored name paths (StockItemDTO/IngredientAmount): a staple name isn't
    templated into a prompt today, but it is stored user input, so it gets the
    same defensive treatment rather than trusting it by omission. Name-only — the
    quantity/expiry that make a fridge item are meaningless for a staple.
    """
    name: str = Field(..., min_length=1, max_length=100)

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        return _strip_prompt_fence_tags(v)


class WasteEntryDTO(BaseModel):
    """One "where did this go?" answer, as posted to POST /fridge/waste.

    Client-controlled, so bounded and fence-stripped exactly like StockItemDTO
    (whose shape this mirrors — the item is a fridge item that just left).

    ``reason`` and ``source`` are Literals here and loose ``str`` columns on
    WasteRecord, and that split is on purpose: the DB stays migration-free when
    a fourth disposition appears, while the API boundary — the only place
    untrusted input is actually stopped — still refuses anything outside the
    known set with a 422 rather than writing a junk value nobody can query.
    ``still_fine`` is that extensibility already being spent once, and it needed
    no migration exactly as designed.

    ``still_fine`` means the item reached its expiry date and the user says it
    is fine to keep — so it is NOT waste, and the row exists as the DENOMINATOR.
    "5 items binned" is uninterpretable on its own; "5 binned, 12 outlived their
    date" is the shelf-life signal, and it is the only feedback that ever
    reaches the scan estimates: the LLM's ``shelf_life_days`` guess in
    receipt_scan.jinja and the FoodKeeper table, told apart by ``date_kind``.
    """

    name: str = Field(..., min_length=1, max_length=100)
    quantity_grams: float = Field(..., ge=0, allow_inf_nan=False)
    # The item's expiration date at the moment it left the fridge, when it had
    # one. Kept (rather than a "was expired" bool) so the gap against the write
    # time survives — see WasteRecord for what that gap is for.
    expiration_date: date | None = None
    # The item's date kind as it left (see WasteRecord.date_kind).
    date_kind: DateKind | None = None
    reason: Literal["thrown_out", "eaten", "still_fine"]
    source: Literal["fridge_delete", "finish_plan"]

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        return _strip_prompt_fence_tags(v)

    @model_validator(mode="after")
    def _reason_fits_source(self) -> WasteEntryDTO:
        """Reject dispositions the surface that claims them cannot produce.

        The fridge remove dialog only ever offers "ate it / threw it out" — an
        item that is *still fine* is not being removed at all, so there is no
        such answer to give there. Enforced rather than merely documented: a
        comment saying "still_fine only comes from finish_plan" is a claim a
        future reader would trust, and an unenforced claim about data is how a
        query written against it silently returns the wrong thing.
        """
        if self.reason == "still_fine" and self.source != "finish_plan":
            raise ValueError(
                'reason "still_fine" is only valid from source "finish_plan"'
            )
        return self


class WasteRecordedResponse(BaseModel):
    """How many WasteRecord rows POST /fridge/waste actually wrote.

    ``recorded`` is NOT simply ``len(payload)``: a user with waste tracking
    switched off gets ``0`` for a non-empty post, because the preference is
    enforced server-side. Returning the real count rather than 204 is what makes
    that gate observable — to a test, and to a client that would otherwise have
    no way to tell "stored" from "silently dropped".
    """

    recorded: int


class RestockStatus(BaseModel):
    """GET /fridge/restock: whether to ask this person once to start the
    fridge list fresh (docs/restock-design.md). ``days_since_write`` is how
    long the household's list has gone unchanged, for the question's wording;
    None when the server has no write to count from."""

    due: bool
    days_since_write: int | None = None


class MealsAtHome(BaseModel):
    """GET /fridge/meals: roughly how many whole meals the food at home is
    enough for (app/services/stock_meals.py), said beside "only from what I
    have" before a plan is made from it."""

    meals: int


#: 1 = Monday, as date.isoweekday counts.
_Weekdays = Annotated[list[Annotated[int, Field(ge=1, le=7)]], Field(max_length=7), AfterValidator(lambda v: sorted(set(v)))]


class QuickMeals(BaseModel):
    """The days on which a meal should be quick (services/tastes.minutes_for says how quick)."""

    breakfasts: _Weekdays = Field(default_factory=list)
    lunches: _Weekdays = Field(default_factory=list)
    dinners: _Weekdays = Field(default_factory=list)


class Tastes(BaseModel):
    """What a person said they like to eat, asked once after sign-up and
    editable in Settings. A taste, not a menu and not a constraint: diets and
    allergies have their own fields, behind their own consent."""

    breakfasts: list[str] = Field(default_factory=list, max_length=10)
    lunches: list[str] = Field(default_factory=list, max_length=10)
    dinners: list[str] = Field(default_factory=list, max_length=10)
    likes: list[str] = Field(default_factory=list, max_length=10, description="Cuisines and ways of eating.")
    #: None where nobody asked for a quick meal on any day.
    quick: QuickMeals | None = None

    @field_validator("quick")
    @classmethod
    def _none_when_empty(cls, v: QuickMeals | None) -> QuickMeals | None:
        return v if v and (v.breakfasts or v.lunches or v.dinners) else None

    @field_validator(*_TASTE_FIELDS, mode="before")
    @classmethod
    def sanitize_input(cls, v: object, info: ValidationInfo) -> list[str]:
        return _dedup_preserve_order(_sanitized_strings(cls, v, info.field_name))

    @staticmethod
    def lists_for(slot: str) -> tuple[Literal["breakfasts", "lunches", "dinners"], ...]:
        """Which lists are about a meal of this kind (a MealType value)."""
        if slot.endswith("breakfast") or slot == "brunch":
            return ("breakfasts",)
        if slot.endswith("lunch"):
            return ("lunches",)
        if slot.endswith("dinner"):
            return ("dinners",)
        return ("lunches", "dinners") if slot == "main_course" else ()

    def dishes_for(self, slot: str) -> list[str]:
        """The favourites that suit it."""
        return _dedup_preserve_order([dish for name in self.lists_for(slot) for dish in getattr(self, name)])

    def said(self) -> bool:
        return bool(self.breakfasts or self.lunches or self.dinners or self.likes or self.quick)


class WhoEats(BaseModel):
    """Who a plan or a recipe is for: the ``eaters`` among the household's members
    and the saved ``people`` without an account, by id. A missing list means
    everybody there is (health_consent._eaters), so a client that knows nothing
    of one leaves nobody's allergies out.

    The ids never go into the stored request, the prompt or telemetry (exclude).
    The lists are capped at how many of each a household can have."""

    eaters: list[int] | None = Field(default=None, max_length=6, exclude=True)
    people: list[int] | None = Field(default=None, max_length=10, exclude=True)

    @model_validator(mode="after")
    def _somebody_eats(self) -> Self:
        """Cooking for nobody would check against nobody's allergies."""
        if self.eaters == [] and not self.people:
            raise ValueError("somebody has to eat")
        return self


class MealPlanRequest(WhoEats):
    """Request for planning meals (potentially multiple days, one day per LLM call)."""
    stock_items: list[StockItemDTO] = Field(
        default_factory=list,
        description="Current fridge/pantry state in grams per ingredient.",
    )
    taste_preferences: list[str] = Field(
        default_factory=list,
        max_length=20,
        description="Tags like 'spicy', 'asian', 'comfort', 'light', 'vegetarian'.",
    )
    avoid_ingredients: list[str] = Field(
        default_factory=list,
        max_length=50,
        description="Ingredients that must not be used (allergies, dislikes).",
    )
    ingredients_to_use: list[str] = Field(
        default_factory=list,
        max_length=20,
        description="Priority ingredients the user wants used in this plan run; treated with urgency.",
    )
    # Legacy single-select diet — KEPT as a backward-compat mirror of
    # diet_types[0] (see _reconcile_diet). It is still what the current frontend
    # sends and what old request_json blobs carry; as of the slice-3 prompt
    # redesign, generation reads the combinable diet_types / allergens via the
    # reference layer, NOT this mirror. Widened from the original 6-value Literal
    # to the full DietType set — a superset, so every stored value still validates.
    diet_type: DietType | None = None
    # Combinable dietary patterns — the canonical field going forward. Empty by
    # default; a legacy diet_type is folded in here by _reconcile_diet.
    diet_types: list[DietType] = Field(
        default_factory=list,
        max_length=_MAX_DIET_TYPES,
        description="Combinable dietary patterns (e.g. vegan, gluten_free, keto).",
    )
    # Structured, safety-critical allergen declarations — DELIBERATELY distinct
    # from the free-text taste `avoid_ingredients` list (an allergy is a hard
    # constraint, not a preference). Persisted now; the prompt + deterministic
    # output screen that consume it are later slices — nothing filters on it yet.
    allergens: list[Allergen] = Field(
        default_factory=list,
        max_length=_MAX_ALLERGENS,
        description="EU-14 major allergens the user must avoid (hard constraint).",
    )
    # Those of the allergens of which even traces matter (PlanHealth.traces). The
    # model is not told: neither it nor a check can see a trace.
    traces: list[Allergen] = Field(default_factory=list, max_length=_MAX_ALLERGENS)
    # Server-set: True once diets, allergens and ingredients to avoid were
    # removed from this STORED request (consent withdrawn or never given; see
    # app.services.health_consent). Regenerating such a plan would ask the
    # model for meals with no allergy constraints, so regenerate refuses it,
    # and repeat too: the copied meals could not be screened against any. A
    # client setting it only blocks regenerating or repeating its own new plan.
    health_data_removed: bool = False
    # Server-set, from the people ticked: the youngest child at the table. An age
    # is no health data, so it is stored with the plan and stays after a
    # withdrawal. A client setting it only makes its own plan stricter.
    child_age: AgeBand | None = None
    # Server-set, from the same people: how many grown-up portions they eat of a dish
    # together, when a child among them makes it another number than people_count.
    # For the figures and for a dish of two meals. A client setting it only changes
    # those of its own plan.
    portions: float | None = Field(default=None, gt=0, le=10)
    # What the person making this plan likes (User.tastes). Server-owned: the
    # endpoint overwrites what a client sends. Never stored with the plan
    # (exclude), which others in the household share: the privacy policy says
    # that everyone's preferences stay their own.
    tastes: Tastes | None = Field(default=None, exclude=True)
    # The calendar day of the first day this asks for, where the plan has one.
    # Server-owned too, and kept with the plan as MealPlan.start_date.
    first_day: date | None = Field(default=None, exclude=True)
    meals_per_day: int = Field(
        ge=1,
        le=6,
        default=3,
        description="Number of meals to plan per day.",
    )
    people_count: int = Field(
        ge=1,
        le=10,
        default=2,
        description="Number of people to plan the meals for.",
    )
    past_meals: list[str] = Field(
        default_factory=list,
        # Declared explicitly because the sanitiser reads its cap from here.
        # It was already capped at 20 in practice by the old hardcoded slice —
        # this states the bound rather than changing it.
        max_length=20,
        description="Meal names eaten recently (to avoid similar dishes).",
    )
    # "auto" lets the server link a later light meal to an earlier batch-friendly
    # one ("cook a bigger dinner, eat it as tomorrow's lunch").
    #
    # This model is bound straight from the public POST /api/plan body, so the
    # value a client sends here is NOT trusted: the endpoint overwrites it from
    # settings.leftovers_enabled, the same way it overwrites include_spices and
    # the locale fields. That is what makes the rollout gate real rather than
    # advisory — otherwise anyone reading the auto-generated schema could opt
    # into the feature before it is finished.
    #
    # The LLM never sees this and never authors a link (see
    # app/services/leftovers.py).
    leftover_policy: Literal["none", "auto"] = Field(
        default="none",
        description="Whether the server may plan leftover meals for this plan.",
    )

    language: str = Field(
        default="English",
        description="Language for all LLM output (meal names, steps, ingredient names). "
        "Server-owned: the app's when the plan is made, kept with the plan.",
    )

    country: str | None = Field(
        default=None,
        description="User country for ingredient availability and local recipes.",
    )

    measurement_system: Literal["none", "metric", "imperial"] = Field(
        default="metric",
        description="Preferred measurement system for step wording only. JSON quantities must stay grams.",
    )

    variability: Literal["traditional", "experimental"] = Field(
        default="traditional",
        description="Recipe style preference.",
    )

    include_spices: bool = Field(
        default=True,
        description="Whether spices/seasonings should appear in ingredients & shopping list.",
    )

    stock_only: bool = Field(
        default=False,
        description="When true, only fridge/pantry ingredients may be used — no shopping.",
    )

    # Which meals of a plan stock_only is about: per day the 0-based slots, e.g.
    # today's breakfast and lunch, before the shopping comes. None = all of them.
    # A slot the plan does not have is ignored, and so is all of it without stock_only.
    home_meals: list[Annotated[list[Annotated[int, Field(ge=0, lt=8)]], Field(max_length=8)]] | None = Field(
        default=None, max_length=7,
    )

    # Per-day meal-slot override. Outer list = one entry per day; inner list =
    # the ordered MealType slots for that day (1-8 entries). When supplied it
    # takes precedence over both the user's saved default_day_layout and the
    # legacy meals_per_day counter. Outer-list length is reconciled against the
    # `days` query param at the endpoint layer.
    day_layouts: list[list[MealType]] | None = Field(
        default=None,
        max_length=7,
    )

    def cooked_for(self, meals: int) -> int:
        """How many people a dish is cooked for that makes ``meals`` meals. Of the
        exact portions, or a small child is a whole person in two dinners."""
        return whole_portions((self.portions or self.people_count) * meals)

    @property
    def from_home_only(self) -> bool:
        """Every meal was asked for from home, so a dish that needs shopping starts from there too."""
        return self.stock_only and self.home_meals is None

    #: The names of everything at home, where stock_items is only a part of it. Never in a prompt.
    _at_home: tuple[str, ...] = PrivateAttr(default=())

    def has_at_home(self, items: list[StockItemDTO]) -> None:
        self._at_home = tuple(item.name for item in items)

    @property
    def owned(self) -> list[str]:
        """What is at home, for the rules that read a finished dish (which oil to fry in, dry
        beans or a tin)."""
        return [*dict.fromkeys([*self._at_home, *(item.name for item in self.stock_items)])]

    @property
    def youngest(self) -> AgeBand | None:
        """Whose rules every dish has to keep (app.core.ages). The ONE place that
        reads the baby food diet and the ages together: ask this, never the diets."""
        return AgeBand.BABY if DietType.BABY_FOOD in self.diet_types else self.child_age

    @field_validator("day_layouts")
    @classmethod
    def validate_day_layouts(
        cls, v: list[list[MealType]] | None,
    ) -> list[list[MealType]] | None:
        if v is None:
            return None
        for i, day in enumerate(v):
            if not 1 <= len(day) <= 8:
                raise ValueError(
                    f"day_layouts[{i}] must have between 1 and 8 slots, got {len(day)}",
                )
        return v

    @field_validator(*_MEAL_PLAN_SANITIZED_FIELDS, mode="before")
    @classmethod
    def sanitize_input(cls, v: object, info: ValidationInfo) -> list[str]:
        return _sanitized_strings(cls, v, info.field_name)

    @model_validator(mode="after")
    def _reconcile_diet(self) -> MealPlanRequest:
        # Keep the legacy single `diet_type` and the combinable `diet_types` in
        # sync, and de-dup the allergen set. See _reconcile_diet_fields.
        self.diet_type, self.diet_types = _reconcile_diet_fields(
            self.diet_type, self.diet_types,
        )
        self.allergens = _dedup_preserve_order(self.allergens)
        self.traces = [a for a in self.allergens if a in self.traces]
        return self


class IngredientAmount(BaseModel):
    """Amount of a single ingredient, expressed in grams."""
    # Bounds: Cook Now (Phase 4+) accepts PlannedMeal from the client. These
    # caps prevent a crafted request from stuffing the indexed MealEntry.name
    # column or meal_json blob with unbounded data.
    name: str = Field(..., max_length=100,
                      description="The canonical name of the ingredient (e.g., 'chicken breast').")
    # allow_inf_nan=False, matching StockItemDTO/ScannedItemDTO above. Without it
    # NaN passes validate_realistic_amount outright — NaN <= 0 and NaN > 30000
    # are BOTH False — and then poisons the FIFO debit: allocate_fifo computes
    # min(NaN, batch) = NaN, and the cook's `> 0` filter drops the
    # whole batch, silently deleting the user's stock with a 200 response.
    # Verified reachable: json.loads (Starlette's body parser) accepts a bare NaN
    # literal, so any client-write path carrying an IngredientAmount could send
    # one — MealEditRequest, CookRecipeRequest.recipe, FavoriteRecipeRequest.recipe.
    quantity_grams: float = Field(..., allow_inf_nan=False,
                                  description="The weight in grams. If the recipe uses volume (cups), estimate the weight.")
    is_spice: bool = Field(default=False, description="True for spices/herbs/seasonings when include_spices is off.")
    # Lookup key for the frontend's piece-weight table, so a countable
    # ingredient can be shown as "2 pcs" instead of "120 g".
    #
    # It exists because `name` is written in the USER'S language (see the
    # meal-plan prompt's "ALL output text ... in {{ language }}" rule), so a
    # table keyed on names would only ever work for English speakers. This is a
    # stable ENGLISH key the model supplies alongside the localized name.
    #
    # The model proposes a NAME, never a count: the count is derived
    # deterministically from `quantity_grams` and a curated, sourced weight
    # table, and an unrecognised key simply falls back to grams. That keeps a
    # hallucinated value from ever becoming a number the user reads.
    #
    # Optional and nullable: an unknown food stays in grams. A food we know gets
    # its key from our own table, whatever the model said (``_count_what_we_know``).
    canonical_name: str | None = Field(
        default=None,
        max_length=60,
        description=(
            "Lowercase SINGULAR English name for countable whole items only "
            "(e.g. 'egg', 'onion', 'lemon'). Omit for anything not counted in "
            "whole units (flour, milk, rice, minced meat)."
        ),
    )

    # English name of the ingredient, for the ALLERGEN SCREEN, and the key the
    # nutrition figures and the cook-mode temperature lines match on for a plan
    # in a language other than English or Czech.
    #
    # Deliberately separate from `canonical_name` even though both are English.
    # They have opposite scopes and merging them breaks one of the two:
    #   - `canonical_name` is a piece-weight lookup key, emitted ONLY for
    #     countable whole items and omitted for flour/milk/minced meat. Widening
    #     it to everything would make the model emit "sausage" for sausage meat
    #     and the UI would show "3 pcs" of it.
    #   - `name_en` must cover EVERY ingredient, and the ones it matters most for
    #     are exactly the bulk ones canonical_name omits — milk, flour, cheese.
    #
    # Why it exists: `name` is written in the USER'S language (the prompt's "ALL
    # output text ... in {{ language }}" rule) while the allergen term lists in
    # dietary_reference.py are English. Without an English name the deterministic
    # screen matches nothing for a Czech or German user — it silently degrades to
    # prompt-only avoidance, and the fail-closed 422 can never fire. That was
    # live for every non-English account until this field landed.
    #
    # The model only ever TRANSLATES here; it never decides safety. A missing or
    # blank value on a non-English plan is treated as UNSCREENABLE and rejected
    # by the screen, so an omission fails closed rather than passing silently.
    name_en: str | None = Field(
        default=None,
        max_length=100,
        description=(
            "The ingredient's plain ENGLISH name, always lowercase, for every "
            "ingredient, whatever language the rest of the output is in "
            "(e.g. name='mléko' -> name_en='milk'). Never shown to the user."
        ),
    )

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        # Ingredient names render into fenced LLM prompts (frozen_meals, stock).
        return _strip_prompt_fence_tags(v)

    @field_validator("canonical_name", "name_en", mode="before")
    @classmethod
    def _normalize_canonical(cls, v: object) -> object:
        # Same treatment for both: lookup keys, not display text — case-folded,
        # whitespace-trimmed, ""→None so "blank" and "absent" are one state, and
        # fence-stripped because client-write paths can reach these fields too.
        return _normalize_canonical_key(v)

    @field_validator("quantity_grams")
    @classmethod
    def validate_realistic_amount(cls, v: float) -> float:
        if v <= 0:
            raise ValueError("Quantity must be positive.")
        # Raised 10kg -> 30kg for batch cooking: a leftover means its source meal
        # is cooked at 2-3x portions, and 6 people x 3 portions of a staple
        # (potatoes, rice) clears 10kg per item easily. At the old cap that
        # 500'd the whole plan endpoint. The validator's real job is catching a
        # hallucinated `quantity_grams: 50000`, and 30kg still does that.
        if v > 30000:
            raise ValueError("Quantity is unrealistically high (>30kg). Verify units.")
        return v

    @model_validator(mode="after")
    def _count_what_we_know(self) -> Self:
        # Here and not where a recipe is made, so that stored plans and what
        # somebody typed in are counted too.
        self.canonical_name = piece_key(self.name, self.name_en) or self.canonical_name
        return self

    # The usual tin of a tinned food, so that every screen can say "2 cans
    # (480 g drained)". Only ever sent: worked out from the name on each read,
    # not part of what the model fills in, and absent for every other food.
    @computed_field(exclude_if=_is_none)  # type: ignore[prop-decorator]
    @property
    def tin(self) -> Tin | None:
        return tin_of(self.name, self.name_en)


class ShoppingListItem(BaseModel):
    """One line of a plan's shopping list: how much of an ingredient to BUY.

    Deliberately NOT IngredientAmount. This is an AGGREGATE — one ingredient
    summed across every meal in the plan, minus what the fridge already holds —
    so IngredientAmount's per-meal sanity cap does not apply. A legitimate
    multi-day plan can need more than 30kg of one staple, and batch cooking
    (what leftovers are for) makes that likelier.

    Applying the per-meal cap here isn't merely wrong, it's UNRECOVERABLE. The
    shopping list is serialized into MealPlan.response_json, and every read
    re-validates that blob from raw JSON — so a cap violation wouldn't fail at
    generation, it would make the stored plan permanently unopenable (500 from
    get_plan_detail, with no way to edit it back into range). That is precisely
    the failure mode the leftovers design avoids elsewhere by validating on
    write and degrading on read. Bypassing validation at construction time does
    NOT help: Pydantic only skips re-validation for live model instances, never
    for the JSON round-trip.

    Same call StockItemDTO already documents for itself, for the same reason.

    Still bounded where bounding matters: the name is length-capped and
    fence-stripped like every other LLM/client-facing string, and the quantity
    must be a positive real (allow_inf_nan=False keeps NaN out of the
    arithmetic — see IngredientAmount for what NaN does to the fridge).

    Wire-compatible with the old shape: blobs written when this was an
    IngredientAmount carry an extra `is_spice` key, which Pydantic ignores.
    """
    name: str = Field(..., max_length=100)
    quantity_grams: float = Field(..., gt=0, allow_inf_nan=False)
    # Carried through aggregation from the meals' IngredientAmounts so the
    # shopping list can read "8 eggs" instead of "480 g" — the surface where a
    # piece count is most useful. See IngredientAmount.canonical_name.
    canonical_name: str | None = Field(default=None, max_length=60)
    # Says "canned" where the name does not ("kukuřice"), so that the list and
    # the recipe count the same tins. Kept only for a tinned food.
    name_en: str | None = Field(default=None, max_length=100, exclude_if=_is_none)

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        return _strip_prompt_fence_tags(v)

    @field_validator("canonical_name", "name_en", mode="before")
    @classmethod
    def _normalize_canonical(cls, v: object) -> object:
        return _normalize_canonical_key(v)

    @computed_field(exclude_if=_is_none)  # type: ignore[prop-decorator]
    @property
    def tin(self) -> Tin | None:
        return tin_of(self.name, self.name_en)


class KeepTime(BaseModel):
    """How long an unopened food usually keeps in a fridge, from USDA
    FoodKeeper (storage_reference.FridgeTime), only when the table gives it
    in days or weeks. The client adds ``low_days`` to its own today: the
    user's calendar day, not the server's UTC one."""
    low: int
    high: int
    unit: Literal["Days", "Weeks"]
    low_days: int


class SharedShoppingItem(ShoppingListItem):
    """A line with the time its food keeps in the fridge, so that what was
    bought goes in there with a date and without a request for every line."""
    keeps: KeepTime | None = Field(default=None, exclude_if=_is_none)


class SharedShoppingList(BaseModel):
    """The household's one shopping list (Q86, app.services.shopping): what the
    uncooked meals of its confirmed, unfinished plans still need, and the lines
    ticked off, named as `items` names them, so the client matches them to its
    rows without normalising anything."""
    ticked: list[str]
    items: list[SharedShoppingItem]
    # As MealPlanResponse.traces, for all of those plans.
    traces: list[Allergen]


class SharedTickResult(SharedShoppingList):
    """The list after a tick save, and the lines this save ticked or unticked
    (`items` names), so "Nakoupeno vše" undoes only its own ticks and never
    a partner's made meanwhile."""
    changed: list[str]


class SharedTickLine(BaseModel):
    """One line of the shared list to tick or untick: the state wanted, never a
    toggle, so a retried request, or two people ticking the same line, lands on
    what was asked instead of flipping it back. `name` is the line as listed,
    capped like ShoppingListItem.name. `quantity_grams` is the amount the reader's
    list showed, so a tick covers what they saw and no more (a partner's new
    plan raising the line meanwhile leaves it unticked)."""
    name: str = Field(..., min_length=1, max_length=100)
    quantity_grams: float = Field(..., gt=0, allow_inf_nan=False)
    ticked: bool


class SharedTickRequest(BaseModel):
    """One line, or every unticked one at once ("Nakoupeno vše") and the same
    lines back for its Undo. The cap only bounds the request: the list itself
    has one line per ingredient name."""
    lines: list[SharedTickLine] = Field(..., min_length=1, max_length=500)


class ConsumedBatch(BaseModel):
    """A specific fridge batch (with its expiration + need_to_use) a meal used up when it was cooked."""
    name: str
    quantity_grams: float
    expiration_date: date | None = None
    need_to_use: bool = False
    # Defaults to None so snapshots stored before the field still parse.
    date_kind: DateKind | None = None
    # The batch's unit, so a batch restored into an empty slot comes back as it
    # was shown. Defaults so snapshots stored before the fields still parse.
    unit: FridgeUnit = "g"
    piece_grams: float | None = None
    opened_on: date | None = None
    pack_grams: float | None = None
    # What the cook left in a pack it opened, as the row it made of it: an
    # uncook closes that pack again (opened_packs.put_back).
    left_open: StockItemDTO | None = None

    @model_validator(mode="after")
    def _a_doubtful_unit_restores_as_grams(self) -> ConsumedBatch:
        """A snapshot is stored JSON, so a damaged one must not fail the restore
        (merge rebuilds a StockItemDTO, which rejects ks without a weight).
        Grams are the amount either way; only the shown unit falls back."""
        if self.unit != "ks":
            self.piece_grams = None
        elif self.piece_grams is None or not 0 < self.piece_grams <= MAX_PIECE_GRAMS:
            self.unit = "g"
            self.piece_grams = None
        return self


LeftoverStorage = Literal["fridge", "freezer"]


class LeftoverRef(BaseModel):
    """Pointer to the SOURCE meal a leftover was cooked as part of.

    Indices are **0-based**, matching FrozenMeal and the positions inside
    MealPlanResponse.days — NOT MealEntry.day_index/meal_index, which are
    1-based. Cross the two only via plan_service._ref_to_entry_coords so the
    conversion exists in exactly one place; an off-by-one here never 404s, it
    silently resolves to a real neighbouring meal.

    Intra-plan only, deliberately: there is no plan_id field. A cross-plan
    pointer would dangle the moment the source plan is deleted, and stable
    cross-plan meal identity doesn't exist (MealEntry rows are deleted and
    re-minted on unconfirm/re-confirm).
    """
    day_index: int = Field(ge=0, description="0-based day index within THIS plan.")
    meal_index: int = Field(ge=0, description="0-based meal index within that day.")
    # Where the extra portions wait until this meal, which picks the keep-and-
    # reheat line the UI shows (docs/food-storage-design.md, slice 3). Baby
    # food plans purees up to 3 days later on the assumption that they are
    # frozen, so its links say "freezer". Stamped from the leftover policy when
    # the link is made, so a read never needs the diet, which is consent-gated
    # health data. A link stored before this field reads as "fridge" unless
    # MealPlanResponse can tell its plan was baby food (see its validator).
    storage: LeftoverStorage = "fridge"


# NOTE: a model's docstring becomes the `description` of its JSON schema, and
# GeneratedMeal's schema is sent to the LLM verbatim as the structured-output
# contract. Keep that docstring SHORT and addressed to the model; internal
# rationale belongs in comments like this one, out of the prompt.
#
# GeneratedMeal exists so `leftover_of` can never appear in a structured-output
# schema. Generation runs one call per day and the prompt carries only bare meal
# *names* from prior days, so the model structurally cannot author a correct
# cross-day index — it would emit confident garbage (instructor/Gemini guarantee
# shape, never semantics). Links are assigned server-side instead; see
# app/services/leftovers.py.
#
# Keeping LeftoverRef out of the LLM schema also avoids introducing a new
# $defs/$ref shape into Gemini structured output — the exact surface that broke
# every generation call in prod when jsonref was dropped (#169/#182), which
# mocked-LLM CI could not catch.
class GeneratedMeal(BaseModel):
    """A single meal in a day's plan."""
    # Bounds apply to the client-write path (Cook Now /recipe/cook) — the LLM
    # output path doesn't reach these limits in practice, but sizing them here
    # rather than at the API layer keeps all PlannedMeal use-sites protected.
    name: str = Field(..., max_length=200)
    meal_type: MealType
    meal_type_label: str = Field(default="", max_length=100)
    # json_schema_extra: enforced here, hidden from the LLM schema — see
    # _hide_array_bounds (a serving-side Gemini limit, not a style choice).
    ingredients: list[IngredientAmount] = Field(
        ..., max_length=40, json_schema_extra=_hide_array_bounds,
    )
    steps: list[str] = Field(..., max_length=50, json_schema_extra=_hide_array_bounds)
    # Optional so legacy meal_json rows (pre-feature) still parse during RAG retrieval.
    # New generations are instructed by the prompt to always populate it.
    total_time_minutes: int | None = Field(
        default=None,
        ge=1,
        le=600,
        description="Total time from prep start to finish, including cook and rest, in minutes.",
    )

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        # Meal names render into fenced LLM prompts (regenerate frozen_meals) and
        # are client-controlled on /recipe/cook (see its trust-boundary comment).
        return _strip_prompt_fence_tags(v)

    @field_validator("steps")
    @classmethod
    def cap_step_length(cls, v: list[str]) -> list[str]:
        # Per-item cap the list-level `max_length=50` can't express. Keeps
        # the client-write path (Cook Now) from storing a 10 MB "step" in
        # meal_json. 1000 chars is well above realistic recipe step length.
        for i, step in enumerate(v):
            if len(step) > 1000:
                raise ValueError(f"steps[{i}] exceeds 1000 characters")
        return v


# The weight rule the prompt templates give for quantity_grams: the edible part,
# raw, as it goes into the pan; rice, pasta, grains and dried legumes dry. Two
# exceptions: a product bought cooked or canned is weighed as used and says so in
# its name, and an ingredient taken from the fridge list keeps the list's weight
# (as stored, which is as bought), so the fridge debit stays right. Bump it only
# together with a changed rule, so a stored meal always names the rule it was
# written to.
GRAMS_BASIS: Final = 1


class TriedDish(BaseModel):
    """A dish somebody turned down for another one, as the model hears of it."""
    name: str = Field(max_length=200)
    # What it was built on, then the rest from the heaviest, so that "something
    # else" is not the same food under a new name.
    foods: list[str] = Field(default_factory=list, max_length=4)


class TurnedDown(BaseModel):
    """A dish somebody said no to while one meal was looked for, and their own words
    about it, if they said any. Never stored."""
    dish: str = Field(max_length=200)
    said: str | None = Field(default=None, max_length=300)


#: How many turned-down dishes a meal remembers, the latest ones.
MAX_TRIED: Final = 20
#: How many of the noes with their words one search for a meal goes on with: the
#: first, which says what they were after, and the latest.
MAX_TURNED_DOWN: Final = 8


class PlannedMeal(GeneratedMeal):
    """A meal as stored and served: the generated content plus server-assigned
    fields the LLM never produces.

    Subclasses GeneratedMeal so the field list exists once and can't drift.
    """
    # Set only by the server (app/services/leftovers.py). None = an ordinary
    # meal. Optional so legacy meal_json / response_json blobs written before
    # this feature still parse — same rationale as total_time_minutes.
    #
    # Client-write paths strip this rather than honouring it: /recipe/cook and
    # /recipe/favorite build 1-day/1-meal plans where a link is nonsense by
    # construction, and MealEditRequest deliberately doesn't carry the field
    # (same reason it omits meal_type — an edit must not smuggle in data a
    # freshly-generated meal couldn't hold).
    leftover_of: LeftoverRef | None = Field(
        default=None,
        description=(
            "If set, this meal is a reheat of an earlier meal in the same plan "
            "and consumes no additional ingredients."
        ),
    )
    # The model that wrote this meal, "provider/model" as LLM_MODELS spells it.
    # Stamped by the server right after generation (meal_planner), never by the
    # LLM; it is what lets real use compare models (app/llm/experiment.py).
    # None = written before this field existed, a mock answer, or a leftover
    # (server-built). An edit keeps it: the edit is a correction OF that model's
    # meal. Client-write paths (/recipe/cook, /recipe/favorite) take it from the
    # server's own generation row, never from the client.
    generated_by: str | None = Field(default=None, max_length=120)
    # Which weight rule the prompt gave for quantity_grams (GRAMS_BASIS). Same
    # life cycle as generated_by: the server stamps it after generation, an
    # edit keeps it, and /recipe/cook and /recipe/favorite copy it from the
    # generation row. None = written before the rule, so its grams may be
    # cooked or as-bought weights and nutrition (docs/nutrition-design.md)
    # must not compute a figure from them; also None on a leftover, which the
    # server builds without ingredients and which takes its source's figure.
    grams_basis: int | None = Field(default=None, ge=1)
    # Made only from the food that was at home (services/week_outline.py,
    # deal_home). Set by the server; replacing the meal keeps to it.
    from_home: bool = False
    # Asked for as such a meal (stock_only, home_meals). Without from_home the
    # food was not enough and it takes shopping, which the draft says.
    home_asked: bool = False
    # Taken from the household's cookbook as it is, no model wrote it for this
    # plan (services/cookbook_dishes.py). An edit makes it their own again.
    from_cookbook: bool = False
    # Still as the model wrote it for the request stored with its plan, so it
    # suits every diet and wish in there (services/cookbook_dishes.py). Set by
    # the server; an edit ends it, and so does repeating the plan for more
    # diets or foods to avoid. False on recipes from before this field.
    as_generated: bool = False
    # The steps went through services/recipe_wording.py, or a person wrote them.
    # None on recipes from before this field: tidied when their plan or the
    # cookbook is read, and once written back never again.
    wording: int | None = Field(default=None, ge=1)
    # Which meal of its day this is ("dinner"), written down when a meal of the
    # plan moves (services/plan_shift.py): a main course that was the second
    # main meal of its day cannot be told from a lunch once it stands alone.
    day_slot: str | None = Field(default=None, max_length=60)
    # The dishes that stood here before and were turned down, oldest first. The
    # next one must be none of them, not only not the last.
    tried: list[TriedDish] = Field(default_factory=list)

    @property
    def is_leftover(self) -> bool:
        """Read this at every summation/debit site rather than testing
        `ingredients == []` — an ordinary meal could legitimately end up with
        an empty ingredient list, and conflating the two would silently skip
        its fridge debit."""
        return self.leftover_of is not None

    @model_validator(mode="after")
    def _leftover_carries_no_ingredients(self) -> PlannedMeal:
        # A leftover's ingredients are bought and used up with its source, so
        # carrying them here would double-count in three places at once: the
        # shopping list, the day-to-day fridge simulation during generation,
        # and what a meal claims of the fridge and takes when it is cooked.
        # allocate_fifo never raises on shortage, so taking it twice would
        # return 200 and stay invisible until the fridge is diffed by hand.
        #
        # This is the innermost of two belts; the summation sites also skip on
        # is_leftover explicitly. Correctness must not rest on the list merely
        # happening to be empty.
        if self.leftover_of is not None and self.ingredients:
            raise ValueError(
                "a leftover meal must carry no ingredients "
                "(they belong to its source meal)"
            )
        return self


#: AllergenWarning.allergen for food the youngest child at the table must not get.
NOT_FOR_THE_CHILD: Final = "child"


class AllergenWarning(BaseModel):
    """One allergen the user's own edit reintroduced into a meal, or a food that
    is not for the age of the youngest child who eats it (NOT_FOR_THE_CHILD).

    A WARNING, never a rejection. When generation produces something we cannot
    verify we withhold it — that is our output. An edit is the user's own recipe
    and their own declared allergy: hard-blocking it would be patronising, is
    trivially worked around, and would push people to keep a "real" copy
    somewhere we cannot check at all. So the edit saves and the UI says loudly
    what it found.
    """

    allergen: str = Field(..., description="Allergen enum value, e.g. 'milk', or 'child'.")
    label: str = Field(..., description="Human label for the UI, e.g. 'Milk'.")
    ingredient: str = Field(
        ..., description="The ingredient name, or the step text for a step hit."
    )
    source: str = Field(..., description="'ingredient' or 'step'.")


class MealEditResponse(PlannedMeal):
    """The saved meal, plus anything the allergen screen found in it.

    SUBCLASSES PlannedMeal deliberately: the JSON keeps every key the endpoint
    already returned and adds one optional array, so a client that knows nothing
    about warnings keeps working unchanged. Returning a wrapper
    ({meal, warnings}) would have been a breaking change for no benefit.
    """

    allergen_warnings: list[AllergenWarning] = Field(default_factory=list)
    # True when the edit could not be screened at all: in a shared household,
    # the plan's diets and allergies are gone (a withdrawal, or a contributor's
    # deleted account), so an empty allergen_warnings would read as "checked,
    # all clear" (check-in Q12). Always False in a household of one.
    health_data_removed: bool = False
    # The plan's content_version after this edit, and the one it replaced. The
    # second tells the client whether its own copy was the one edited: if not,
    # it lacks another change too, and must not take the new version for its own.
    content_version: str
    previous_content_version: str


class MealEditRequest(BaseModel):
    """User-edited content for a single meal (name, ingredients, steps, time).

    meal_type / meal_type_label are intentionally absent: editing a meal's slot
    would desync the plan's day layout and the RAG taxonomy, so the edit
    endpoint preserves the existing slot and only rewrites content. Bounds
    mirror PlannedMeal so an edit can't smuggle in data a freshly-generated
    meal couldn't hold (this is a client-write path — treat input as hostile).
    """
    name: str = Field(..., min_length=1, max_length=200)
    ingredients: list[IngredientAmount] = Field(..., max_length=40)
    steps: list[str] = Field(..., max_length=50)
    total_time_minutes: int | None = Field(default=None, ge=1, le=600)
    # The meal as the editor was opened on it. The edit replaces that meal
    # whole, so it is refused when the meal is no longer this one; a change to
    # another meal of the plan does not stop it.
    # Optional for tabs still running the bundle before 2026-12-19, which send
    # none. DELETE the default after 2027-01-31.
    seen: PlannedMeal | None = None
    # The answer to "something is missing" this edit takes over
    # (MissingIngredientResponse.suggestion_id), owner-checked by the server.
    suggestion_id: int | None = None
    # MealPlanResponse.entry_ids of the meal. A partner may have moved it since:
    # then the edit follows it, and does not land on what stands there now.
    meal_entry_id: int | None = None

    @field_validator("steps")
    @classmethod
    def cap_step_length(cls, v: list[str]) -> list[str]:
        # Same per-item cap as PlannedMeal.steps — duplicated (not shared) to
        # keep the model layer free of cross-references, matching the
        # sanitize_input duplication in SingleRecipeRequest.
        for i, step in enumerate(v):
            if len(step) > 1000:
                raise ValueError(f"steps[{i}] exceeds 1000 characters")
        return v


# The structured-output schema handed to the LLM for one day. Built on
# GeneratedMeal, not PlannedMeal, so leftover_of stays out of the model's schema
# entirely. Convert to SingleDayResponse via to_planned_day right after the call.
# (Docstring stays short — it is sent to the model; see GeneratedMeal.)
class LlmDayResponse(BaseModel):
    """One day of a meal plan."""
    meals: list[GeneratedMeal]

    def to_planned_day(self, generated_by: str | None = None) -> SingleDayResponse:
        """Widen raw model output into stored meals (leftover_of defaults None),
        each stamped with the model that wrote it and the weight rule it was
        given. Unconditional: both prompt templates carry that rule, and the
        mock answers' fixtures already use dry grains."""
        return SingleDayResponse(
            meals=[
                PlannedMeal.model_validate({
                    **m.model_dump(), "generated_by": generated_by, "grams_basis": GRAMS_BASIS, "as_generated": True,
                })
                for m in self.meals
            ]
        )


# What the AI is asked when something of a recipe is not at home
# (app/services/missing_ingredient.py). The answers come first: the order of the
# fields is the order the model decides in, and the recipe follows from them.
class LlmMissingAnswer(BaseModel):
    """What to do about one missing thing."""
    missing: str
    solution: Literal["replace", "leave_out", "needed"]
    use: str
    note: str


class LlmMissingResponse(BaseModel):
    """What to do about each missing thing, and the recipe without them."""
    answers: list[LlmMissingAnswer]
    meals: list[GeneratedMeal]

    def to_planned_day(self, generated_by: str | None = None) -> SingleDayResponse:
        """As LlmDayResponse.to_planned_day, for the screens."""
        return LlmDayResponse(meals=self.meals).to_planned_day(generated_by)


# The answer of the one call that drafts the week before its days are written
# (app/services/week_outline.py). Flat and unbounded on purpose: Gemini compiles
# it into a decoder (see _hide_array_bounds), and a broken rule is repaired in
# code there, where a validation error would make instructor ask again while the
# person waits. The field order is the order the model decides in: first the
# main food, then the dish.
class OutlineMeal(BaseModel):
    """The dish for one slot of the week."""
    slot: int = Field(description="The slot's number from the list.")
    # No code reads it. Saying it first is what keeps sweet dishes out of the
    # dinners: with the rules of _meal_kinds.jinja alone, eight test weeks still
    # had five fruit or porridge lunches and dinners.
    taste: Literal["savory", "sweet"] = Field(
        description=(
            "What the slot calls for: savory for a savory breakfast, a soup, a lunch, a main course, "
            "a side dish and a dinner, sweet for a sweet breakfast and a dessert, either one for the rest. "
            "The dish is chosen to match."
        ),
    )
    main_en: str = Field(
        description=(
            "The main food of the dish in one to three plain English words, lowercase, "
            "different from the main food of the same meal on the other days."
        ),
    )
    protein_en: str = Field(
        description=(
            "The food in the dish that gives its protein, in plain English: a meat, a fish, eggs, "
            "a cheese or a legume. Every lunch, main course and dinner has one, and another one "
            "than the day before."
        ),
    )
    dish: str = Field(
        description=(
            "The dish as a plain menu card names it: main food, how it is cooked, what goes with it. "
            "The protein food is in the name."
        ),
    )
    uses: list[str] = Field(
        description=(
            "The foods from FOODS TO USE and FRIDGE that this dish is built on, copied exactly. "
            "Empty for a dish made of other foods."
        ),
    )


class LlmWeekOutline(BaseModel):
    """The menu of the week, one entry per slot."""
    meals: list[OutlineMeal]


class SingleDayResponse(BaseModel):
    """A single day of a plan as stored and served."""
    meals: list[PlannedMeal]
    # A day the plan got when a meal moved (services/plan_shift.py): unlike a
    # planned day, it says nothing about who eats at home then.
    added: bool = False


class MealPlanResponse(BaseModel):
    """Multi-day plan returned by the /plan endpoint."""
    plan_id: int | None
    # Real-world date of Day 1 (None = unscheduled). Stamped from the MealPlan
    # column on every read (the same pattern as plan_id): the copy serialized
    # into response_json is an inert placeholder that reads always overwrite, so
    # the column stays authoritative and there's no second copy to drift.
    start_date: date | None = None
    # Whether the plan is confirmed (MealPlan.confirmed_at set), stamped from
    # the row the same way. The planner starts from it: a plan opened from a
    # list is confirmed, a repeated copy is not until it is confirmed.
    confirmed: bool = False
    # For how many people its amounts are, from the row as well.
    people_count: int | None = None
    # When the plan was finished (None = it was not), from the row as well.
    finished_at: datetime | None = None
    # Which version of the meals this is (api/plan.py content_version), so a
    # write can say which one the person saw. Stamped the same way; the stored
    # copy says null.
    content_version: str | None = None
    # What somebody it is for must avoid even in traces (health_consent.
    # traces_to_avoid), read on every answer. Health data: never in the stored copy.
    traces: list[Allergen] = Field(default_factory=list)
    # What it was made for (health_consent.made_for), read on every answer like
    # traces; null once the plan no longer knows.
    diet_types: list[DietType] | None = None
    allergens: list[Allergen] | None = None
    # The MealEntry of every meal, day by day as in `days`; null for a draft,
    # which has none. Stamped the same way.
    entry_ids: list[list[int | None]] | None = None
    days: list[SingleDayResponse]
    shopping_list: list[ShoppingListItem]
    # Fridge rows left out of THIS generation because their date had passed
    # (planned_food.stock_for_generation). Stamped after response_json is
    # serialized, like start_date, so every stored copy and every read says 0
    # and a reopened plan never repeats the notice.
    past_dated_left_out: int = 0

    @model_validator(mode="after")
    def _baby_links_wait_in_the_freezer(self) -> MealPlanResponse:
        """Mark every link of a baby-food plan "freezer", even one stored before
        LeftoverRef.storage existed (which reads as "fridge").

        Only BABY_FOOD_LEFTOVER_POLICY links a meal more than one day back or
        points two leftovers at one source: the adult policy has always been
        lookback 1 and fan-in 1. One policy makes every link in a plan
        (regenerate only keeps or drops links, repeat copies them), so either
        shape proves the whole plan. Every read, edit and repeat validates
        through this model, so the next write stores the corrected value. A
        legacy baby plan whose links are all single and one day back stays
        "fridge": nothing short of its consent-gated diet can tell it apart.
        Only ever upgrades. It assigns to the LeftoverRef children in place,
        so LeftoverRef must stay unfrozen; freezing it would make this raise
        on every legacy baby plan read (test_leftovers pins the upgrade).
        """
        links = [
            (day_index, meal.leftover_of)
            for day_index, day in enumerate(self.days)
            for meal in day.meals
            if meal.leftover_of is not None
        ]
        sources = [(ref.day_index, ref.meal_index) for _, ref in links]
        if any(day - ref.day_index > 1 for day, ref in links) or len(set(sources)) < len(sources):
            for _, ref in links:
                ref.storage = "freezer"
        return self

    @model_validator(mode="after")
    def _old_steps_say_what_new_ones_do(self) -> MealPlanResponse:
        """Spoons, eggs and draining a tin, also in a plan stored before those rules."""
        # Here, because it reads the models of this module.
        from app.services.recipe_wording import with_tidy_steps

        for day in self.days:
            day.meals = [with_tidy_steps(meal) for meal in day.meals]
        return self


# ── Nutrition (GET /api/plan/{id}/nutrition, docs/nutrition-design.md) ──────────
# Computed on every read from the stored plan and the reviewed table (Ciqual, plus
# a few Open Food Facts label medians), and
# never stored, so an edit or a regenerate shows on the next read. Values are
# unrounded so anyone can redo the arithmetic from the provenance rows; the UI
# rounds. These models live here and NEVER on GeneratedMeal or PlannedMeal.

class NutrientValues(BaseModel):
    """Energy and the three macros, per 100 g, per dish or per serving."""
    kcal: float
    kj: float
    protein: float
    fat: float
    carbohydrate: float


IngredientStatus = Literal["counted", "seasoning", "water", "not_counted"]
NotCountedReason = Literal["not_recognised", "not_in_table", "amount_not_given", "frying_fat"]
MealWithheldReason = Literal["legacy", "coverage", "leftover_unresolved"]
PlanUnavailableReason = Literal["cook_now", "infant", "health_data_removed"]
# The table a provenance row comes from: Ciqual 2025, an Open Food Facts label
# median (backend/data/nutrition/off), USDA FoodData Central (.../nutrition/usda) or
# the Norwegian Matvaretabellen (.../nutrition/mvt).
FoodSource = Literal["ciqual", "off", "usda", "mvt"]


class IngredientNutrition(BaseModel):
    """One ingredient's line in the provenance table."""
    name: str
    grams: float
    # What is left of it without the bone; None for food without one.
    eaten_grams: float | None = None
    status: IngredientStatus
    reason: NotCountedReason | None = None
    # Which of the ids is set says the source: alim_code for a Ciqual food,
    # off_id for an Open Food Facts row, usda_id for a row of the USDA, mvt_id for a Norwegian one.
    alim_code: int | None = None
    off_id: str | None = None
    usda_id: str | None = None
    mvt_id: str | None = None
    # Open Food Facts only: how many labels the medians are of. confidence,
    # a Ciqual letter, is then None.
    label_products: int | None = None
    source_name: str | None = None
    state: str | None = None
    # The name was matched to its row by the nightly job (services/food_lookup),
    # which no person reviewed.
    matched_by_ai: bool = False
    confidence: str | None = None
    per_100g: NutrientValues | None = None
    # What this ingredient adds to the whole dish (not per serving).
    contribution: NutrientValues | None = None


class MealNutrition(BaseModel):
    day_index: int
    meal_index: int
    # None when no figure is shown; withheld_reason then says why.
    per_serving: NutrientValues | None
    withheld_reason: MealWithheldReason | None = None
    # people_count x (1 + the meals that are leftovers of this one), or the
    # grown-up portions of the people it is for (by_age).
    servings: float
    # Children eat less of it: the figure is a grown-up's portion.
    by_age: bool = False
    # Nothing was left out (water and covered seasonings do not count as left out).
    complete: bool
    # Counted grams over all grams except water and 1 g seasoning placeholders.
    coverage: float
    ingredients: list[IngredientNutrition]
    # Set on a leftover, whose figure is its source's.
    leftover_of: LeftoverRef | None = None
    # The sorted distinct sources of the counted and seasoning rows, set
    # whether or not a figure is shown (provenance still lists the rows). A
    # leftover carries its source dish's; an unresolved one has none.
    sources: list[FoodSource] = Field(default_factory=list)


class DayNutrition(BaseModel):
    day_index: int
    # Sum of the day's per-serving figures, shown only when every meal has one.
    per_person: NutrientValues | None
    # Some figure that went into per_person is an "at least".
    partial: bool
    meals: list[MealNutrition]


class SourceAttribution(BaseModel):
    name: str
    publisher: str
    published: date
    doi: str


class PlanNutrition(BaseModel):
    available: bool
    unavailable_reason: PlanUnavailableReason | None = None
    days: list[DayNutrition]
    # MealPlanResponse.entry_ids for these days, so a figure is found by its
    # meal and not by a place the meal may have left.
    entry_ids: list[list[int | None]] | None = None
    source: SourceAttribution


class CookedMealFigures(BaseModel):
    """One serving of a cooked meal, for Apple Health or Health Connect."""

    meal_entry_id: int
    name: str
    meal_type: str
    # The day it is planned for; None in a plan without dates.
    day: date | None
    cooked_at: datetime
    per_serving: NutrientValues


class CookedFigures(BaseModel):
    meals: list[CookedMealFigures]
    # Cooked too, but without figures or with incomplete ones.
    incomplete: int


class CookTemperaturesRequest(BaseModel):
    """POST /api/plan/cook-temperatures: the ingredients of the dish in cook
    mode as the client holds them, so an unsaved Cook Now edit counts too.
    Same cap as MealEditRequest."""
    ingredients: list[IngredientAmount] = Field(..., max_length=40)
    # The planned meal on screen, so its names match in its plan's language;
    # None for an unsaved Cook Now recipe, written in the user's language.
    meal_entry_id: int | None = Field(default=None, ge=1)


class CookTemperatureLine(BaseModel):
    """One cook-mode line from backend/data/storage/rules.csv: the middle
    reaches ``core_c``, or holds ``hold_c`` for ``hold_min`` minutes. The
    client shows these numbers and never writes its own (design check 7)."""
    category: CookCategory
    core_c: int
    hold_c: int | None
    hold_min: int | None
    us_only: bool
    sources: list[SourceCode]


class CookTemperatures(BaseModel):
    lines: list[CookTemperatureLine]


class ConfirmPlanRequest(BaseModel):
    """Optional body for POST /plan/{id}/confirm — lets the user pin (or
    override) the plan's calendar start date at confirm time. The whole body is
    optional: a client that doesn't schedule POSTs nothing and keeps whatever
    date was set at generation (or NULL).

    NOTE null-semantics: here a null (or absent) start_date is a NO-OP that keeps
    the existing date. This is the OPPOSITE of PlanScheduleUpdate (PATCH), where
    null CLEARS the schedule — same field name, opposite meaning. To unschedule,
    use PATCH /plan/{id}, not confirm."""
    start_date: date | None = None
    # The version of the meals on the screen Confirm was pressed on.
    # Optional for tabs still running the bundle before 2026-12-19, which send
    # none. DELETE the default after 2027-01-31 (the body is then required).
    content_version: str | None = Field(default=None, max_length=64)

    @field_validator("start_date")
    @classmethod
    def _bound_start_date(cls, v: date | None) -> date | None:
        return validate_plan_start_date(v)


class PlanRepeatRequest(WhoEats):
    """Body for POST /plan/{id}/repeat — copy a plan forward to a new date.

    Null (or an absent body → `{}`) creates the copy UNSCHEDULED, which is a
    legitimate thing to want: "make me this plan again, I'll date it later".
    That is the same null-semantics as PlanScheduleUpdate below and the opposite
    of ConfirmPlanRequest — but here there is no prior value to preserve, so the
    ambiguity that makes PATCH's rule worth warning about does not arise.
    """

    start_date: date | None = None
    # As in MealPlanRequest: what the planner's form says now, for someone
    # alone (a shared household goes by its saved profiles and ignores these).
    # Missing means nothing new to check (plan_repeat.repeat_plan).
    diet_types: list[DietType] = Field(default_factory=list, max_length=_MAX_DIET_TYPES)
    allergens: list[Allergen] = Field(default_factory=list, max_length=_MAX_ALLERGENS)
    traces: list[Allergen] = Field(default_factory=list, max_length=_MAX_ALLERGENS)

    @field_validator("start_date")
    @classmethod
    def _bound_start_date(cls, v: date | None) -> date | None:
        return validate_plan_start_date(v)

    @model_validator(mode="after")
    def _dedup(self) -> PlanRepeatRequest:
        self.diet_types = _dedup_preserve_order(self.diet_types)
        self.allergens = _dedup_preserve_order(self.allergens)
        self.traces = [a for a in self.allergens if a in self.traces]
        return self


class PlanScheduleUpdate(BaseModel):
    """Body for PATCH /plan/{id} — reschedule a plan.

    NOTE null-semantics: reschedule_plan writes start_date UNCONDITIONALLY, so a
    null (or absent → `{}`) start_date CLEARS the schedule (back to
    "unscheduled"). This is the OPPOSITE of ConfirmPlanRequest, where null is a
    no-op that keeps the existing date. Send null here only when you actually
    intend to unschedule — do not `PATCH {}` expecting a "leave it alone" no-op."""
    start_date: date | None = None

    @field_validator("start_date")
    @classmethod
    def _bound_start_date(cls, v: date | None) -> date | None:
        return validate_plan_start_date(v)


class PlanScheduleResponse(BaseModel):
    """Result of a reschedule — the plan id and its new (possibly null) date."""
    plan_id: int
    start_date: date | None = None


class MovedMeal(BaseModel):
    """A meal that changes its day when another one is moved. Days are 1-based."""

    name: str
    meal_type: MealType
    is_leftover: bool
    from_day: int
    to_day: int


class MoveMealPreview(BaseModel):
    """What moving a meal to a later day would do. Nothing is saved yet."""

    #: The meal itself first, then the others in the order they will be eaten.
    moves: list[MovedMeal]
    #: Food at home that a moved meal needs and that passes its date meanwhile,
    #: and food that has passed it already.
    past_date: list[str]
    expired: list[str]
    #: The first of the days the plan gets (1-based) that another plan covers.
    taken_day: int | None
    content_version: str


class MoveMealRequest(BaseModel):
    #: Of the preview the person agreed to.
    content_version: str = Field(max_length=64)


#: A signed MealProposal: a recipe takes some 5 000 characters of it.
_Proposal = Annotated[str, Field(max_length=200_000)]


class _Wish(BaseModel):
    # What they feel like instead, in their own words, or what was wrong with
    # the dish they turn down. Never stored.
    wish: str | None = Field(default=None, max_length=300)

    @field_validator("wish", mode="before")
    @classmethod
    def _one_plain_line(cls, v: object) -> object:
        return " ".join(str(_strip_prompt_fence_tags(v)).split()) or None if isinstance(v, str) else v


class ProposeMealRequest(_Wish):
    """One more meal for a day of a running plan, or another one in place of a
    meal of that day (its position, 0-based)."""
    meal_type: MealType
    instead_of: int | None = Field(default=None, ge=0, le=100)
    #: The proposal they said no to.
    rejected: _Proposal | None = None
    #: The version of the plan the person looked at.
    content_version: str = Field(max_length=64)


class MakeAgainRequest(_Wish):
    """Another dish in the place of one of a draft's."""
    #: The dish they see there.
    dish: str = Field(max_length=200)
    # A day picked for the draft and not saved yet (Confirm does).
    start_date: date | None = None

    @field_validator("start_date")
    @classmethod
    def _within_range(cls, v: date | None) -> date | None:
        return validate_plan_start_date(v)


class MealProposal(BaseModel):
    """A dish to say yes or no to. The plan does not have it yet."""
    meal: PlannedMeal
    #: The same dish signed (services/meal_proposals.py), to be sent back with the answer.
    proposal: str


class AddMealRequest(BaseModel):
    """The yes."""
    proposal: _Proposal


class CalendarMeal(BaseModel):
    """One meal on a calendar day.

    Widened from a bare name string so the grid can mark leftovers and show
    where the food came from.

    `source_date` is resolved SERVER-side. The client cannot derive it: the
    source day may fall outside the month currently rendered, and the calendar
    payload only carries the days in the requested window. Nullable — a link
    whose source can't be resolved degrades to an unadorned "leftovers" marker
    rather than failing the whole calendar.

    `meal_type` is the raw slot value (the MealEntry column; the client labels
    it) and `cooked` the entry's own cooked_at,
    so a chip per meal can say which meals are done. A draft's are never
    cooked: it has no entries until confirm.

    `meal_index` is the meal's own 1-based place in its day (MealEntry's
    column; a draft's position in its stored day). A chip opens
    `days[d].meals[meal_index - 1]`, so it must not be the list position: an
    entry gone from the middle would shift every chip after it.
    """
    name: str
    meal_index: int
    meal_type: str
    cooked: bool = False
    is_leftover: bool = False
    source_date: date | None = None
    source_name: str | None = None


class CalendarDay(BaseModel):
    """One real-world day of a scheduled plan, for the calendar grid."""
    date: date
    day_index: int  # 1-based day within the plan
    meals: list[CalendarMeal]  # meals on this day, in slot order (may be empty)


# "draft" = not confirmed yet (confirmed_at NULL); the rest derive from the
# meal entries confirm creates (plan_service.derive_plan_status).
PlanStatus = Literal["draft", "planned", "active", "cooked", "finished"]


class CalendarPlanEntry(BaseModel):
    """A scheduled plan expanded across its real-world dates for the calendar."""
    plan_id: int
    start_date: date
    status: PlanStatus
    days: list[CalendarDay]


class CalendarResponse(BaseModel):
    """GET /plan/calendar — the user's scheduled plans overlapping a date window,
    each expanded into per-day cells the frontend places on the grid."""
    plans: list[CalendarPlanEntry]


class FrozenMeal(BaseModel):
    """Identifies a meal the user wants to keep unchanged during regeneration."""
    day_index: int = Field(ge=0, description="0-based day index in the plan")
    meal_index: int = Field(ge=0, description="0-based meal index within the day")


class RegeneratePlanRequest(BaseModel):
    """Request to regenerate unfrozen meals in an existing plan."""
    frozen_meals: list[FrozenMeal] = Field(
        default_factory=list,
        description="Meals that should NOT be regenerated.",
    )
    # The version of the meals on the screen Regenerate was pressed on.
    # Optional for tabs still running the bundle before 2026-12-19, which send
    # none. DELETE the default after 2027-01-31.
    content_version: str | None = Field(default=None, max_length=64)
    # A day picked for this draft and not saved yet (Confirm does). The new
    # meals have to be quick on the days it will really be cooked on.
    start_date: date | None = None

    @field_validator("start_date")
    @classmethod
    def _within_range(cls, v: date | None) -> date | None:
        return validate_plan_start_date(v)


class ScannedReceiptItem(BaseModel):
    """Single item extracted from a receipt by the LLM."""
    # Cap the LLM-produced name at the source: instructor retries to conform, and
    # it guarantees the downstream ScannedItemDTO (max_length=100) never fails
    # construction on a crafted-receipt long name (which would 500 the scan).
    name: str = Field(
        ..., min_length=1, max_length=100,
        description="Canonical grocery item name, e.g. 'chicken breast'",
    )
    quantity_grams: float = Field(..., description="Estimated weight in grams")
    item_type: Literal["ingredient", "ready_to_eat"] = Field(
        ...,
        description="'ingredient' for items you cook with, 'ready_to_eat' for snacks/desserts/drinks",
    )
    shelf_life_days: int = Field(
        ...,
        ge=0,
        le=730,
        description="Estimated days from purchase until typical expiration when stored properly",
    )
    # The key the storage table is looked up under when `name` (in the user's
    # language) is not in an index: a Slovak or German name, or a Czech one the
    # Czech index lacks. Optional: without it the item keeps the model's own
    # estimate, which fails cautious. Never stored and never shown.
    name_en: str | None = Field(
        default=None,
        max_length=100,
        description=(
            "The item's plain ENGLISH name for EVERY item, lowercase, whatever language `name` is in, "
            "keeping a state such as frozen, tinned or dried "
            "(e.g. name='kuřecí prsa' -> name_en='chicken breast'). Never shown to the user."
        ),
    )
    # How the user counts the item, for display only (fridge units): quantity_grams
    # stays the amount. Two optional fields and no bounds in the schema (the
    # Gemini state limit); a bad value becomes None below, so the item lands in
    # grams instead of instructor re-asking and a scan failing over a hint.
    unit: FridgeUnit | None = Field(
        default=None,
        description="'ks' for items counted in pieces (with count), 'ml' for liquids, else 'g'",
    )
    count: int | None = Field(default=None, description="Number of pieces, only with unit 'ks'")
    # 2 x 100 g is opened a pack at a time (docs/opened-packs.md). Optional and
    # lenient like count: without it the pack size stays unknown.
    packs: int | None = Field(
        default=None, description="Number of separate packs quantity_grams is made of, none for loose food",
    )

    @field_validator("unit", mode="before")
    @classmethod
    def _lenient_unit(cls, v: object) -> object:
        unit = v.strip().lower() if isinstance(v, str) else v
        return unit if unit in ("g", "ml", "ks") else None

    @field_validator("count", "packs", mode="before")
    @classmethod
    def _lenient_count(cls, v: object) -> object:
        # bool is an int in Python; a float like 6.0 is a fine count.
        if isinstance(v, bool) or not isinstance(v, int | float):
            return None
        return int(v) if v >= 1 and float(v).is_integer() else None

    @field_validator("name", mode="before")
    @classmethod
    def _strip_fence_tags(cls, v: object) -> object:
        # A crafted receipt could make the LLM emit a name carrying </user_content>;
        # it renders into the fenced normalize prompt, so neutralize the delimiter.
        return _strip_prompt_fence_tags(v)

    @field_validator("name_en", mode="before")
    @classmethod
    def _normalize_name_en(cls, v: object) -> object:
        # A lookup key like IngredientAmount.name_en: folded, "" -> None, fenced.
        return _normalize_canonical_key(v)

    @field_validator("quantity_grams")
    @classmethod
    def validate_positive(cls, v: float) -> float:
        if v <= 0:
            raise ValueError("Quantity must be positive.")
        if v > 50_000:
            raise ValueError("Quantity unrealistically high (>50kg).")
        return v


class ReceiptScanResponse(BaseModel):
    """LLM response model for receipt extraction."""
    purchase_date: date | None = Field(
        default=None,
        description="Transaction date from the receipt (YYYY-MM-DD). None if not visible.",
    )
    items: list[ScannedReceiptItem]


class FoodPhotoItem(ScannedReceiptItem):
    """Single item seen in a photo of the food itself."""
    opened: bool = Field(
        default=False,
        description="True when the package is visibly opened or partly used. "
        "quantity_grams is then the FULL package size; the user says how much is left.",
    )


class FoodPhotoScanResponse(BaseModel):
    """LLM response model for a photo of food. No purchase_date: a photo has none,
    and a best-before date read off a package must not stand in for one."""
    items: list[FoodPhotoItem]


class ScannedItemDTO(BaseModel):
    """Item returned to the frontend after receipt scan, before merge."""
    # Same hostile-input bounds as StockItemDTO (this rides the same fridge path).
    name: str = Field(..., min_length=1, max_length=100)
    quantity_grams: float = Field(..., ge=0, allow_inf_nan=False)
    need_to_use: bool = False
    item_type: Literal["ingredient", "ready_to_eat"]
    expiration_date: date | None = None
    # Food photos only: an opened package. quantity_grams is the full package
    # size, and the review step asks the user how much is left.
    opened: bool = False
    # The day of the photo for an opened package: nobody knows the real one.
    opened_on: date | None = None
    # No scan reads a printed date: "estimated_table" is the FoodKeeper time,
    # "estimated_ai" the model's shelf-life guess, and None an opened pack that
    # FoodKeeper has no time for (fridge.py, design check 4). Defaults to None
    # so stored scan output still parses.
    date_kind: DateKind | None = None
    # The unit the review shows the row in (fridge.py _scan_unit): "ks" with the
    # grams of one piece, "ml", or "g". Defaults so stored scan output parses.
    unit: FridgeUnit = "g"
    piece_grams: float | None = None
    # Grams of one pack, when the scan could count them.
    pack_grams: float | None = None
    # Only for `tin`: a name that does not say "canned" itself. Never sent.
    name_en: str | None = Field(default=None, exclude=True)

    @computed_field(exclude_if=_is_none)  # type: ignore[prop-decorator]
    @property
    def tin(self) -> Tin | None:
        return tin_of(self.name, self.name_en)


class KeepTimeRequest(BaseModel):
    """POST /api/fridge/keep-time: the name of an item being added by hand.
    A POST body, so food names stay out of URLs and access logs."""
    name: str = Field(..., min_length=1, max_length=100)


class KeepTimeResponse(BaseModel):
    # None: no food, no product, or no day-precise time. No suggestion then.
    keeps: KeepTime | None
    # The usual tin of it, when it is a tinned food.
    tin: Tin | None = None


class NameQuestion(BaseModel):
    """Is ``items[index]`` named right? ``read`` is what the scan read; it became
    the item's name, or is still it when we do not know the food yet."""
    index: int
    read: str


class ScannedItemsResponse(BaseModel):
    """Result of POST /api/fridge/scan — the parsed receipt items plus the id of
    the persisted receipt_scan generation.

    ``generation_id`` is echoed back on /fridge/merge (as a query param) so the
    server can capture the user's corrections to the scan. NULL when the
    telemetry write was skipped (best-effort).
    """
    items: list[ScannedItemDTO]
    generation_id: int | None = None
    # At most one name of the scan to ask the person about, None mostly.
    question: NameQuestion | None = None


class NameAnswer(BaseModel):
    """POST /api/fridge/name-answer: the answer to a NameQuestion."""
    name: str = Field(..., min_length=1, max_length=100)
    good: bool


class SingleRecipeRequest(WhoEats):
    """Cook Now: generate one recipe the user is about to make right now.

    Distinct from MealPlanRequest because it deliberately has no multi-day
    semantics, no shopping list, and a required user-chosen meal_type. The
    `note` field is a free-text hint ("pasta-based", "use up the cilantro")
    that gets templated into the LLM prompt as taste preference.
    """

    meal_type: MealType
    # Same legacy-mirror + combinable-set shape as MealPlanRequest (Cook Now
    # carries the user's diet the same way). See _reconcile_diet_fields; the
    # mapping into MealPlanRequest (recipe.py) forwards diet_types + allergens.
    diet_type: DietType | None = None
    diet_types: list[DietType] = Field(
        default_factory=list,
        max_length=_MAX_DIET_TYPES,
        description="Combinable dietary patterns (e.g. vegan, gluten_free, keto).",
    )
    allergens: list[Allergen] = Field(
        default_factory=list,
        max_length=_MAX_ALLERGENS,
        description="EU-14 major allergens the user must avoid (hard constraint).",
    )
    traces: list[Allergen] = Field(default_factory=list, max_length=_MAX_ALLERGENS)
    people_count: int = Field(ge=1, le=10, default=2)
    taste_preferences: list[str] = Field(default_factory=list, max_length=20)
    avoid_ingredients: list[str] = Field(default_factory=list, max_length=50)
    ingredients_to_use: list[str] = Field(default_factory=list, max_length=20)
    stock_only: bool = False
    note: str | None = Field(default=None, max_length=200)
    # Server-set, as MealPlanRequest.child_age.
    child_age: AgeBand | None = None

    @field_validator(*_SINGLE_RECIPE_SANITIZED_FIELDS, mode="before")
    @classmethod
    def sanitize_input(cls, v: object, info: ValidationInfo) -> list[str]:
        return _sanitized_strings(cls, v, info.field_name)

    @field_validator("note", mode="before")
    @classmethod
    def sanitize_note(cls, v: object) -> str | None:
        if v is None or not isinstance(v, str):
            return None
        return _NOT_IN_A_SENTENCE.sub("", v).strip() or None

    @model_validator(mode="after")
    def _reconcile_diet(self) -> SingleRecipeRequest:
        # Mirror MealPlanRequest — duplicated (not shared) to keep the model
        # layer free of cross-references, matching the sanitize_input pattern.
        self.diet_type, self.diet_types = _reconcile_diet_fields(
            self.diet_type, self.diet_types,
        )
        self.allergens = _dedup_preserve_order(self.allergens)
        self.traces = [a for a in self.allergens if a in self.traces]
        return self


class SingleRecipeResponse(BaseModel):
    """Result of POST /api/recipe/generate — a single PlannedMeal.

    ``generation_id`` identifies the persisted machine_generation row for this
    output; the client echoes it back on cook/favorite so the server can link
    any edits the user made to the recipe they were shown. NULL only if the
    telemetry write was skipped (best-effort).
    """
    recipe: PlannedMeal
    generation_id: int | None = None
    # Fridge rows left out of this recipe's stock because their date had passed.
    past_dated_left_out: int = 0


class MissingIngredientRequest(BaseModel):
    """What of a planned meal is not at home, named as its recipe names it."""
    # As on MealEditRequest: the question is about that meal, wherever it is now.
    meal_entry_id: int | None = None
    missing: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(
        ..., min_length=1, max_length=40  # as many as a recipe can have
    )
    # Grams at home of a food there is some of, only not enough. One of
    # ``missing`` that is not here is not at home at all.
    have: dict[str, Annotated[float, Field(gt=0, le=30_000, allow_inf_nan=False)]] = Field(
        default_factory=dict, max_length=40
    )

    # How many pieces that is, for a food they counted instead of weighing.
    pieces: dict[str, Annotated[float, Field(gt=0, le=1000, allow_inf_nan=False)]] = Field(
        default_factory=dict, max_length=40
    )

    @model_validator(mode="after")
    def _amounts_are_of_missing(self) -> MissingIngredientRequest:
        if not self.have.keys() <= set(self.missing):
            raise ValueError("have names a food that is not in missing")
        if any(
            not MIN_PIECE_GRAMS <= self.have.get(name, 0) / n <= MAX_PIECE_GRAMS for name, n in self.pieces.items()
        ):
            raise ValueError("pieces need their weight in have")
        return self


class MissingIngredientAnswer(BaseModel):
    """What to do about one missing food."""
    missing: str
    # What there is of it, when it is only short; the solution is then about
    # the rest, and "leave_out" means that this much is enough.
    have_grams: float | None = None
    solution: Literal["replace", "leave_out", "needed"]
    # The replacement as the rewritten recipe has it; None when it was left out.
    use: str | None = None
    use_grams: float | None = None  # None for a spice, whose weight is a placeholder
    at_home: bool = False  # the replacement is in the fridge, a staple, or in the recipe already
    # The fridge lists the missing food, or more of it than there is, and still
    # will once the answer is taken over: that corrects the list only for a
    # planned meal, and not for all food (plan_service.without_missing).
    on_fridge_list: bool = False
    note: str = ""


class MissingIngredientResponse(BaseModel):
    """What to do without the missing foods, and the recipe rewritten to match.
    Nothing is saved: the client takes ``recipe`` over with an edit (a planned
    meal) or keeps it (Cook Now), and sends ``suggestion_id`` along."""
    answers: list[MissingIngredientAnswer]
    recipe: PlannedMeal | None  # None: the dish does not work without one of them
    # Foods new in the recipe that no answer names, e.g. the flour that thickens
    # the milk used instead of cream.
    also_added: list[str] = Field(default_factory=list)
    # The whole recipe got smaller, to match a food there is too little of.
    makes_less: bool = False
    suggestion_id: int | None = None


class CookRecipeRequest(SingleRecipeRequest):
    """Submit a previously-generated recipe for persistence + fridge debit.

    Extends SingleRecipeRequest (same user-supplied context) with the
    PlannedMeal the server returned, so the cook endpoint doesn't re-invoke
    the LLM — it just persists + debits + marks cooked.

    ``generation_id`` is the id from the /generate response; it's used only to
    link telemetry (owner-checked server-side) and never trusted for logic.
    """
    recipe: PlannedMeal
    generation_id: int | None = None


class MissingFromRecipeRequest(CookRecipeRequest, MissingIngredientRequest):
    """The same for a Cook Now recipe, which only the browser has."""


class MealHistoryItem(BaseModel):
        meal_entry_id: int
        meal_plan_id: int
        day_index: int
        meal_index: int
        name: str
        meal_type: str
        created_at: datetime


class MealPlanSummary(BaseModel):
    """List item for the plan catalog."""
    id: int
    created_at: datetime
    days: int
    meals_per_day: int
    people_count: int
    # Real-world date of Day 1 (None = unscheduled). Powers date labels on the
    # catalog cards and the calendar view's plan placement.
    start_date: date | None = None
    status: PlanStatus
    # Meal entries exist from confirm on, so a draft reads 0 here.
    total_meals: int
    # Leftovers are eaten, not cooked: neither of these counts them.
    meals_to_cook: int
    cooked_meals: int
    finished_at: datetime | None = None


class FinishPlanResponse(BaseModel):
    status: Literal["finished"]
    finished_at: datetime
    returned_meals: int


class PastDateAnswer(BaseModel):
    """The finish screen's answer for ONE row of the preview's past_date list.

    Answers go by position, one per row in the list's order: two rows can share
    a name and a date (PUT /fridge and a household join do not merge), and the
    user answers each. The row rides along as the user saw it (name, date,
    amount, kind): the server rebuilds the list and refuses the lot if any row
    differs, so an answer never lands on another row.
    """

    name: str = Field(..., min_length=1, max_length=100)
    expiration_date: date
    quantity_grams: float = Field(..., ge=0, allow_inf_nan=False)
    date_kind: DateKind | None = None
    # None leaves the row as it is. "still_fine" moves a best-before date a
    # week on, and is refused on any other kind (food past a use-by date must
    # not be kept; the screen never offers it).
    choice: Literal["thrown_out", "eaten", "still_fine"] | None = None


class FinishPlanRequest(BaseModel):
    """Optional body of POST /plan/{id}/finish: the finish screen's answers,
    applied in the finish's own transaction. No body finishes with none."""

    # The user's calendar day, as the preview had it (users_today).
    today: date | None = None
    # The preview's fridge_version: the answers apply only to that fridge.
    fridge_version: str | None = Field(default=None, max_length=32)
    # One per row of the preview's past_date list, in its order, or none.
    past_date: list[PastDateAnswer] = Field(default_factory=list)

    @model_validator(mode="after")
    def _answers_name_their_fridge(self) -> FinishPlanRequest:
        if self.past_date and self.fridge_version is None:
            raise ValueError("past_date answers need the preview's fridge_version")
        return self


class FinishPreview(BaseModel):
    """GET /plan/{id}/finish/preview: what finishing would do, for the finish
    screen to say before anything happens."""

    # As FinishPlanResponse.returned_meals: uncooked meals that are not leftovers.
    returned_meals: int
    # The fridge rows past their date.
    past_date: list[FridgeItemDTO]
    # The fridge's version token (X-Fridge-Version) when this was read, for
    # the finish to apply the answers only to the fridge they are about.
    fridge_version: str


class FavoriteToggleRequest(BaseModel):
    """Request body for toggling a meal's cookbook membership."""
    is_favorite: bool


class MealEntrySummary(BaseModel):
    """Single meal within a plan detail view."""
    id: int
    day_index: int
    meal_index: int
    name: str
    meal_type: str
    cooked_at: datetime | None
    is_favorite: bool = False

    @classmethod
    def from_entry(cls, entry: MealEntry) -> Self:
        """Build a summary from a persisted MealEntry. Centralizes the field
        mapping and the entry.id not-None narrowing (the DB PK is int | None
        while this schema requires int) that were hand-written at 7 call sites."""
        assert entry.id is not None, "MealEntry must be flushed (id populated) before summarizing"
        return cls(
            id=entry.id,
            day_index=entry.day_index,
            meal_index=entry.meal_index,
            name=entry.name,
            meal_type=entry.meal_type,
            cooked_at=entry.cooked_at,
            is_favorite=entry.is_favorite,
        )


class Rest(BaseModel):
    """Portions left of a cooked meal. ``until``: the last day to eat them, None
    in the freezer."""

    meal_entry_id: int
    name: str
    portions: int
    until: date | None


class SetRestRequest(BaseModel):
    """How much of a cooked meal is left. 0: eaten or thrown away."""

    portions: int = Field(..., ge=0, le=20)
    frozen: bool = False
    #: The plan had it on an earlier day, but it was cooked only today.
    cooked_today: bool = False


class PlanMealEntry(MealEntrySummary):
    """A plan's meal with what it holds of the allergies saved AFTER the plan
    was made. A class of its own: the answers to cook and favourite check
    nothing, and an empty list there would read as "checked, all clear"."""

    allergen_warnings: list[AllergenWarning] = Field(default_factory=list)


class PastMeal(BaseModel):
    """A meal of a past day that nobody marked as cooked: its food is still on
    the fridge list."""

    meal_entry_id: int
    day: date
    name: str
    meal_type: str


class CookPastMealsRequest(BaseModel):
    """The past meals the person says they cooked."""

    meal_entry_ids: list[int] = Field(..., min_length=1, max_length=200)


class FavoriteRecipeRequest(BaseModel):
    """Persist a Cook Now recipe directly into the user's cookbook.

    Distinct from CookRecipeRequest because the user is starring without
    cooking — fridge stays untouched, cooked_at stays NULL. The PlannedMeal
    arrives client-controlled; the same trust-boundary caveats as /recipe/cook
    apply (see cook_recipe docstring).
    """
    meal_type: MealType
    people_count: int = Field(ge=1, le=10, default=2)
    recipe: PlannedMeal
    # id from the /generate response; used only for owner-checked telemetry
    # linkage, never trusted for logic. See CookRecipeRequest.generation_id.
    generation_id: int | None = None


class CookbookItem(BaseModel):
    """Single recipe in the user's cookbook (full details for the spread view).

    Returned by GET /api/cookbook so the frontend can render the open-book
    spread (ingredients + steps) without a second fetch per recipe.
    """
    meal_entry_id: int
    name: str
    meal_type: str
    meal_type_label: str = ""
    total_time_minutes: int | None = None
    ingredients: list[IngredientAmount]
    steps: list[str]
    created_at: datetime
    cooked_at: datetime | None = None
    # What the recipe holds of the allergies saved in the household NOW: it was
    # made for whoever ate it then, or for nobody. A warning, never a refusal.
    allergen_warnings: list[AllergenWarning] = Field(default_factory=list)


class CookbookListResponse(BaseModel):
    total: int
    items: list[CookbookItem]
    # Where the next page starts; None on the last page.
    next_offset: int | None = None


class CookbookCountResponse(BaseModel):
    count: int


_PROFILE_SANITIZED_FIELDS = ("avoid_ingredients",)


class DietaryProfileBody(BaseModel):
    """PUT /api/users/dietary-profile: a person's own diets, allergens and
    ingredients to avoid, saved for shared households (docs/household-design.md,
    "Diets, allergies and consent"). It feeds the same prompt as the request
    fields, so it takes their caps and their sanitiser (the CI list-field-caps
    job reads this declaration too). Order is kept, duplicates dropped."""

    diet_types: list[DietType] = Field(default_factory=list, max_length=_MAX_DIET_TYPES)
    allergens: list[Allergen] = Field(default_factory=list, max_length=_MAX_ALLERGENS)
    avoid_ingredients: list[str] = Field(default_factory=list, max_length=50)
    # Missing from a screen that does not know it yet, which must not untick it
    # (kept_traces). DELETE the None after 2027-01-31.
    traces: list[Allergen] | None = Field(default=None, max_length=_MAX_ALLERGENS)

    @field_validator(*_PROFILE_SANITIZED_FIELDS, mode="before")
    @classmethod
    def sanitize_input(cls, v: object, info: ValidationInfo) -> list[str]:
        return _sanitized_strings(cls, v, info.field_name)

    @model_validator(mode="after")
    def _dedup(self) -> DietaryProfileBody:
        self.diet_types = _dedup_preserve_order(self.diet_types)
        self.allergens = _dedup_preserve_order(self.allergens)
        self.avoid_ingredients = _dedup_preserve_order(self.avoid_ingredients)
        if self.traces is not None:
            self.traces = [a for a in self.allergens if a in self.traces]
        return self


class DietaryProfileRead(BaseModel):
    """A person's saved profile, as stored (plain strings, so a value a later
    release drops from the enums still reads). ``updated_at`` is None when
    they have saved none."""

    diet_types: list[str]
    allergens: list[str]
    avoid_ingredients: list[str]
    traces: list[str]
    updated_at: datetime | None


def avoid_ingredients_cap(model: type[BaseModel]) -> int:
    """How many ingredients to avoid one ``model`` request may carry, read off
    the field's own declaration (the bound the sanitiser and the CI cap check
    use)."""
    return _declared_max_items(model, "avoid_ingredients")
