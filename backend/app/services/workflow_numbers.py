"""What the steps of ``core/workflows.py`` did lately, counted from what we keep
anyway: the live numbers of the admin's "How it works" tab, by the step's id.

Counts only, over everybody. No number here is about a person, and none reads
allergies, diets or ages: those were given for cooking, not for statistics.
"""

import asyncio
import logging
from collections import Counter, defaultdict
from collections.abc import Sequence
from datetime import UTC, date, datetime, time
from typing import Final, NamedTuple

from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel, col

from app.core.allergen_terms_cs import CZECH_TERMS
from app.core.config import settings
from app.core.dietary_reference import ALLERGEN_INFO
from app.core.names_table import shelf_rows
from app.core.nutrition_reference import nutrition_reference
from app.core.storage_reference import storage_reference
from app.core.workflow_evals import EVALS, SAME_RULE
from app.core.workflows import FLOWS, Step
from app.models.db_models import (
    BillingAlert,
    FeedbackReport,
    LearnedFood,
    LearnedName,
    LlmUsage,
    MachineCorrection,
    MachineGeneration,
    MealEntry,
    MealPlan,
    PageStepCount,
    RuleCount,
    SaleRecord,
    User,
)
from app.models.plan_models import SingleDayResponse
from app.models.workflow_schemas import FlowOut, Live, MeasuredOut, StepOut, WorkflowsResponse
from app.services.learned_foods import learned_table
from app.services.llm_cost import cost_of
from app.services.nutrition import Learned, day_nutrition
from app.services.rule_counts import LONG_WAIT
from app.services.usage_stats import ever_subscribed, pays_now

logger = logging.getLogger(__name__)

#: The step in which the AI works for each LlmUsage.surface.
AI_STEPS: Final = {
    "meal_plan": "plan.day",
    "regenerate": "plan.another",
    "add_meal": "meal.write",
    "single_recipe": "now.write",
    "missing_ingredient": "now.missing",
    "receipt_scan": "scan.receipt",
    "food_lookup": "nutrition.choose",
}
#: How many of the newest plans the nutrition figures are worked out for.
# ponytail: worked out anew at every look, about 5 ms a plan; keep the result once this is slow.
_PLANS: Final = 100

Numbers = dict[str, list[Live]]


class _AskedIn(BaseModel):
    """All that is read of what a plan was asked for: the rest can be about health."""

    language: str | None = None


class _Written(BaseModel):
    days: list[SingleDayResponse]


async def _count(session: AsyncSession, table: type[SQLModel], *where: ColumnElement[bool]) -> int:
    return await session.scalar(select(func.count()).select_from(table).where(*where)) or 0


async def _ai(session: AsyncSession, since: datetime, out: Numbers) -> None:
    """Calls, who answered them, and what one costs."""
    first = settings.model_chain[0]
    calls: Counter[str] = Counter()
    by_first: Counter[str] = Counter()
    czk: defaultdict[str, float] = defaultdict(float)
    used = await session.execute(
        select(
            col(LlmUsage.surface), col(LlmUsage.provider), col(LlmUsage.model), func.count(),
            func.sum(col(LlmUsage.prompt_tokens)), func.sum(col(LlmUsage.total_tokens)),
        )
        .where(col(LlmUsage.created_at) >= since)
        .group_by(col(LlmUsage.surface), col(LlmUsage.provider), col(LlmUsage.model))
    )
    for surface, provider, model, n, prompt, total in used.all():
        calls[surface] += n
        by_first[surface] += n if (provider, model) == (first.provider.value, first.model) else 0
        czk[surface] += cost_of(prompt, total, provider, model) * settings.eur_czk_rate
    made = dict((await session.execute(
        select(col(MachineGeneration.surface), func.count())
        .where(col(MachineGeneration.created_at) >= since).group_by(col(MachineGeneration.surface))
    )).tuples().all())
    names = {
        "meal_plan": "Plans made", "regenerate": "Times dishes were made again", "add_meal": "Dishes said yes to",
        "single_recipe": "Recipes made", "missing_ingredient": "Recipes rewritten", "receipt_scan": "Receipts, texts and photos of food read",
    }
    for surface, step in AI_STEPS.items():
        if surface in names:
            out[step].append(Live(label=names[surface], value=made.get(surface, 0)))
        out[step].append(Live(label="Calls to the AI, menus included" if surface == "meal_plan" else "Calls to the AI", value=calls[surface]))
        # The nightly job asks two models on purpose. A model that left the chain
        # since: its calls count as answered by another.
        if surface != "food_lookup":
            out[step].append(Live(label="Answered by today's first model", value=by_first[surface], of=calls[surface]))
        if made.get(surface):
            out[step].append(Live(label="AI for one, on average", value=czk[surface] / made[surface], unit="czk"))


async def _plans(session: AsyncSession, since: datetime, out: Numbers) -> None:
    # Of the plans made: a draft nobody confirmed is deleted with the next one, only
    # what was generated is still known of it.
    generated = (col(MachineGeneration.surface) == "meal_plan", col(MachineGeneration.created_at) >= since)
    confirmed = await _count(session, MachineGeneration, *generated, col(MachineGeneration.meal_plan_id).in_(
        select(col(MealPlan.id)).where(col(MealPlan.confirmed_at).is_not(None))
    ))
    out["plan.confirmed"].append(Live(label="Plans confirmed", value=confirmed, of=await _count(session, MachineGeneration, *generated)))
    cooked = (col(MealEntry.cooked_at) >= since,)
    out["cook.done"].append(Live(label="Meals cooked", value=await _count(session, MealEntry, *cooked)))
    # The one number that says whether a plan was any good. A day that is over in UTC is over for everybody we have.
    on = col(MealPlan.start_date) + col(MealEntry.day_index) - 1
    planned, eaten = (await session.execute(
        select(func.count(), func.count(col(MealEntry.cooked_at)))
        .select_from(MealEntry).join(MealPlan, col(MealPlan.id) == col(MealEntry.meal_plan_id))
        .where(col(MealPlan.kind) == "planned", col(MealPlan.confirmed_at).is_not(None), on >= since.date(), on < datetime.now(UTC).date())
    )).one()
    out["cook.done"].append(Live(label="Cooked, of the meals planned for days that are over", value=eaten, of=planned))
    made = await _count(session, MachineGeneration, col(MachineGeneration.surface) == "single_recipe", col(MachineGeneration.created_at) >= since)
    kept = await _count(session, MealPlan, col(MealPlan.kind) == "cook_now", col(MealPlan.created_at) >= since)
    out["now.write"].append(Live(label="Recipes cooked or kept", value=min(kept, made), of=made))
    out["cook.rests"].append(Live(
        label="Meals with portions left", value=await _count(session, MealEntry, col(MealEntry.rest_portions).is_not(None)), ever=True,
    ))
    out["cook.finish"].append(Live(label="Plans finished", value=await _count(session, MealPlan, col(MealPlan.finished_at) >= since)))
    out["plan.favourites"].append(Live(
        label="Dishes in all cookbooks", value=await _count(session, MealEntry, col(MealEntry.is_favorite).is_(True)), ever=True,
    ))
    edits = await _count(session, MachineCorrection, col(MachineCorrection.surface) == "meal_edit", col(MachineCorrection.created_at) >= since)
    out["plan.review"].append(Live(label="Recipes changed by hand", value=edits))


class _Food(BaseModel):
    name: str
    quantity_grams: float
    expiration_date: date | None = None


_FOODS: Final = TypeAdapter(list[_Food])


def _foods(stored: str | None) -> list[_Food]:
    try:
        return _FOODS.validate_json(stored or "[]")
    except ValidationError:
        logger.warning("workflow_numbers: the foods of a scan cannot be read")
        return []


class _Saved(NamedTuple):
    """A scan as it was put into the fridge with changes. Scans put there together share
    ``after``, the whole list that was saved."""

    user: int
    scan: int | None
    before: str | None
    after: str


def _scan_changes(read: Sequence[str], saved: Sequence[_Saved]) -> list[Live]:
    """What people changed on a scan before saving it, of all foods read. A scan put in
    without a change leaves no trace, and neither does one never put in."""
    together: defaultdict[tuple[int, str], dict[int | None, str | None]] = defaultdict(dict)
    last: dict[int | None, tuple[int, str]] = {}
    for row in saved:
        key = (row.user, row.after)
        together[key][row.scan] = row.before
        last[row.scan] = key
    n: Counter[str] = Counter()
    for key, scans in together.items():
        # Saved once more later, alone or with others: only the last time counts, and what is
        # left of the first would show that scan's foods as new names.
        if any(last[scan] != key for scan in scans):
            continue
        old, new = [food for before in scans.values() for food in _foods(before)], _foods(key[1])
        was, now = (Counter(food.name.strip().lower() for food in side) for side in (old, new))
        gone, more = (was - now).total(), (now - was).total()
        # A name that went and one that came are the same food under a better name.
        n["renamed"] += min(gone, more)
        n["left out"] += max(gone - more, 0)
        kept = {food.name.strip().lower(): food for food in new}
        both = [(food, kept[name]) for food in old if (name := food.name.strip().lower()) in kept]
        n["given another amount"] += sum(a.quantity_grams != b.quantity_grams for a, b in both)
        n["given another date"] += sum(a.expiration_date != b.expiration_date for a, b in both)
    foods = sum(len(_foods(scan)) for scan in read)
    return [
        Live(label=f"Foods {what}, of all read", value=n[what], of=foods)
        for what in ("renamed", "left out", "given another amount", "given another date")
    ]


async def _scans(session: AsyncSession, since: datetime, out: Numbers) -> None:
    # ponytail: every scan of the period is read, a few kB each. A limit like _PLANS once there are thousands.
    read = (await session.execute(
        select(col(MachineGeneration.output_json))
        .where(col(MachineGeneration.surface) == "receipt_scan", col(MachineGeneration.created_at) >= since)
    )).scalars().all()
    # Only what was added to the fridge: a whole fridge saved with a scan in it would look full of new names.
    saved = (await session.execute(
        select(
            col(MachineCorrection.user_id), col(MachineCorrection.generation_id),
            col(MachineCorrection.before_json), col(MachineCorrection.after_json),
        )
        .join(MachineGeneration, col(MachineGeneration.id) == col(MachineCorrection.generation_id))
        .where(
            col(MachineCorrection.surface) == "receipt_merge", col(MachineGeneration.created_at) >= since,
            col(MachineCorrection.context_json)["via"].astext == "merge",
        )
        .order_by(col(MachineCorrection.id))
    )).tuples().all()
    out["scan.check"] += _scan_changes(read, [_Saved(*row) for row in saved])


def _figures(rows: Sequence[tuple[int | None, str, str, int]], learned: Learned) -> list[Live]:
    ref = nutrition_reference()
    meals = complete = without = lacks = 0
    why: Counter[str] = Counter()
    for plan_id, request_json, response_json, people in rows:
        try:
            plan = _Written.model_validate_json(response_json)
            language = _AskedIn.model_validate_json(request_json).language
        except ValidationError:
            logger.warning("workflow_numbers: plan %s cannot be read", plan_id)
            continue
        for day in day_nutrition(plan.days, language=language, people_count=people, ref=ref, learned=learned):
            for meal in (m for m in day.meals if m.leftover_of is None):
                meals += 1
                shown = meal.per_serving is not None
                complete += shown and meal.complete
                without += not shown
                reasons = {str(i.reason) for i in meal.ingredients if i.status == "not_counted"}
                why.update(reasons)
                lacks += bool(reasons & {"not_recognised", "not_in_table"})
    return [
        Live(label=f"Meals with every figure, in the newest {_PLANS} plans", value=complete, of=meals),
        Live(label="Meals with no figure at all", value=without, of=meals),
        Live(label="Missing: a food our table lacks", value=lacks, of=meals),
        Live(label="Missing: a recipe without an amount", value=why["amount_not_given"], of=meals),
        Live(label="Missing: fat left in the pan", value=why["frying_fat"], of=meals),
    ]


async def _nutrition(session: AsyncSession, since: datetime, out: Numbers) -> None:
    """How many meals show every figure, and why the others do not."""
    rows = (await session.execute(
        select(col(MealPlan.id), col(MealPlan.request_json), col(MealPlan.response_json), col(MealPlan.people_count))
        .where(col(MealPlan.kind) == "planned", col(MealPlan.created_at) >= since)
        .order_by(col(MealPlan.created_at).desc()).limit(_PLANS)
    )).tuples().all()
    out["plan.nutrition"] += await asyncio.to_thread(_figures, rows, await learned_table(session))


async def _knowledge(session: AsyncSession, out: Numbers) -> None:
    ref, storage, rows = nutrition_reference(), storage_reference(), shelf_rows()
    out["nutrition.table"] += [
        Live(label="Foods", value=len(ref.foods), ever=True), Live(label="Names for them", value=len(ref.aliases), ever=True),
    ]
    settled, both = col(LearnedFood.food).is_not(None), col(LearnedFood.other_food).is_not(None)
    out["nutrition.missing"].append(Live(label="Names looked at so far", value=await _count(session, LearnedFood), ever=True))
    out["nutrition.agree"].append(Live(label="Foods added by the nightly job", value=await _count(session, LearnedFood, settled, ~both), ever=True))
    out["nutrition.asks"].append(Live(label="Waiting for a decision", value=await _count(session, LearnedFood, both), ever=True))
    out["names.table"] += [
        Live(label="Names", value=len(rows), ever=True),
        Live(label="Of them given another name at home", value=sum(name != shelf for _, name, shelf in rows), of=len(rows), ever=True),
    ]
    seen = (await session.execute(select(
        func.count().filter(col(LearnedName.decided_at).is_(None), (col(LearnedName.seen) > 0) | (col(LearnedName.bad) > 0)),
        func.count().filter(col(LearnedName.decided_at).is_not(None)),
        func.coalesce(func.sum(col(LearnedName.good)), 0), func.coalesce(func.sum(col(LearnedName.bad)), 0),
    ))).one()
    out["names.new"].append(Live(label="Waiting for a decision", value=seen[0], ever=True))
    out["names.owner"].append(Live(label="Decided", value=seen[1], ever=True))
    out["names.answers"].append(Live(label="“Yes, that is right”", value=seen[2], of=seen[2] + seen[3], ever=True))
    out["safe.allergens"].append(Live(
        label="English and Czech words", ever=True,
        value=sum(len(info.derivatives) for info in ALLERGEN_INFO.values()) + sum(map(len, CZECH_TERMS.values())),
    ))
    out["safe.storage"].append(Live(
        label="Foods with a time in the fridge", ever=True, value=sum(row.unopened is not None for row in storage.foods.values()), of=len(storage.foods),
    ))
    out["safe.opened"].append(Live(label="Foods that go off sooner once opened", value=len(storage.opened), ever=True))


def _came_by(source: str, campaign: str, page: str) -> str:
    """Only our ads carry a campaign, and ChatGPT tags its links itself. A page made
    for searching names itself (countStep.ts), the front page does not."""
    if campaign:
        return "ad"
    if source in {"facebook", "instagram", "meta"}:
        return "post"
    if source == "chatgpt.com":
        return "chat"
    return "page" if page and not source else ""


async def _customers(session: AsyncSession, since: datetime, out: Numbers) -> None:
    steps: Counter[str] = Counter()
    came: Counter[str] = Counter()
    for step, source, campaign, page, count in (await session.execute(
        select(
            col(PageStepCount.step), col(PageStepCount.utm_source), col(PageStepCount.utm_campaign),
            col(PageStepCount.utm_content), func.sum(col(PageStepCount.count)),
        ).where(col(PageStepCount.day) >= since.date()).group_by(
            col(PageStepCount.step), col(PageStepCount.utm_source), col(PageStepCount.utm_campaign), col(PageStepCount.utm_content),
        )
    )).tuples():
        steps[step] += count
        if step == "landing":
            came[_came_by(source, campaign, page)] += count
    visits = steps["landing"]
    out["customer.page"].append(Live(label="Visits", value=visits))
    for step, label, way in (
        ("customer.ads", "Visits through an ad", "ad"),
        ("customer.posts", "Visits through a link on our Facebook or Instagram", "post"),
        ("customer.search", "Visits that began on a page made for searching", "page"),
        ("customer.search", "Visits from ChatGPT", "chat"),
        ("customer.page", "Of them nobody knows from where", ""),
    ):
        out[step].append(Live(label=label, value=came[way], of=visits))
    out["customer.signup"] += [
        Live(label="Opened the form", value=min(visits, steps["register_open"]), of=visits),
        Live(label="Made an account", value=min(visits, steps["register_sent"]), of=visits),
    ]
    # Us and the people we let in for free are no customers.
    new = (col(User.created_at) >= since, ~col(User.is_admin), ~col(User.is_comped))
    accounts = await _count(session, User, *new)
    for step, label, reached in (
        ("customer.address", "New accounts with a confirmed address", col(User.email_verified_at).is_not(None)),
        ("customer.questions", "New accounts that had the questions", col(User.questions_seen) > 0),
        ("customer.trial", "New accounts that opened a subscription, refused trials too", ever_subscribed(User)),
    ):
        out[step].append(Live(label=label, value=await _count(session, User, *new, reached), of=accounts))
    out["customer.web"].append(Live(label="Pay now, on the web or in an app", value=await _count(session, User, pays_now(datetime.now(UTC))), ever=True))
    out["customer.sale"].append(Live(label="Payments", value=await _count(session, SaleRecord, col(SaleRecord.occurred_at) >= since)))


#: The first day anything in RuleCount is from, and the first whole day of its later rows.
_RULES_FROM: Final = date(2026, 12, 30)
_STEPS_FROM: Final = date(2027, 1, 1)
_ODD_FROM: Final = date(2027, 1, 3)


async def _rules(session: AsyncSession, since: date, out: Numbers) -> None:
    """What our rules caught. A single dish and Cook now go through the same ones."""
    n = Counter(dict((await session.execute(
        select(col(RuleCount.rule), func.sum(col(RuleCount.count))).where(col(RuleCount.day) >= since).group_by(col(RuleCount.rule))
    )).tuples().all()))
    begun, later, odd = (f", counted since {day:%d %B %Y}" if since < day else "" for day in (_RULES_FROM, _STEPS_FROM, _ODD_FROM))
    for step, label, rule, of in (
        ("plan.menu", "Not usable, or too late", "menus_failed", "menus_asked"),
        ("plan.settle", "Dishes taken out for what somebody must not eat", "titles_excluded", "titles_read"),
        ("plan.settle", "Dishes taken out as too slow for the day", "titles_slow", "titles_read"),
        ("plan.allergens", "Answers sent back, single dishes too", "answers_allergen", "answers_read"),
        ("plan.infants", "Answers sent back, single dishes too", "answers_child", "answers_read"),
        ("plan.diets", "Answers sent back, for a food to avoid too", "answers_diet", "answers_read"),
        ("meal.again", "Dishes offered that were the same one again", "dishes_again", "dishes_offered"),
    ):
        out[step].append(Live(label=label + begun, value=n[rule], of=n[of]))
    added = await _count(
        session, MachineGeneration, col(MachineGeneration.surface) == "add_meal",
        col(MachineGeneration.created_at) >= datetime.combine(max(since, _RULES_FROM), time(), UTC),
    )
    out["meal.offered"].append(Live(label="Said yes to" + begun, value=min(added, n["dishes_offered"]), of=n["dishes_offered"]))
    out["scan.question"] += [
        Live(label="Questions asked" + later, value=n["names_asked"]),
        Live(label="Answered" + later, value=min(n["names_answered"], n["names_asked"]), of=n["names_asked"]),
    ]
    for surface, step in AI_STEPS.items():
        if surface == "food_lookup":  # at night, nobody waits
            continue
        answered, failed = n[f"answered.{surface}"], n[f"failed.{surface}"]
        if answered:
            out[step].append(Live(label="Until the answer, on average" + later, value=n[f"seconds.{surface}"] / answered, unit="seconds"))
        out[step] += [
            Live(label=f"Waited over {LONG_WAIT} seconds" + later, value=n[f"slow.{surface}"], of=answered),
            Live(label="Ended in an error" + later, value=failed, of=answered + failed),
        ]
    out["plan.menu"].append(Live(
        label="Grams of food that would spoil during the plan, cooked in time" + later, value=n["spoiling_cooked"], of=n["spoiling_grams"],
    ))
    out["plan.sense"].append(Live(label="Dishes that made no sense, asked for again" + odd, value=n["dishes_odd"]))
    out["cook.moved"].append(Live(label="Meals moved to another day" + later, value=n["meals_moved"]))
    out["plan.budget"].append(Live(label="Requests refused, the allowance was used up", value=n["cap_reached"]))
    out["plan.allergens"].append(Live(label="Requests that ended without a dish" + begun, value=n["gave_up"]))
    out["plan.diets"].append(Live(label="Dishes served although off the diet" + begun, value=n["served_off_diet"]))


async def _running(session: AsyncSession, since: datetime, out: Numbers) -> None:
    recent = col(FeedbackReport.created_at) >= since
    reports = await _count(session, FeedbackReport, recent)
    out["feedback.sent"].append(Live(label="Reports", value=reports))
    for step, label, reached in (
        ("feedback.rules", "Turned down or spam", col(FeedbackReport.status).in_(("rejected", "spam"))),
        ("feedback.triage", "Sorted", col(FeedbackReport.triage_type).is_not(None)),
        ("feedback.owner", "Taken", col(FeedbackReport.status) == "accepted"),
        ("feedback.ticket", "With a ticket", col(FeedbackReport.ticket_url).is_not(None)),
        ("feedback.credit", "With a discount", col(FeedbackReport.credit_granted_at).is_not(None)),
    ):
        out[step].append(Live(label=label, value=await _count(session, FeedbackReport, recent, reached), of=reports))
    out["night.money"].append(Live(label="Messages sent", value=await _count(session, BillingAlert, col(BillingAlert.sent_at) >= since)))


async def workflow_numbers(session: AsyncSession, since: date) -> Numbers:
    at = datetime.combine(since, time(), UTC)
    out: defaultdict[str, list[Live]] = defaultdict(list)
    await _ai(session, at, out)
    await _plans(session, at, out)
    await _scans(session, at, out)
    await _nutrition(session, at, out)
    await _knowledge(session, out)
    await _customers(session, at, out)
    await _running(session, at, out)
    await _rules(session, since, out)
    return dict(out)


async def workflows(session: AsyncSession, since: date) -> WorkflowsResponse:
    """The whole list with its numbers, the newest measurement of a step first."""
    numbers = await workflow_numbers(session, since)
    measured: defaultdict[str, list[MeasuredOut]] = defaultdict(list)
    for step, *result in sorted(EVALS, key=lambda e: e.day, reverse=True):
        measured[step].append(MeasuredOut.model_validate(dict(zip(MeasuredOut.model_fields, result, strict=True))))

    def drawn(step: Step) -> StepOut:
        path, _, function = (step.code or "").partition(":")
        if path.startswith("app/"):
            path = f"backend/{path}"
        return StepOut(
            id=step.id, name=step.name, what=step.what, by=step.by, state=step.state, back=step.back,
            path=path or None, function=function or None, live=numbers.get(step.id, []),
            measured=measured[step.id] or measured[SAME_RULE.get(step.id, "")],
        )

    return WorkflowsResponse(since=since, flows=[
        FlowOut(id=f.id, group=f.group, name=f.name, why=f.why, stages=[[drawn(s) for s in stage] for stage in f.stages])
        for f in FLOWS
    ])
