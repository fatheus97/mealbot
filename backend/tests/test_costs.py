"""The admin's Costs tab (app.services.costs): what was paid when, what came in,
and how many customers cover it. All amounts are made up."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import col

from app.core.config import settings
from app.models.cost_schemas import CostMonth
from app.models.db_models import (
    AdminAuditLog,
    AdminAuditLog,
    CostItem,
    LlmUsage,
    MoneyGoal,
    ProviderBill,
    SaleRecord,
    SaleRefund,
    User,
)
from app.services.costs import cost_stats, fee_on, fixed_a_month, is_paid_in
from app.services.llm_cost import cost_of
from app.services.usage_stats import pays_now

NOW = datetime(2027, 2, 15, 12, tzinfo=UTC)
SERVER = {"name": "Server", "category": "servers", "every": "month", "czk": 250, "starts": "2026-12-05"}


@pytest.fixture
async def admin(db_session: AsyncSession, test_user: User) -> User:
    test_user.is_admin = True
    await db_session.flush()
    return test_user


def _cost(every: str, czk: str, starts: date, ends: date | None = None, category: str = "servers") -> CostItem:
    return CostItem(name="A cost", category=category, every=every, czk=Decimal(czk), starts=starts, ends=ends)


def _sale(invoice: str, cents: int, at: datetime, currency: str = "eur", user_id: int | None = None) -> SaleRecord:
    return SaleRecord(
        stripe_invoice_id=invoice, amount_cents=cents, currency=currency, occurred_at=at, user_id=user_id,
    )


def _refund(invoice: str, cents: int, at: datetime, status: str = "succeeded") -> SaleRefund:
    return SaleRefund(
        stripe_refund_id=f"re_{invoice}_{cents}_{status}", stripe_invoice_id=invoice, amount_cents=cents,
        currency="eur", status=status, occurred_at=at,
    )


@pytest.mark.parametrize(("item", "paid"), [
    (_cost("once", "1", date(2026, 12, 18)), ["2026-12"]),
    (_cost("month", "1", date(2026, 12, 31)), ["2026-12", "2027-01", "2027-02"]),
    # It ended in January, before the day it is paid on.
    (_cost("month", "1", date(2026, 12, 31), date(2027, 1, 30)), ["2026-12"]),
    (_cost("month", "1", date(2026, 12, 31), date(2027, 1, 31)), ["2026-12", "2027-01"]),
    (_cost("year", "1", date(2026, 1, 9)), ["2027-01"]),
    (_cost("year", "1", date(2026, 1, 9), date(2027, 1, 8)), []),
    (_cost("month", "1", date(2027, 3, 1)), []),
])
def test_a_cost_stands_in_the_months_it_is_paid_in(item: CostItem, paid: list[str]) -> None:
    months = [date(2026, 11, 1), date(2026, 12, 1), date(2027, 1, 1), date(2027, 2, 1)]
    assert [f"{m:%Y-%m}" for m in months if is_paid_in(item, m, today=date(2027, 2, 28))] == paid


@pytest.mark.parametrize("every", ["once", "month", "year"])
def test_a_payment_still_to_come_is_not_counted(every: str) -> None:
    item = _cost(every, "1", date(2027, 2, 15))
    assert [is_paid_in(item, date(2027, 2, 1), today=date(2027, 2, day)) for day in (14, 15)] == [False, True]


def test_what_goes_on_counts_a_yearly_fee_as_its_twelfth() -> None:
    today = date(2027, 2, 15)
    items = [
        _cost("month", "100", date(2026, 12, 1)), _cost("year", "1200", date(2026, 3, 1), category="accounts"),
        _cost("once", "900", date(2027, 2, 1)),  # over and done with
        _cost("month", "70", date(2027, 2, 1), category="ads"),  # not a fixed cost
        _cost("month", "50", date(2026, 1, 1), date(2027, 1, 31)),  # ended
        _cost("month", "30", date(2027, 2, 16)),  # begins tomorrow
        _cost("month", "7", date(2026, 1, 1), date(2027, 2, 15)),  # its last day
        _cost("month", "60", date(2026, 1, 1), date(2027, 2, 14)),  # ended yesterday
    ]
    assert fixed_a_month(items, today) == pytest.approx(207)


async def _by_month(session: AsyncSession) -> dict[str, CostMonth]:
    await session.flush()
    return {f"{m.month:%Y-%m}": m for m in (await cost_stats(session, NOW)).months}


async def test_a_month_adds_up_like_an_income_statement(db_session: AsyncSession) -> None:
    january = datetime(2027, 1, 10, tzinfo=UTC)
    db_session.add_all([
        _cost("month", "250", date(2026, 12, 5)), _cost("year", "2400", date(2027, 1, 20), category="accounts"),
        _cost("once", "800", date(2027, 1, 3), category="ads"), _cost("month", "90", date(2027, 1, 1), category="tools"),
        LlmUsage(
            surface="meal_plan", provider="gemini", model="gemini-2.5-flash", prompt_tokens=1_000_000,
            completion_tokens=1_000_000, total_tokens=2_000_000, created_at=january,
        ),
        LlmUsage(
            surface="meal_plan", provider="openai", model="gpt-6-luna", prompt_tokens=1_000_000,
            completion_tokens=0, total_tokens=1_000_000, created_at=january,
        ),
        ProviderBill(month=date(2027, 1, 1), provider="gemini", czk=Decimal("300"), read_on=date(2027, 2, 1)),
        _sale("in_1", 499, january), _sale("in_2", 9900, january, currency="czk"),
        _sale("in_3", 3588, datetime(2027, 1, 31, 23, 59, tzinfo=UTC)), _sale("in_4", 700, january, currency="usd"),
        _refund("in_3", 3588, NOW), _refund("in_1", 499, january, status="failed"),
    ])
    months = await _by_month(db_session)
    assert list(months) == ["2026-12", "2027-01", "2027-02"]

    m = months["2027-01"]
    rate = settings.eur_czk_rate
    gemini = cost_of(1_000_000, 2_000_000, "gemini", "gemini-2.5-flash") * rate
    openai = cost_of(1_000_000, 1_000_000, "openai", "gpt-6-luna") * rate
    assert m.revenue == pytest.approx((4.99 + 35.88) * rate + 99)
    assert m.fees == pytest.approx(fee_on(4.99 * rate) + fee_on(35.88 * rate) + fee_on(99))
    assert m.ai_app == pytest.approx(gemini + openai)
    assert m.ai_tests == pytest.approx(300 - gemini)
    assert m.not_final == ["openai"]
    assert (m.servers, m.accounts, m.tools, m.ads, m.other) == (250, 2400, 90, 800, 0)
    assert m.fixed == 2740
    assert m.variable == pytest.approx(m.ai_app + m.ai_tests + m.fees + 800)
    assert m.result == pytest.approx(m.revenue - m.variable - m.fixed)
    # A refund lands in its own month, and the fee does not come back.
    assert months["2027-02"].revenue == pytest.approx(-35.88 * rate)
    assert months["2027-02"].fees == 0
    assert (await cost_stats(db_session, NOW)).other_currency_sales == 1


def _used(prompt: int, at: datetime, **who: int | None) -> LlmUsage:
    return LlmUsage(
        surface="meal_plan", provider="gemini", model="gemini-2.5-flash", prompt_tokens=prompt,
        completion_tokens=0, total_tokens=prompt, created_at=at, **who,
    )


def _worth(prompt: int) -> float:
    return cost_of(prompt, prompt, "gemini", "gemini-2.5-flash") * settings.eur_czk_rate


async def test_a_bill_read_in_the_middle_of_a_month_keeps_the_tests_it_showed(db_session: AsyncSession) -> None:
    db_session.add_all([
        _used(1_000_000, datetime(2027, 2, 10, 23, 59, tzinfo=UTC)),
        _used(50_000_000, datetime(2027, 2, 11, tzinfo=UTC)),
        ProviderBill(month=date(2027, 2, 1), provider="gemini", czk=Decimal("100"), read_on=date(2027, 2, 10)),
    ])
    february = (await _by_month(db_session))["2027-02"]
    assert february.ai_tests == pytest.approx(100 - _worth(1_000_000))
    assert february.ai_app == pytest.approx(_worth(51_000_000))
    assert february.not_final == ["gemini"]


async def test_a_final_bill_is_what_was_paid_also_under_our_own_sum(db_session: AsyncSession) -> None:
    january = datetime(2027, 1, 10, tzinfo=UTC)
    db_session.add_all([
        _used(1_000_000, january),
        ProviderBill(month=date(2027, 1, 1), provider="gemini", czk=Decimal("2"), read_on=date(2027, 2, 1)),
    ])
    january_2027 = (await _by_month(db_session))["2027-01"]
    assert _worth(1_000_000) > 2
    assert (january_2027.ai_app, january_2027.ai_tests, january_2027.not_final) == (2, 0, [])


async def test_a_bill_older_than_anything_else_begins_the_list(db_session: AsyncSession) -> None:
    db_session.add_all([
        _cost("month", "250", date(2026, 12, 5)),
        ProviderBill(month=date(2026, 11, 1), provider="gemini", czk=Decimal("500"), read_on=date(2026, 12, 1)),
    ])
    months = await _by_month(db_session)
    assert list(months)[0] == "2026-11"
    assert months["2026-11"].result == -500


async def test_before_the_first_cost_there_is_one_empty_month(db_session: AsyncSession) -> None:
    stats = await cost_stats(db_session, NOW)
    assert [(m.month, m.result, m.not_final) for m in stats.months] == [(date(2027, 2, 1), 0, [])]
    assert [p.needed for p in stats.break_even.plans] == [0, 0]
    assert stats.break_even.in_profit_by is None


async def test_the_break_even_is_the_fixed_costs_over_what_a_customer_leaves(
    db_session: AsyncSession, test_user: User,
) -> None:
    db_session.add_all([
        _cost("month", "400", date(2026, 12, 1)),
        # Two people of one household: one subscription covers both.
        *(
            _used(100_000, NOW - timedelta(days=days), user_id=uid, household_id=test_user.household_id)
            for uid, days in ((test_user.id, 1), (None, 29), (test_user.id, 31))
        ),
    ])
    await db_session.flush()
    monthly, yearly = (await cost_stats(db_session, NOW)).break_even.plans
    rate = settings.eur_czk_rate
    ai = 2 * _worth(100_000)
    assert monthly.ai_czk == yearly.ai_czk == pytest.approx(ai)
    assert monthly.left_czk == pytest.approx(4.99 * rate - fee_on(4.99 * rate) - ai)
    assert yearly.left_czk == pytest.approx((35.88 * rate - fee_on(35.88 * rate)) / 12 - ai)
    for plan in (monthly, yearly):
        assert plan.needed is not None
        assert plan.needed * plan.left_czk >= 400 > (plan.needed - 1) * plan.left_czk
        assert plan.missing == plan.needed  # nobody pays yet


@pytest.mark.parametrize("fields", [
    {"subscription_status": "active", "subscription_price_id": "price_a_year"},
    {"apple_status": "active", "apple_environment": "Production", "apple_product_id": "mealbot.annual",
     "apple_expires_at": NOW + timedelta(days=9)},
])
async def test_who_pays_by_the_year_covers_less(
    db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch, fields: dict[str, object],
) -> None:
    """Fixed costs that one monthly customer covers, and the one there is pays yearly."""
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_a_year")
    for name, value in fields.items():
        setattr(test_user, name, value)
    stranger = User(email="a@example.com", normalized_email="a@example.com", hashed_password="x")
    db_session.add_all([
        stranger, _cost("month", "100", date(2026, 12, 1)), _sale("in_1", 3588, NOW, user_id=test_user.id),
    ])
    await db_session.flush()
    await db_session.refresh(stranger)
    db_session.add_all([
        _used(10_000, NOW, household_id=test_user.household_id),
        _used(90_000_000, NOW, household_id=stranger.household_id),  # who does not pay does not count
    ])
    await db_session.flush()
    even = (await cost_stats(db_session, NOW)).break_even
    monthly, yearly = even.plans
    assert monthly.ai_czk == pytest.approx(_worth(10_000))
    assert even.paying == 1
    assert even.covered_czk == pytest.approx(yearly.left_czk)
    assert (monthly.needed, monthly.missing, yearly.needed, yearly.missing) == (1, 1, 2, 1)


@pytest.mark.parametrize("fields", [
    {"subscription_status": "active", "subscription_price_id": "price_a_month",
     "apple_status": "expired", "apple_product_id": "mealbot.annual", "apple_expires_at": NOW - timedelta(days=9)},
    {"subscription_status": "canceled", "subscription_price_id": "price_a_year", "apple_status": "active",
     "apple_environment": "Production", "apple_product_id": "mealbot.monthly", "apple_expires_at": NOW + timedelta(days=9)},
])
async def test_a_plan_from_before_does_not_count(
    db_session: AsyncSession, test_user: User, monkeypatch: pytest.MonkeyPatch, fields: dict[str, object],
) -> None:
    monkeypatch.setattr(settings, "stripe_price_id_annual", "price_a_year")
    for name, value in fields.items():
        setattr(test_user, name, value)
    db_session.add(_sale("in_1", 499, NOW, user_id=test_user.id))
    await db_session.flush()
    even = (await cost_stats(db_session, NOW)).break_even
    assert even.paying == 1
    assert even.covered_czk == pytest.approx(even.plans[0].left_czk)


async def test_a_customer_who_leaves_nothing_never_covers_anything(
    db_session: AsyncSession, test_user: User,
) -> None:
    db_session.add(_used(100_000_000, NOW, household_id=test_user.household_id))
    await db_session.flush()
    plans = (await cost_stats(db_session, NOW)).break_even.plans
    assert [(p.needed, p.missing) for p in plans] == [(None, None), (None, None)]


@pytest.mark.parametrize(("fields", "pays"), [
    ({"subscription_status": "active"}, True),
    ({"subscription_status": "trialing"}, False),
    ({"subscription_status": "active", "is_comped": True}, False),
    ({"subscription_status": "active", "is_admin": True}, False),
    ({"apple_status": "active", "apple_environment": "Production", "apple_expires_at": NOW + timedelta(days=1)}, True),
    ({"apple_status": "active", "apple_environment": "Sandbox", "apple_expires_at": NOW + timedelta(days=1)}, False),
    ({"apple_status": "active", "apple_environment": "Production", "apple_expires_at": NOW}, False),
    ({"google_status": "canceled", "google_expires_at": NOW + timedelta(days=1)}, True),
    ({"google_status": "active", "google_is_test": True, "google_expires_at": NOW + timedelta(days=1)}, False),
])
async def test_who_counts_as_a_paying_customer(
    db_session: AsyncSession, test_user: User, fields: dict[str, object], pays: bool,
) -> None:
    for name, value in fields.items():
        setattr(test_user, name, value)
    db_session.add(_sale("in_1", 499, NOW, user_id=test_user.id))
    await db_session.flush()
    count = select(func.count()).select_from(User).where(pays_now(NOW))
    assert (await db_session.execute(count)).scalar_one() == int(pays)


async def test_a_customer_whose_money_all_went_back_does_not_pay(db_session: AsyncSession, test_user: User) -> None:
    test_user.subscription_status = "active"
    db_session.add_all([_sale("in_1", 499, NOW, user_id=test_user.id), _refund("in_1", 200, NOW)])
    await db_session.flush()
    count = select(func.count()).select_from(User).where(pays_now(NOW))
    assert (await db_session.execute(count)).scalar_one() == 1
    db_session.add(_refund("in_1", 299, NOW))
    await db_session.flush()
    assert (await db_session.execute(count)).scalar_one() == 0


@pytest.mark.usefixtures("admin")
async def test_a_cost_is_added_changed_and_deleted_and_the_log_says_who(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    assert (await client.post("/api/admin/costs/items", json=SERVER)).status_code == 204
    [item] = (await client.get("/api/admin/stats/costs")).json()["items"]
    assert item == {**SERVER, "id": item["id"], "czk": 250.0, "ends": None, "note": ""}
    changed = {**SERVER, "name": " Big server ", "czk": "300.5", "ends": "2027-06-30", "note": "since May"}
    assert (await client.put(f"/api/admin/costs/items/{item['id']}", json=changed)).status_code == 204
    [item] = (await client.get("/api/admin/stats/costs")).json()["items"]
    assert (item["name"], item["czk"], item["ends"], item["note"]) == ("Big server", 300.5, "2027-06-30", "since May")
    assert (await client.delete(f"/api/admin/costs/items/{item['id']}")).status_code == 204
    assert (await client.get("/api/admin/stats/costs")).json()["items"] == []
    for call in (client.put(f"/api/admin/costs/items/{item['id']}", json=SERVER), client.delete("/api/admin/costs/items/0")):
        assert (await call).status_code == 404
    log = (await db_session.execute(select(AdminAuditLog).order_by(AdminAuditLog.id))).scalars()  # type: ignore[arg-type]
    assert [(row.action, (row.detail or {})["name"]) for row in log] == [
        ("cost.add", "Server"), ("cost.change", "Big server"), ("cost.delete", "Big server"),
    ]


@pytest.mark.usefixtures("admin")
@pytest.mark.parametrize("wrong", [
    {"czk": 0}, {"czk": -5}, {"czk": "1.234"}, {"czk": "NaN"}, {"czk": 10**9}, {"name": "  "}, {"name": "x" * 81},
    {"category": "ai"}, {"every": "week"}, {"starts": "1026-12-05"}, {"ends": "2026-12-04"},
    {"every": "once", "ends": "2027-01-01"}, {"id": 5},
])
async def test_a_slip_in_a_cost_is_refused(client: AsyncClient, db_session: AsyncSession, wrong: dict[str, object]) -> None:
    assert (await client.post("/api/admin/costs/items", json={**SERVER, **wrong})).status_code == 422
    assert (await db_session.execute(select(CostItem))).first() is None


@pytest.mark.usefixtures("admin")
async def test_a_bill_is_typed_in_and_a_later_figure_replaces_it(client: AsyncClient, db_session: AsyncSession) -> None:
    for czk in (100, "123.45"):
        body = {"month": "2026-12-29", "provider": "gemini", "czk": czk}
        assert (await client.put("/api/admin/costs/bill", json=body)).status_code == 204
    bill = (await db_session.execute(select(ProviderBill))).scalar_one()
    assert (bill.month, bill.czk, bill.read_on) == (date(2026, 12, 1), Decimal("123.45"), datetime.now(UTC).date())
    ahead = f"{datetime.now(UTC).date() + timedelta(days=31)}"
    for wrong in ({"provider": "somebody"}, {"month": ahead}):
        assert (await client.put("/api/admin/costs/bill", json={**body, **wrong})).status_code == 422


@pytest.mark.usefixtures("admin")
async def test_the_goal_is_one_month_that_can_be_moved_or_dropped(client: AsyncClient, db_session: AsyncSession) -> None:
    for day, kept in (("2027-09-17", "2027-09-01"), ("2027-06-30", "2027-06-01")):
        assert (await client.put("/api/admin/costs/goal", json={"in_profit_by": day})).status_code == 204
        assert (await client.get("/api/admin/stats/costs")).json()["break_even"]["in_profit_by"] == kept
    for _ in range(2):
        assert (await client.put("/api/admin/costs/goal", json={"in_profit_by": None})).status_code == 204
    said = [row.detail for row in (await db_session.execute(select(AdminAuditLog).order_by(col(AdminAuditLog.id)))).scalars()]
    assert said == [{"in_profit_by": "2027-09-01"}, {"in_profit_by": "2027-06-01"}, None, None]
    assert (await db_session.execute(select(MoneyGoal))).first() is None


@pytest.mark.parametrize(("method", "path"), [
    ("GET", "/stats/costs"), ("GET", "/stats/usage"), ("POST", "/costs/items"), ("PUT", "/costs/items/1"),
    ("DELETE", "/costs/items/1"), ("PUT", "/costs/bill"), ("PUT", "/costs/goal"),
])
async def test_only_an_admin_gets_in(client: AsyncClient, method: str, path: str) -> None:
    body: dict[str, str] | None = None if method in ("GET", "DELETE") else {}
    assert (await client.request(method, f"/api/admin{path}", json=body)).status_code == 403
