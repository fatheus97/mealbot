"""Finding nutrition data for ingredient names the reviewed table lacks
(docs/nutrition-design.md, "Names matched by a nightly job").

An AI never writes a figure here. It only says which row of Ciqual 2025 a name
means, out of a list the server made, and two models have to agree. The figures
are that row's, so they stay as checkable as those of a reviewed name.
"""

from __future__ import annotations

import logging
import math
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Final, Literal

from fastapi import HTTPException
from pydantic import BaseModel

from app.core.config import ModelEntry, settings
from app.core.food_state import key_fits
from app.core.nutrition_reference import Food, Lang, all_foods, english_form, is_refused
from app.llm.client import answered_by, first_choice, llm_client
from app.services.meal_planner import _prompts_env

logger = logging.getLogger(__name__)

BATCH: Final = 15
ROWS_PER_NAME: Final = 30
_SYSTEM: Final = "You are a careful food scientist. ALWAYS return ONLY valid JSON."
# In so many names of the table that they tell nothing apart.
_STATE_WORDS: Final = frozenset({"raw", "cooked", "average", "prepacked", "without", "with", "and", "or", "of", "in", "the", "a"})

# A name that fails alone takes 5 failed calls to find among 15; more than this
# many in one run, and it is the models that are down.
MAX_FAILURES: Final = 6


@dataclass(frozen=True)
class Name:
    """An unknown ingredient: the key it was looked up under, and how one
    recipe writes it."""

    key: str
    written: str
    lang: Lang = "en"


# No limits in these answers: a refused answer would fail the same batch every
# night. The code cuts what is too long and ignores what makes no sense.
class NamedFood(BaseModel):
    is_food: bool
    english: str
    search: list[str]
    # Said before any row is shown. Only ever compared with the chosen row.
    kcal: float


class NamedFoods(BaseModel):
    foods: list[NamedFood]


class RowPick(BaseModel):
    fits: str
    row: int | None = None


class RowPicks(BaseModel):
    picks: list[RowPick]


class SameFoods(BaseModel):
    groups: list[list[int]]


Answer = Literal["first", "second", "neither", "different", "unsure"]


class Ruling(BaseModel):
    why: str
    answer: Answer


class Rulings(BaseModel):
    rulings: list[Ruling]


@dataclass(frozen=True)
class Dispute:
    """Two rows chosen for one food, and the one or two names it goes by."""

    names: str
    first: Food
    second: Food


@dataclass(frozen=True)
class Match:
    """What became of one name. ``food`` alone: both models agree. ``food`` and
    ``other``: they chose foods that differ. Neither: nothing in the table fits."""

    name: Name
    english: str
    food: Food | None = None
    other: Food | None = None


@dataclass
class Failures:
    """The AI calls of one run that raised, over all its batches."""

    count: int = 0
    #: Names whose call failed with nobody else in it.
    alone: list[Name] = field(default_factory=list)


def alike(a: Food, b: Food) -> bool:
    """Whether it makes no visible difference which of two rows a name gets:
    energy within 15 % (or 15 kcal), each nutrient within 4 g or a quarter."""
    def near(x: float, y: float, grams: float, share: float) -> bool:
        return abs(x - y) <= max(grams, share * max(x, y))

    return near(a.kcal, b.kcal, 15, 0.15) and all(
        near(x, y, 4, 0.25)
        for x, y in ((a.protein, b.protein), (a.fat, b.fat), (a.carbohydrate, b.carbohydrate))
    )


def plausible(food: Food, expected_kcal: float) -> bool:
    """Whether a row's energy is near what the model expected of the name before
    it saw any row. A namesake (the "butter bean" that is a green bean) is not."""
    return abs(food.kcal - expected_kcal) <= max(40, 0.35 * max(food.kcal, expected_kcal))


@lru_cache(maxsize=1)
def _index() -> tuple[list[tuple[Food, frozenset[str]]], dict[str, float]]:
    """Every food with its words, and how telling each word is (rare = more)."""
    # Without the waters, which a recipe's water never reaches (is_water).
    foods = [
        (f, frozenset(english_form(f.name).split())) for f in all_foods().values() if not f.name.startswith("Water, ")
    ]
    seen = Counter(w for _, words in foods for w in words)
    return foods, {w: math.log(len(foods) / n) for w, n in seen.items()}


def candidates(phrases: Iterable[str], limit: int = ROWS_PER_NAME) -> list[Food]:
    """The rows sharing the most telling words with any of the phrases. Only a
    shortlist: which one fits is for the models to say."""
    foods, weight = _index()
    best: dict[str, tuple[float, Food]] = {}
    for phrase in phrases:
        wanted = set(english_form(phrase).split()) - _STATE_WORDS
        total = sum(weight.get(w, 0.0) for w in wanted)
        if not total:
            continue
        for food, words in foods:
            shared = sum(weight[w] for w in wanted & words)
            if not shared:
                continue
            # A long name of a ready-made dish mentions many foods: the word
            # has to be a good part of the name as well.
            score = shared / total + 0.5 * shared / sum(weight[w] for w in words)
            if score > best.get(food.id, (0.0, food))[0]:
                best[food.id] = (score, food)
    ranked = sorted(best.values(), key=lambda s: (-s[0], s[1].name))
    return [food for _, food in ranked[:limit]]


def _prompt(template: str, **context: object) -> str:
    return _prompts_env.get_template(template).render(**context)


def second_model() -> ModelEntry | None:
    """The model that checks the first one: the next in LLM_MODELS made by
    somebody else, or simply the next."""
    chain = settings.model_chain
    others = [m for m in chain[1:] if m.provider != chain[0].provider] or chain[1:]
    return others[0] if others else None


async def match_names(
    names: Sequence[Name],
    known: Callable[[str], Food | None] = lambda english: None,
    failures: Failures | None = None,
) -> list[Match]:
    """A Match for each of up to BATCH names the models gave a usable answer
    for. A name that is missing from the result stays unknown and is asked
    about again the next night. ``known`` gives the food another name in the
    same English already has: it heads the list, so one food keeps one row."""
    failures = failures or Failures()
    if failures.count >= MAX_FAILURES:
        return []
    try:
        found = await _match(names, known)
    except HTTPException:
        # Every model failed on it, or refused what one of the names says.
        logger.warning("food lookup: no answer for %d names", len(names))
        found = None
        failures.count += 1
        if len(names) == 1:
            failures.alone += names
    if found is not None or len(names) < 2:
        return found or []
    # An answer that skipped a line fits no name. Half the list next, so that
    # one odd name cannot keep the others waiting night after night.
    half = len(names) // 2
    return [*await match_names(names[:half], known, failures), *await match_names(names[half:], known, failures)]


async def _match(names: Sequence[Name], known: Callable[[str], Food | None]) -> list[Match] | None:
    """The matches, or None when an answer does not have one entry a name."""
    clean = [Name(_plain(n.key), _plain(n.written)) for n in names]
    named = (await llm_client.chat_json(
        system_prompt=_SYSTEM, user_prompt=_prompt("food_name.jinja", names=clean), response_model=NamedFoods,
    )).foods
    if len(named) != len(names):
        return None
    out: list[Match] = []
    asked: list[tuple[Name, str, str, list[Food]]] = []
    expected: list[float] = []
    for name, tidy, food in zip(names, clean, named, strict=True):
        english = _plain(food.english).lower()
        # The review's "no" counts in any wording: "křidélka" is a chicken wing too.
        wanted = food.is_food and not is_refused("en", english)
        rows = candidates([english, *food.search[:8], tidy.key]) if wanted else []
        if rows and (same := known(english)) is not None:
            rows = [same, *(r for r in rows if r.id != same.id)]
        if rows:
            asked.append((name, english, tidy.written, rows))
            expected.append(food.kcal)
        else:
            out.append(Match(name, english))
    if not asked:
        return out
    context: list[dict[str, object]] = [
        {"english": english, "written": written, "rows": rows} for _, english, written, rows in asked
    ]
    first = await _picks(context, None)
    checker = answered_by()
    second = await _picks(context, second_model())
    if first is None or second is None:
        return None
    if checker == answered_by():
        # One model twice is no second opinion (the other is down): not tonight.
        logger.warning("food lookup: no two models answered, %d names wait", len(asked))
        return out
    for (name, english, _, _), kcal, a, b in zip(asked, expected, first, second, strict=True):
        fit = [r for r in (a, b) if r and plausible(r, kcal) and key_fits(name.lang, name.key, r.name)]
        if a is None or b is None or len(fit) < 2:
            # One of them sees nothing that fits, or a row is not what it is
            # called, or cooked where the name is raw. Better no figure than a
            # doubtful one.
            if a and b:
                logger.info("food lookup: %.0f kcal expected, rows have %.0f and %.0f", kcal, a.kcal, b.kcal)
            out.append(Match(name, english))
        elif alike(a, b):
            out.append(Match(name, english, food=b))
        else:
            out.append(Match(name, english, food=a, other=b))
    return out


async def _picks(context: list[dict[str, object]], model: ModelEntry | None) -> list[Food | None] | None:
    """The chosen food for each entry, or None for an answer of the wrong length."""
    with first_choice(model):
        picks = (await llm_client.chat_json(
            system_prompt=_SYSTEM, user_prompt=_prompt("food_pick.jinja", foods=context), response_model=RowPicks,
        )).picks
    if len(picks) != len(context):
        return None
    out: list[Food | None] = []
    for pick, entry in zip(picks, context, strict=True):
        rows = entry["rows"]
        assert isinstance(rows, list)
        out.append(rows[pick.row - 1] if pick.row is not None and 1 <= pick.row <= len(rows) else None)
    return out


async def same_foods(names: Sequence[tuple[str, str]]) -> list[list[int]]:
    """Which of the (English name, key) pairs are one food under several names,
    as groups of positions. A number the list does not have is dropped."""
    if len(names) < 2:
        return []
    shown = [{"english": _plain(english), "key": _plain(key)} for english, key in names]
    answer = await llm_client.chat_json(
        system_prompt=_SYSTEM, user_prompt=_prompt("food_same.jinja", names=shown), response_model=SameFoods,
    )
    groups = [sorted({n - 1 for n in group if 1 <= n <= len(names)}) for group in answer.groups]
    return [g for g in groups if len(g) > 1]


async def judge(disputes: Sequence[Dispute]) -> list[Ruling | None]:
    """One ruling for each dispute: what both models say, "unsure" when they
    differ, None when one of them did not answer. The second model sees the two
    rows the other way round, so a habit of taking the first one cannot pass
    for agreement."""
    swap: dict[Answer, Answer] = {"first": "second", "second": "first"}
    tidy = [Dispute(_plain(d.names), d.first, d.second) for d in disputes]
    turned = [Dispute(d.names, d.second, d.first) for d in tidy]
    a = await _rulings(tidy, None)
    who = answered_by()
    b = await _rulings(turned, second_model())
    if who == answered_by() or not len(a) == len(b) == len(disputes):
        logger.warning("food lookup: no two models ruled, %d disputes wait", len(disputes))
        return [None for _ in disputes]
    out: list[Ruling | None] = []
    for one, other in zip(a, b, strict=True):
        theirs = swap.get(other.answer, other.answer)
        # The first model's words name the rows in the order the owner reads them.
        out.append(Ruling(why=one.why[:600], answer=one.answer if one.answer == theirs else "unsure"))
    return out


async def _rulings(disputes: Sequence[Dispute], model: ModelEntry | None) -> list[Ruling]:
    with first_choice(model):
        return (await llm_client.chat_json(
            system_prompt=_SYSTEM, user_prompt=_prompt("food_judge.jinja", disputes=disputes), response_model=Rulings,
        )).rulings


def _plain(text: str) -> str:
    """One line, without the brackets that fence user text in a prompt."""
    return " ".join("".join(c if c.isprintable() and c not in "<>" else " " for c in text).split())[:120]
