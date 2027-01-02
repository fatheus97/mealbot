"""What our own rules make of answers the AI gave once, measured again for nothing.

    python -m evals.replay                  the numbers now
    python -m evals.replay --examples 20    and what is behind them
    python -m evals.replay --write          keep them as the ones to compare with

The steps after the model (screens, wording, names, nutrients) are plain code, so a
recorded answer measures them as well as a new one would. ``recordings/days.jsonl.gz``
holds such answers, every one to a made-up request; ``recordings/numbers.txt`` is what
our code made of them when it last changed, and a test compares the two. A change of a
rule therefore shows in its pull request as changed numbers, better or worse.

A change of the prompt, or of the model, needs new answers: ``evals.run`` asks only for
those whose prompt changed and takes the rest from here (``--record`` adds the new ones).
"""

import argparse
import csv
import gzip
import hashlib
import re
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date
from functools import cache
from pathlib import Path
from typing import Final

from pydantic import BaseModel

from app.core.ages import AgeBand
from app.core.diet_foods import is_off_the_diet, with_diet_allergens
from app.core.dietary import Allergen, DietType
from app.core.food_key import does_as_well, food_key, line_key
from app.core.meal_types import MAIN_MEALS, MealType
from app.core.names_table import shelf_rows
from app.core.nutrition_reference import nutrition_reference
from app.core.shelf_names import in_table, shelf_name
from app.core.tins import tin_of
from app.models.plan_models import (
    GRAMS_BASIS,
    IngredientAmount,
    MealPlanRequest,
    PlannedMeal,
    SingleDayResponse,
    StockItemDTO,
    TriedDish,
)
from app.services.allergen_screen import screen_meals_for_allergens
from app.services.another_dish import wants_another, wants_it_used_up
from app.services.cooking_time import allow_for_the_work
from app.services.czech_slips import correct_czech_slips
from app.services.diet_screen import foods_off_the_diet, read_by_name
from app.services.egg_dishes import EGG_DISH, enough_eggs
from app.services.fridge_dates import keep_time_of, shipped_dates
from app.services.grains import cover_or_drain
from app.services.infant_screen import screen_meals_for_infant
from app.services.left_out import leave_out, leave_out_of_the_plan
from app.services.nutrition import day_nutrition, missing_key
from app.services.odd_dishes import SWEET, odd_foods, told_by
from app.services.oven import bakes, heat_the_oven
from app.services.recipe_wording import (
    cook_through,
    is_soaked,
    mend_letters,
    needs_soaking,
    say_how_pulses_come,
    tidy_wording,
)
from app.services.salt import (
    salt_as_listed,
    salt_the_eggs,
    salt_the_water,
    salt_to_taste,
    taste_a_main,
)
from app.services.seasonings import list_what_is_used, paprika_for_goulash, pepper_gently
from app.services.step_amounts import BATTER, lemon_as_listed, thicken_batter
from app.services.step_order import pasta_waits, sauce_before_pasta, toast_before_eggs
from app.services.week_outline import eatable, holds_avoided, is_avoided, may_be_eaten
from app.services.white_meat import fry_pieces_briefly

FOLDER = Path(__file__).resolve().parent / "recordings"
DAYS = FOLDER / "days.jsonl.gz"
NUMBERS = FOLDER / "numbers.txt"
REPLIES = FOLDER / "replies.tsv"


class Recording(BaseModel):
    """One day as the model wrote it."""

    case: str
    repeat: int
    model: str
    day: date
    #: ``asked()`` of what was sent. Empty for answers from before it was kept: they
    #: measure our rules, but never stand in for a new answer.
    asked: str = ""
    #: Our own rules of that day had been over it already, so it says nothing about how
    #: often they have to step in: counted for names and nutrition only.
    finished: bool = False
    request: MealPlanRequest
    answer: SingleDayResponse


def asked(system: str, prompt: str, schema: type[BaseModel]) -> str:
    """The same for the same question: the prompts and the shape of the answer. The model
    is kept beside it, and how it is called is fixed per model in ``app/llm/client.py``:
    after a change there, ask with ``--fresh``."""
    text = "\0".join((system, prompt, str(schema.model_json_schema())))
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def load(path: Path = DAYS) -> list[Recording]:
    if not path.exists():
        return []
    with gzip.open(path, "rt", encoding="utf-8") as lines:
        return [Recording.model_validate_json(line) for line in lines]


def save(recordings: Iterable[Recording], path: Path = DAYS) -> None:
    """Sorted and without a time stamp, so the same answers make the same file."""
    rows = sorted(recordings, key=lambda r: (r.case, r.model, r.day, r.repeat))
    text = "".join(r.model_dump_json(exclude_defaults=True) + "\n" for r in rows)
    path.write_bytes(gzip.compress(text.encode("utf-8"), mtime=0))


def add(new: Sequence[Recording], path: Path = DAYS) -> None:
    """The new answers in place of the same model's older ones to the same cases. An
    older one to the very same question stays, unless it is the same repeat."""
    again = {(r.case, r.model): r.asked for r in new}
    repeats = {(r.case, r.model, r.repeat) for r in new}
    save([*(r for r in load(path) if again.get((r.case, r.model), r.asked) == r.asked
            and (r.case, r.model, r.repeat) not in repeats), *new], path)


@dataclass
class Number:
    step: str
    what: str
    value: int = 0
    of: int = 0
    examples: list[str] = field(default_factory=list)

    def count(self, hit: bool, example: str = "") -> None:
        self.of += 1
        self.value += hit
        if hit and example:
            self.examples.append(example)

    def line(self) -> str:
        share = f"{100 * self.value / self.of:.0f} %" if self.of else "-"
        return f"{self.step:<16} {self.what:<66} {self.value:>4} of {self.of:<4} {share:>5}"


def _screens(recordings: Sequence[Recording]) -> list[Number]:
    allergens = Number("plan.allergens", "days sent back for an allergen")
    infants = Number("plan.infants", "days sent back for what a small child must not get")
    diets = Number("plan.diets", "days sent back for food off the diet")
    for r in recordings:
        if r.finished:
            continue  # they passed these screens already
        req, meals, where = r.request, r.answer.meals, f"{r.case} ({r.model})"
        banned = with_diet_allergens(req.allergens, req.diet_types)
        if banned:
            hits = screen_meals_for_allergens(meals, banned, language=req.language)
            allergens.count(bool(hits), f"{where}: " + "; ".join(f"{v.ingredient} ({v.matched_term})" for v in hits))
        if req.youngest is not None:
            found = screen_meals_for_infant(meals, language=req.language, youngest=req.youngest)
            infants.count(bool(found), f"{where}: " + "; ".join(f"{v.ingredient} ({v.matched_term})" for v in found))
        if read_by_name(req.diet_types):
            off = foods_off_the_diet(meals, req.diet_types, language=req.language, allowed=())
            diets.count(bool(off), f"{where}: " + "; ".join(off))
    return [allergens, infants, diets]


def _tidied(meal: PlannedMeal, req: MealPlanRequest) -> PlannedMeal:
    meal = meal.model_copy(deep=True)
    meal.grams_basis = GRAMS_BASIS  # as an answer of today; it only says how the grams are meant
    mend_letters([meal])
    correct_czech_slips([meal])
    say_how_pulses_come([meal], home=[i.name for i in req.stock_items], tins=req.youngest is not AgeBand.BABY)
    thicken_batter([meal])
    cook_through([meal])
    heat_the_oven([meal])
    fry_pieces_briefly([meal])
    tidy_wording([meal])
    if not req.stock_only:
        enough_eggs([meal], [req.portions or req.people_count], req.youngest)
    salt_as_listed([meal], req.youngest)
    salt_to_taste([meal])
    toast_before_eggs([meal])
    taste_a_main([meal])
    salt_the_water([meal], req.youngest, req.diet_types)
    salt_the_eggs([meal], req.youngest, req.diet_types)
    cover_or_drain([meal])
    pepper_gently([meal])
    paprika_for_goulash([meal])
    lemon_as_listed([meal])
    list_what_is_used([meal])
    sauce_before_pasta([meal])
    allow_for_the_work([meal])
    return meal


_GRAMS = re.compile(r"(?<![\d.,])(\d+(?:[.,]\d+)?) g\b[^,.;]{0,30}")


def _wording(recordings: Sequence[Recording]) -> list[Number]:
    steps = Number("plan.wording", "recipes whose steps our rules put right")
    grams = Number("plan.wording", "recipes with 15 g or less of something still in grams")
    batter = Number("plan.wording", "pancakes and waffles whose batter would be like water")
    names = Number("plan.title", "dishes whose name our rules put right")
    for r in recordings:
        for meal in r.answer.meals:
            tidy = _tidied(meal, r.request)
            if not r.finished:
                changed = [f"{a}\n      now: {b}" for a, b in zip(meal.steps, tidy.steps, strict=False) if a != b]
                steps.count(tidy.steps != meal.steps, "\n    ".join(changed))
            if r.request.language in ("Czech", "English"):  # the languages our rules speak
                left = [m[0] for step in tidy.steps for m in _GRAMS.finditer(step) if float(m[1].replace(",", ".")) <= 15]
                grams.count(bool(left), "; ".join(left))
            if BATTER.search(meal.name):
                thick = meal.model_copy(deep=True)
                thicken_batter([thick])
                batter.count(thick != meal, meal.name)
            names.count(tidy.name != meal.name, f"{meal.name}\n      now: {tidy.name}")
    return [steps, grams, batter, names]


def _proofread(_: Sequence[Recording]) -> list[Number]:
    """``proofread.tsv``: what three AIs reading as Czech proofreaders were sure about in 364 recorded
    recipes, before the rules of ``czech_phrases.py``. The rules were written from two of the three
    (``rules_from_it``). A mistake counts as gone when its words are."""
    seen = Number("plan.wording", "mistakes in Czech the rules were written from, still there")
    fresh = Number("plan.wording", "mistakes in Czech the rules had not seen, still there")
    good = Number("plan.wording", "correct Czech sentences our rules change all the same")
    with (FOLDER / "proofread.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            name = row["written"] if row["where"] == "name" else "-"
            steps = ["Nakrájejte řízek.", *([] if row["where"] == "name" else [row["written"]])]
            meal = PlannedMeal(name=name, meal_type=MealType.HOT_DINNER, ingredients=[], steps=steps)
            tidy_wording([meal])
            now = " ".join(f"{meal.name} {' '.join(meal.steps)}".split())
            (seen if row["rules_from_it"] == "yes" else fresh).count(row["wrong"] in now, f"{row['wrong']}\n      right: {row['right']}")
    # Written by an AI that had not seen the rules, to be left alone.
    for line in (FOLDER / "good-czech.txt").read_text(encoding="utf-8").splitlines():
        meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[], steps=["Nakrájejte řízek.", line])
        tidy_wording([meal])
        good.count(meal.steps[1] != line, f"{line}\n      now: {meal.steps[1]}")
    return [seen, fresh, good]


def _times(recordings: Sequence[Recording]) -> list[Number]:
    """``times.tsv``: how long 120 recorded recipes take by two AIs in the role of a cook, who did
    not see what the model had said. They are a minute apart on average, five are a difference."""
    short = Number("plan.wording", "recipes said to take 5 minutes or more less than they do")
    long = Number("plan.wording", "recipes said to take 5 minutes or more longer than they do")
    meals = {
        (r.case, str(r.repeat), r.model, str(r.day), meal.name): (meal, r.request) for r in recordings for meal in r.answer.meals
    }
    with (FOLDER / "times.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            if (asked := meals.get((row["case"], row["repeat"], row["model"], row["day"], row["name"]))) is None:
                continue  # an older answer, see --since
            meal = _tidied(*asked)
            real = (int(row["first_reader"]) + int(row["second_reader"])) / 2
            off = (meal.total_time_minutes or 0) - real
            short.count(off <= -5, f"{meal.name}: said {meal.total_time_minutes}, takes {real:g}")
            long.count(off >= 5, f"{meal.name}: said {meal.total_time_minutes}, takes {real:g}")
    return [short, long]


def _waiting(recordings: Sequence[Recording]) -> list[Number]:
    cold = Number("plan.wording", "drained pasta or rice that waits 10 minutes or more for the rest")
    for r in recordings:
        for meal in r.answer.meals:
            if (minutes := pasta_waits(_tidied(meal, r.request))) is not None:
                cold.count(minutes >= 10, f"{meal.name}: {minutes} minutes")
    return [cold]


def _salted(recordings: Sequence[Recording]) -> list[Number]:
    """``salt.tsv``: 54 December dishes with broth or soy sauce, tasted on paper by two AIs in the role of a cook,
    each dish by one as the model wrote it and by the other with the rule (``services/salt.py``)."""
    salty = Number("plan.wording", "dishes a cook finds too salty, still salted by the spoon")
    meals = {meal.name.lower(): (meal, r.request) for r in reversed(recordings) if r.day >= date(2026, 12, 1) for meal in reversed(r.answer.meals)}
    with (FOLDER / "salt.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            if row["as_written"] == "HIGH" and (asked := meals.get(row["name"].lower())):
                salty.count(not re.search("ochutn|Taste", " ".join(_tidied(*asked).steps[-2:])), row["name"])
    return [salty]


def _pulses(recordings: Sequence[Recording]) -> list[Number]:
    unsaid = Number("safe.pulses", "recipes with beans the AI called neither a tin nor soaked")
    left = Number("safe.pulses", "the same after our rule")
    for r in recordings:
        for meal in r.answer.meals:
            tidy = _tidied(meal, r.request)
            if any(tin_of(i.name, i.name_en) or needs_soaking(i.name) for i in tidy.ingredients if _BEANS.search(i.name)):
                said = f"{meal.name}: {', '.join(i.name for i in meal.ingredients if needs_soaking(i.name))}"
                unsaid.count(_unsaid(meal), said)
                left.count(_unsaid(tidy), said)
    return [unsaid, left]


_BEANS = re.compile(r"\b(?:beans?|chickpeas?|garbanzos?|fazole|cizrna)\b", re.I)


def _unsaid(meal: PlannedMeal) -> bool:
    return any(needs_soaking(i.name) and not is_soaked(i.name, meal) for i in meal.ingredients)


def _cooked(recordings: Sequence[Recording]) -> list[Number]:
    """Where the AI left poultry, pork, liver or mince pink, or fried liver without a word on when it is done."""
    pink = Number("safe.cooked", "recipes where our rule has meat cooked through")
    for r in recordings:
        for meal in r.answer.meals:
            tidy = meal.model_copy(deep=True)
            cook_through([tidy])
            pink.count(tidy.steps != meal.steps, meal.name)
    return [pink]


def _ovens(recordings: Sequence[Recording]) -> list[Number]:
    cold = Number("plan.wording", "recipes that bake and never said to heat the oven, now they do")
    for r in recordings:
        for meal in r.answer.meals:
            tidy = meal.model_copy(deep=True)
            heat_the_oven([tidy])
            if bakes(meal):
                cold.count(len(tidy.steps) > len(meal.steps), meal.name)
    return [cold]


_BOILED_IN_WATER: Final = re.compile(r"(?:potato|pasta|noodle|\brice|quinoa|brambor|těstovin|nudl|rýž)[^.]*(?:\bwater|\bvod)", re.IGNORECASE)


def _by_the_cook(recordings: Sequence[Recording]) -> list[Number]:
    """How often the model makes the faults a cook named most in January 2027, which our rules put right."""
    salty = Number("plan.wording", "recipes that salt the meat or the dish too much, now as listed")
    dry = Number("plan.wording", "recipes that fry pieces of chicken breast too long, now 8 minutes")
    plain = Number("plan.wording", "recipes that boil potatoes, pasta or grains in unsalted water, now salted")
    hot = Number("plan.wording", "recipes for two with a teaspoon of pepper or more, now half a one")
    cold = Number("plan.wording", "egg dishes whose bread is toasted after the eggs, now before")
    wet = Number("plan.wording", "recipes that boil rice, quinoa or bulgur with no lid and no draining, now said")
    small = Number("plan.wording", "scrambled eggs and omelettes with one egg a head, now with two")
    listed = Number("plan.wording", "recipes whose list has other salt, spices or oil than the steps, now the same")
    for r in recordings:
        for meal in r.answer.meals:
            tidy = meal.model_copy(deep=True)
            foods = "; ".join(ing.name for ing in meal.ingredients)
            tidy_wording([tidy])
            steps = list(tidy.steps)
            if EGG_DISH.search(meal.name) and not r.request.stock_only:
                enough_eggs([tidy], [r.request.portions or r.request.people_count], r.request.youngest)
                small.count(tidy.steps != steps, meal.name)
                steps = list(tidy.steps)
            salt_as_listed([tidy], r.request.youngest)
            if re.search(r"\b(?:sůl|soľ|salt)(?:;|$)", foods, re.IGNORECASE):
                salty.count(tidy.steps != steps, meal.name)
                steps = list(tidy.steps)
                salt_the_water([tidy], r.request.youngest, r.request.diet_types)
                if _BOILED_IN_WATER.search(" ".join(steps)):
                    plain.count(tidy.steps != steps, meal.name)
            steps = list(tidy.steps)
            fry_pieces_briefly([tidy])
            if re.search(r"(?:kuřecí|krůtí|kuracie|chicken|turkey) (?:prs|breast)", foods, re.IGNORECASE):
                dry.count(tidy.steps != steps, meal.name)
            steps = list(tidy.steps)
            cover_or_drain([tidy])
            if re.search(r"\b(?:rýž|ryž|rice|quino|bulgur)", foods, re.IGNORECASE):
                wet.count(tidy.steps != steps, meal.name)
            steps = list(tidy.steps)
            toast_before_eggs([tidy])
            if re.search(r"\b(?:toast|opečte)", " ".join(steps), re.IGNORECASE) and re.search(r"\b(?:egg|vejce|vajce)", foods, re.IGNORECASE):
                cold.count(tidy.steps != steps, meal.name)
            salt_to_taste([tidy])
            salt_the_eggs([tidy], r.request.youngest, r.request.diet_types)
            steps = list(tidy.steps)
            pepper_gently([tidy])
            if re.search(r"pepř|pepper", foods, re.IGNORECASE):
                hot.count(tidy.steps != steps, meal.name)
            amounts = [(ing.name, ing.quantity_grams) for ing in tidy.ingredients]
            list_what_is_used([tidy])
            off = [f"{name} {grams:g} g, in the steps {ing.quantity_grams:g} g" for (name, grams), ing in zip(amounts, tidy.ingredients, strict=True) if grams != ing.quantity_grams]
            listed.count(bool(off), f"{meal.name}: {'; '.join(off)}")
    return [salty, dry, plain, small, cold, wet, hot, listed]


#: What a grown-up's lunch or dinner should stay between, in kcal. Wide on purpose: a soup is
#: light and a schnitzel is not. A child at the table counts as a whole person here.
_ONE_PLATE: Final = range(300, 1301)


def _nutrition(recordings: Sequence[Recording]) -> list[Number]:
    ref = nutrition_reference()
    out = []
    plates = Number("plan.day", "main meals under 300 or over 1,300 kcal a person")
    for language in ("Czech", "English", "Slovak"):
        whole = Number("plan.nutrition", f"{language} meals with every figure")
        none = Number("plan.nutrition", f"{language} meals with no figure at all")
        for r in recordings:
            if r.request.language != language:
                continue
            day = SingleDayResponse(meals=[_tidied(m, r.request) for m in r.answer.meals])
            [figures] = day_nutrition([day], language=language, people_count=r.request.people_count, ref=ref)
            for meal, figure in zip(day.meals, figures.meals, strict=True):
                if meal.leftover_of is not None:
                    continue
                lacks = [f"{i.name} ({key[1]}, {i.quantity_grams:g} g)"
                         for i in meal.ingredients if (key := missing_key(i, language, ref))]
                whole.count(bool(figure.complete))
                none.count(figure.withheld_reason is not None, f"{meal.name}: {', '.join(lacks) or figure.withheld_reason}")
                if figure.complete and figure.per_serving and meal.meal_type in MAIN_MEALS and r.request.youngest != AgeBand.BABY:
                    kcal = round(figure.per_serving.kcal)
                    plates.count(kcal not in _ONE_PLATE, f"{meal.name}: {kcal} kcal")
        out += [whole, none]
    return [plates, *out]


def _names(_: Sequence[Recording]) -> list[Number]:
    """The names a food can have in the fridge. No answer is needed for them, and they
    are food people buy, not only what a recipe of ours asked for."""
    ref = nutrition_reference()
    out = []
    for lang, language in (("cs", "Czech"), ("en", "English")):
        lacks = Number("nutrition.table", f"{language} names of our fridge without figures")
        for name in sorted({shelf for of, _name, shelf in shelf_rows() if of == lang}):
            food = IngredientAmount(name=name, quantity_grams=100)
            lacks.count(missing_key(food, language, ref) is not None, name)
        out.append(lacks)
    return out


def _wishes(_: Sequence[Recording]) -> list[Number]:
    """Typed wishes in ``wishes.tsv`` with what the dish must not have then and what it still
    may, both as "máslo/butter" ("-": none). ">>" stands between two replies to one meal.
    Made up by AIs, one of them told to break the rule."""
    wrong = Number("meal.wish", "typed wishes that would refuse a food people did not turn down")
    left = Number("meal.wish", "typed refusals of a food that only the AI keeps to")
    with (FOLDER / "wishes.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            language = {"cs": "Czech", "sk": "Slovak"}.get(row["language"], "English")
            req = leave_out(MealPlanRequest(language=language), row["wish"].split(" >> "))
            gone, stays = ([_refused(food, req) for food in row[column].split(";") if food != "-"] for column in ("gone", "stays"))
            wrong.count(any(stays), row["wish"])
            if gone:
                left.count(not all(gone), row["wish"])
    return [wrong, left]


def _tastes(_: Sequence[Recording]) -> list[Number]:
    """``plan-wishes.tsv``: what families typed among the tastes of a plan, made up by an AI
    that did not know the rule, with foods that must be in no dish then ("-": none) and foods
    that still may."""
    left = Number("plan.wish", "foods refused among the tastes of a plan that only the AI keeps out")
    wrong = Number("plan.wish", "wishes of a plan that hide a food nobody turned down")
    with (FOLDER / "plan-wishes.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            language = {"cs": "Czech", "sk": "Slovak"}.get(row["language"], "English")
            req = leave_out_of_the_plan(MealPlanRequest(language=language, taste_preferences=[row["wish"]]))
            for food in row["gone"].split(";"):
                if food != "-":
                    left.count(may_be_eaten(food, req), f"{row['wish']}: {food}")
            wrong.count(not all(may_be_eaten(food, req) for food in row["stays"].split(";")), row["wish"])
    return [left, wrong]


def _hidden(_: Sequence[Recording]) -> list[Number]:
    """``avoid.tsv``: foods people do not eat, and which names of our fridge belong to each
    ("gone") or may ("either"). Written by an AI that had the names and not the rule."""
    left = Number("plan.fridge", "fridge names of a food they do not eat that stay in sight")
    wrong = Number("plan.fridge", "fridge names hidden for a food they are not")
    shelf = {lang: sorted({name for other, _, name in shelf_rows() if other == lang}) for lang in ("cs", "en")}
    with (FOLDER / "avoid.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            req = MealPlanRequest(language="Czech" if row["language"] == "cs" else "English", avoid_ingredients=[row["avoided"]])
            hidden = {name for name in shelf[row["language"]] if is_avoided(name, req)}
            gone, either = ({*row[column].split(";")} - {"-"} for column in ("gone", "either"))
            for name in sorted(gone):
                left.count(name not in hidden, f"{row['avoided']}: {name}")
            for name in sorted(hidden):
                wrong.count(name not in gone | either, f"{row['avoided']}: {name}")
    return [left, wrong]


#: Who a line of ``diets.tsv`` is about, when it is no diet.
_CHILDREN = {"baby": AgeBand.BABY, "toddler": AgeBand.THREE_AND_FOUR, "school": AgeBand.SCHOOL}


def _diets(_: Sequence[Recording]) -> list[Number]:
    """``diets.tsv``: which names of our fridge a diet or a child does not get, written like
    ``avoid.tsv``. What the AI is shown is measured, so ``eatable`` with all it asks.
    ``diets-more.tsv`` is what a second AI made up to break the rule."""
    def _of(row: dict[str, str]) -> MealPlanRequest:
        age = _CHILDREN.get(row["who"])
        return MealPlanRequest(
            language="Czech" if row["language"] == "cs" else "English", child_age=age, diet_types=[] if age else [DietType(row["who"])],
        )

    out = []
    shelf = {lang: sorted({name for other, _, name in shelf_rows() if other == lang}) for lang in ("cs", "en")}
    with (FOLDER / "diets.tsv").open(encoding="utf-8", newline="") as file:
        rows = list(csv.DictReader(file, delimiter="\t", quoting=csv.QUOTE_NONE))
    with (FOLDER / "diets-more.tsv").open(encoding="utf-8", newline="") as file:
        more = list(csv.DictReader(file, delimiter="\t", quoting=csv.QUOTE_NONE))
    for step, of_children, whom in (("safe.diets", False, "a diet"), ("safe.children", True, "a child")):
        left = Number(step, f"foods not for {whom} that stay in sight")
        wrong = Number(step, f"foods hidden from {whom} that need not be")
        for row in rows:
            if ((who := row["who"]) in _CHILDREN) is not of_children:
                continue
            seen = {item.name for item in eatable([StockItemDTO(name=name, quantity_grams=1) for name in shelf[row["language"]]], _of(row))}
            gone, either = ({*row[column].split(";")} - {"-"} for column in ("gone", "either"))
            for name in sorted(gone):
                left.count(name in seen, f"{who}: {name}")
            for name in shelf[row["language"]]:
                if name not in seen:
                    wrong.count(name not in gone | either, f"{who}: {name}")
        for row in more:
            if ((who := row["who"]) in _CHILDREN) is of_children:
                shown = eatable([StockItemDTO(name=row["food"], quantity_grams=1)], _of(row))
                if row["label"] == "H":
                    left.count(bool(shown), f"{who}: {row['food']}")
                elif not shown:
                    wrong.count(True, f"{who}: {row['food']}")
        out += [left, wrong]
    return out
def _products(_: Sequence[Recording]) -> list[Number]:
    """``products.tsv``: the names of our fridge with the allergens each holds and may hold.
    Written by an AI that had the names and not the lists."""
    missed = Number("safe.allergens", "allergens in a food by its name that the lists do not see")
    wrong = Number("safe.allergens", "allergens the lists see in a food that has none of them")
    screened = [allergen for allergen in Allergen if allergen != Allergen.SULPHITES]
    with (FOLDER / "products.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            name = row["name"]
            dish = PlannedMeal(name="Dish", meal_type=MealType.DINNER, steps=[], ingredients=[IngredientAmount(name=name, name_en=name, quantity_grams=100)])
            language = "Czech" if row["language"] == "cs" else "English"
            seen = {hit.allergen.value for hit in screen_meals_for_allergens([dish], screened, language=language)}
            holds, may = ({*row[column].split(";")} - {"-"} for column in ("contains", "may"))
            for allergen in sorted(holds):
                missed.count(allergen not in seen, f"{name}: {allergen}")
            for allergen in sorted(seen):
                wrong.count(allergen not in holds | may, f"{name}: {allergen}")
    return [missed, wrong]


def _refused(food: str, req: MealPlanRequest) -> bool:
    name, _, english = food.partition("/")
    ing = IngredientAmount(name=name or english, name_en=english or None, quantity_grams=100)
    dish = PlannedMeal(name="Dish", meal_type=MealType.DINNER, ingredients=[ing], steps=[])
    return holds_avoided(ing, req) or bool(screen_meals_for_allergens([dish], req.allergens, language=req.language))


def _listed(days: Sequence[Recording]) -> list[Number]:
    """Two meals of a day use one food, by its English name: the list has to see it as one."""
    twice = Number("cook.list", "foods of two meals the shopping list would show on two lines")
    for day in days:
        used: dict[str, dict[int, str]] = {}
        for place, meal in enumerate(day.answer.meals):
            for ing in meal.ingredients:
                used.setdefault((ing.name_en or ing.name).lower().strip(), {})[place] = ing.name
        for names in used.values():
            if len(names) > 1:
                twice.count(len({food_key(name) for name in names.values()}) > 1, " / ".join(sorted(set(names.values()))))
    return [twice]


def _stand_ins(_: Sequence[Recording]) -> list[Number]:
    """``stand_ins.tsv``: 745 foods recipes ask for, each with what two AIs in the role of a cook would
    take instead from a full kitchen rather than go to the shop ("-": nothing would do)."""
    bought = Number("plan.shopping", "foods a cook has something for at home and the list buys anyway")
    spoiled = Number("plan.shopping", "foods the list leaves out that a cook would go to the shop for")
    with (FOLDER / "stand_ins.tsv").open(encoding="utf-8", newline="") as file:
        rows = [(row["lang"], row["asked"], row["home"].split(", ")) for row in csv.DictReader(file, delimiter="\t")]
    kitchen = {lang: {food for other, _, home in rows if other == lang for food in home} - {"-"} for lang in ("cs", "en")}
    for lang, asked, home in rows:
        does = {food_key(asked), *does_as_well(food_key(asked))}
        ours = {food for food in kitchen[lang] if food_key(food) in does}
        if home != ["-"]:
            bought.count(not ours & set(home), f"{asked} / {home[0]}")
        wrong = sorted(food for food in ours - set(home) if food_key(food) != food_key(asked))
        spoiled.count(bool(wrong), f"{asked} / {', '.join(wrong)}")
    return [bought, spoiled]


def _one_line(_: Sequence[Recording]) -> list[Number]:
    """``one_line.tsv``: 290 pairs of foods on one week's list, and whether the same two cooks would put
    "one" of them into the basket for both dishes or "two"."""
    doubled = Number("plan.shopping", "two foods a cook buys as one and the list shows on two lines")
    lost = Number("plan.shopping", "two foods a cook buys apart and the list shows on one line")
    with (FOLDER / "one_line.tsv").open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file, delimiter="\t"):
            together, pair = line_key(row["one"]) == line_key(row["other"]), f"{row['one']} / {row['other']}"
            if row["lines"] == "one":
                doubled.count(not together, pair)
            else:
                lost.count(together, pair)
    return [doubled, lost]


def _taken(recordings: Sequence[Recording]) -> list[Number]:
    """A name that shares a word with a food at home and still counts as another: "rajče" beside
    "rajčata" would leave food in the fridge for ever. "Mletá paprika" beside "červená paprika" is
    right, and so is every pair our table has figures for as two foods."""
    ref = nutrition_reference()
    apart = Number("cook.taken", "foods named almost like one at home that cooking does not take from it")

    def starts(name: str) -> set[str]:
        return {word[:4] for word in name.lower().split() if len(word) > 2}

    def food(name: str) -> str | None:
        row = ref.lookup("cs", name) or ref.lookup("en", name)
        return row and row[0].food

    for r in recordings:
        home = {item.name: food_key(item.name) for item in r.request.stock_items}
        for ing in (ing for meal in r.answer.meals for ing in meal.ingredients) if home else ():
            key = food_key(ing.name)
            if {key, *does_as_well(key)} & set(home.values()):
                apart.count(False, "")
            elif near := [name for name in home if starts(name) & starts(ing.name)]:
                mine, theirs = food(ing.name), {food(name) for name in near}
                apart.count(None in {mine, *theirs} or mine in theirs, f"{ing.name} / {near[0]}")
    return [apart]


def _makes_sense(recordings: Sequence[Recording]) -> list[Number]:
    """As the model wrote them, where nobody asked for such a dish: the app asks for another one once."""
    odd = Number("plan.sense", "breakfasts and snacks with food that makes nonsense of them, as the model makes them")
    for r in recordings:
        for meal in r.answer.meals:
            if meal.meal_type in SWEET and r.request.youngest != AgeBand.BABY:
                odd.count(bool(odd_foods(meal.name, [ing.name for ing in meal.ingredients], meal.meal_type, told_by(r.request))), meal.name)
    return [odd]


def _storage(_: Sequence[Recording]) -> list[Number]:
    """Raw meat and fish first: a wrong guess of the AI matters most there. What is one the
    diet and allergen words say, so the total moves when those change."""
    guessed = Number("safe.storage", "fridge names of meat and fish our table has no storage time for")
    seafood = [Allergen.FISH, Allergen.CRUSTACEANS, Allergen.MOLLUSCS]
    dates = shipped_dates()
    for lang, language in (("cs", "Czech"), ("en", "English")):
        for name in sorted({shelf for other, _, shelf in shelf_rows() if other == lang}):
            dish = PlannedMeal(name="-", meal_type=MealType.DINNER, steps=[], ingredients=[IngredientAmount(name=name, name_en=name, quantity_grams=1)])
            if is_off_the_diet(name, [DietType.VEGETARIAN]) or screen_meals_for_allergens([dish], seafood, language=language):
                time = dates.keep_time(name, None, language)
                guessed.count(time is None or time.low_days() is None, name)
    return [guessed]


def _bought(_: Sequence[Recording]) -> list[Number]:
    """``keeps.tsv``: every food of the recorded shopping lists, and how long two AIs in the role of a
    cook say it keeps. What spoils within two weeks goes into the fridge with a date of ours, unless
    its pack has one. Only the foods they were sure of."""
    undated = Number("cook.bought", "fresh food that goes into the fridge without a date")
    longer = Number("cook.bought", "dates of ours later than a cook would keep the food")
    sooner = Number("cook.bought", "dates of ours in half the time a cook would keep the food")
    dates = shipped_dates()
    with (FOLDER / "keeps.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            low, high = int(row["low"]), int(row["high"])
            if row["sure"] != "sure" or row["place"] != "fridge" or low > 14:
                continue
            keeps = keep_time_of(dates.keep_time(row["food"], None, "Czech" if row["lang"] == "cs" else "English"))
            if row["pack"] == "no":
                undated.count(keeps is None, row["food"])
            if keeps is not None:
                longer.count(keeps.low_days > high, f"{row['food']}: {keeps.low_days} days, not {low} to {high}")
                sooner.count(keeps.low_days * 2 < low, f"{row['food']}: {keeps.low_days} days, not {low} to {high}")
    return [undated, longer, sooner]


def _scanned(_: Sequence[Recording]) -> list[Number]:
    """``scanned.tsv``: names the AI gave to foods of made-up receipts."""
    unknown = Number("scan.names", "names a scan gave a food that our table does not know")
    with (FOLDER / "scanned.tsv").open(encoding="utf-8", newline="") as rows:
        for row in csv.DictReader(rows, delimiter="\t", quoting=csv.QUOTE_NONE):
            kept = shelf_name(row["name"], row["name_en"], row["language"])
            unknown.count(not in_table(kept, row["language"]), row["name"])
    return [unknown]


def _another(_: Sequence[Recording]) -> list[Number]:
    """What people answer to a dish they are shown, made up by an AI that did not know the rule."""
    missed = Number("meal.again", "replies wanting another dish and not read so, left to the AI")
    wrong = Number("meal.again", "replies naming a dish or a change, but read as a plain no")
    kept = Number("meal.again", "replies about food to use up and not read so")
    czech = TriedDish(name="Mleté maso s passatou a kuskusem", foods=["mleté hovězí maso", "passata", "kuskus", "mrkev"])
    english = TriedDish(name="Chicken curry with rice", foods=["chicken breast", "coconut milk", "rice", "spinach"])
    with REPLIES.open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file, delimiter="\t", quoting=csv.QUOTE_NONE):
            said, dish = row["reply"], english if row["language"] == "en" else czech
            again = not wants_another(said, dish)
            if row["label"] == "another":
                missed.count(again, said)
            elif row["label"] in ("change", "dish"):
                wrong.count(not again, said)
            elif row["label"] == "useup":
                kept.count(not wants_it_used_up(said), said)
    return [missed, wrong, kept]


STEPS: tuple[Callable[[Sequence[Recording]], list[Number]], ...] = (_screens, _makes_sense, _wording, _proofread, _times, _waiting, _salted, _pulses, _cooked, _ovens, _by_the_cook, _nutrition, _names, _scanned, _bought, _hidden, _diets, _products, _storage, _listed, _stand_ins, _one_line, _taken, _another, _tastes, _wishes)


@cache
def numbers(since: date = date.min) -> tuple[Number, ...]:
    recordings = [r for r in load() if r.day >= since]
    return tuple(n for measure in STEPS for n in measure(recordings))


def table(rows: Iterable[Number]) -> str:
    return "\n".join(n.line().rstrip() for n in rows) + "\n"


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--examples", type=int, default=0, metavar="N", help="show N examples behind each number")
    parser.add_argument("--step", default="", help="only this step, such as plan.nutrition")
    parser.add_argument("--write", action="store_true", help=f"keep the numbers in {NUMBERS.name}")
    parser.add_argument("--since", type=date.fromisoformat, default=date.min, metavar="DAY",
                        help="only answers since this day: what older prompts did wrong may be gone")
    args = parser.parse_args(argv)
    if args.write:
        NUMBERS.write_text(table(numbers()), encoding="utf-8", newline="\n")
    before = NUMBERS.read_text(encoding="utf-8").splitlines() if NUMBERS.exists() else []
    for n in numbers(args.since):
        if args.step and n.step != args.step:
            continue
        print(n.line().rstrip() + ("" if args.since > date.min or n.line().rstrip() in before else "   (changed)"))
        for example in n.examples[: args.examples]:
            print(f"    {example}")


if __name__ == "__main__":
    main()
