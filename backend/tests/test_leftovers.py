"""Leftover-link invariants (L1-L11) and the schema split that keeps
``leftover_of`` out of LLM structured output.

Nothing in the product creates a link yet — this slice is deliberately dormant.
These tests pin the rules before anything can violate them.
"""

from __future__ import annotations

import json
from dataclasses import replace

import pytest
from pydantic import ValidationError

from app.core.dietary import DietType
from app.core.meal_types import MealType
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LeftoverRef,
    LlmDayResponse,
    MealPlanResponse,
    PlannedMeal,
    SingleDayResponse,
)
from app.services.leftovers import (
    ADULT_LEFTOVER_POLICY,
    BABY_FOOD_LEFTOVER_POLICY,
    DEFAULT_MAX_LEFTOVERS_PER_PLAN,
    LeftoverAssignment,
    expand_leftover_groups,
    is_generated_leftover_steps,
    leftover_dependents,
    leftover_display_name,
    leftover_policy_for,
    leftover_source_names,
    leftover_steps,
    plan_leftover_links,
    portions_for_day,
    refresh_leftover_text,
    validate_leftover_graph,
)


def meal(
    name: str = "Chicken curry",
    *,
    leftover_of: tuple[int, int] | None = None,
    ingredients: list[IngredientAmount] | None = None,
) -> PlannedMeal:
    if ingredients is None:
        ingredients = (
            []
            if leftover_of is not None
            else [IngredientAmount(name="chicken", quantity_grams=400)]
        )
    return PlannedMeal(
        name=name,
        meal_type=MealType.HOT_DINNER,
        meal_type_label="Hot dinner",
        ingredients=ingredients,
        steps=["Cook it"],
        leftover_of=(
            LeftoverRef(day_index=leftover_of[0], meal_index=leftover_of[1])
            if leftover_of is not None
            else None
        ),
    )


def plan(*days: list[PlannedMeal]) -> MealPlanResponse:
    return MealPlanResponse(
        plan_id=1,
        start_date=None,
        days=[SingleDayResponse(meals=d) for d in days],
        shopping_list=[],
    )


class TestSchema:
    def test_ordinary_meal_has_no_link(self) -> None:
        assert meal().leftover_of is None
        assert meal().is_leftover is False

    def test_leftover_reports_is_leftover(self) -> None:
        m = meal(leftover_of=(0, 0))
        assert m.is_leftover is True
        assert m.leftover_of is not None
        assert (m.leftover_of.day_index, m.leftover_of.meal_index) == (0, 0)

    def test_legacy_blob_without_the_key_still_parses(self) -> None:
        # Every meal_json / response_json written before this feature lacks
        # leftover_of entirely. It must default, not raise.
        legacy = (
            '{"name":"Old meal","meal_type":"hot_dinner","meal_type_label":"",'
            '"ingredients":[],"steps":[]}'
        )
        assert PlannedMeal.model_validate_json(legacy).leftover_of is None

    def test_negative_indices_rejected(self) -> None:
        with pytest.raises(ValidationError):
            LeftoverRef(day_index=-1, meal_index=0)
        with pytest.raises(ValidationError):
            LeftoverRef(day_index=0, meal_index=-1)

    def test_leftover_with_ingredients_is_rejected_at_the_model(self) -> None:
        # L8, innermost belt. A leftover carrying its source's ingredients
        # would double-count in the shopping list, the generation-time fridge
        # simulation, and the confirm debit.
        with pytest.raises(ValidationError, match="no ingredients"):
            meal(
                leftover_of=(0, 0),
                ingredients=[IngredientAmount(name="chicken", quantity_grams=400)],
            )

    def test_ordinary_meal_may_have_empty_ingredients(self) -> None:
        # is_leftover must be driven by the link, never inferred from an empty
        # ingredient list — otherwise this meal would silently skip its debit.
        m = meal(ingredients=[])
        assert m.is_leftover is False


class TestLlmSchemaSplit:
    def test_generated_meal_has_no_leftover_field(self) -> None:
        # The whole point: the LLM cannot emit a link, so a hallucinated
        # cross-day index is structurally impossible rather than merely
        # validated away.
        assert "leftover_of" not in GeneratedMeal.model_fields

    def test_leftover_ref_absent_from_the_llm_json_schema(self) -> None:
        # Also keeps a new $defs/$ref shape out of Gemini structured output --
        # the surface that broke every generation call in #169.
        schema = LlmDayResponse.model_json_schema()
        defs = schema.get("$defs", {})
        assert "LeftoverRef" not in defs
        assert "leftover_of" not in defs["GeneratedMeal"]["properties"]

    def test_llm_schema_descriptions_stay_short(self) -> None:
        # A model's docstring becomes its JSON-schema `description`, and this
        # schema is sent to the LLM verbatim as the structured-output contract.
        # A long internal-rationale docstring would ship straight into every
        # generation prompt as noise. Keep implementation notes in comments.
        schema = LlmDayResponse.model_json_schema()
        descriptions = [schema.get("description", "")] + [
            d.get("description", "") for d in schema.get("$defs", {}).values()
        ]
        for text in descriptions:
            assert len(text) < 200, f"LLM-facing description too long: {text[:80]}..."

    def test_planned_meal_still_carries_the_field(self) -> None:
        assert "leftover_of" in PlannedMeal.model_fields

    def test_to_planned_day_widens_with_no_links(self) -> None:
        raw = LlmDayResponse(
            meals=[
                GeneratedMeal(
                    name="Soup",
                    meal_type=MealType.SOUP,
                    meal_type_label="Soup",
                    ingredients=[IngredientAmount(name="carrot", quantity_grams=100)],
                    steps=["Boil"],
                )
            ]
        )
        day = raw.to_planned_day()
        assert isinstance(day, SingleDayResponse)
        assert day.meals[0].name == "Soup"
        assert day.meals[0].leftover_of is None

    def test_to_planned_day_preserves_content(self) -> None:
        raw = LlmDayResponse(
            meals=[
                GeneratedMeal(
                    name="Stew",
                    meal_type=MealType.HOT_DINNER,
                    meal_type_label="Hot dinner",
                    ingredients=[IngredientAmount(name="beef", quantity_grams=500)],
                    steps=["Brown", "Simmer"],
                    total_time_minutes=90,
                )
            ]
        )
        m = raw.to_planned_day().meals[0]
        assert m.total_time_minutes == 90
        assert m.steps == ["Brown", "Simmer"]
        assert m.ingredients[0].quantity_grams == 500


class TestGraphInvariants:
    def test_plan_with_no_links_is_valid(self) -> None:
        assert validate_leftover_graph(plan([meal()], [meal("Pasta")])) == []

    def test_valid_backward_link(self) -> None:
        p = plan([meal("Roast")], [meal("Roast again", leftover_of=(0, 0))])
        assert validate_leftover_graph(p) == []

    def test_valid_same_day_earlier_slot(self) -> None:
        p = plan([meal("Roast"), meal("Roast lunch", leftover_of=(0, 0))])
        assert validate_leftover_graph(p) == []

    # --- L1 / L2 bounds ---

    def test_l1_day_out_of_range(self) -> None:
        p = plan([meal()], [meal("X", leftover_of=(5, 0))])
        (v,) = validate_leftover_graph(p)
        assert "out of range" in v and "day_index 5" in v

    # L2 must bound meal_index against the TARGET day's length, not the
    # referring day's. Day layouts are per-day, so those lengths differ in
    # general and meals_per_day is not the bound either.
    #
    # These two cases must be RAGGED to discriminate: with equal-length days
    # both bounds coincide and a wrong implementation passes. They kill the
    # mutant in both directions. Case 2 matters beyond coverage — L2 is the
    # only guard before the direct `plan.days[d].meals[m]` index below it, so a
    # wrong bound there is an uncaught IndexError (a 500 on an unopenable plan),
    # exactly the failure this module is designed to avoid.

    def test_l2_meal_out_of_range_uses_the_target_days_length(self) -> None:
        # Target day 0 is SHORTER than the referring day: ref (0,2) is out of
        # range. A referring-day bound (3) would wrongly accept and then
        # IndexError.
        p = plan(
            [meal()],
            [meal("A"), meal("B"), meal("X", leftover_of=(0, 2))],
        )
        (v,) = validate_leftover_graph(p)
        assert "meal_index 2" in v and "out of range" in v
        assert "day 0 has 1 meals" in v  # pins WHICH day's length was used

    def test_l2_accepts_a_ref_valid_only_under_the_target_days_length(self) -> None:
        # Mirror: target day 0 is LONGER than the referring day. ref (0,2) is
        # valid; a referring-day bound (1) would wrongly reject it, and under
        # repair=True would silently delete a legitimate link.
        p = plan(
            [meal(), meal("B"), meal("C")],
            [meal("X", leftover_of=(0, 2))],
        )
        assert validate_leftover_graph(p) == []

    # --- L3 self ---

    def test_l3_self_reference(self) -> None:
        p = plan([meal(), meal("X", leftover_of=(0, 1))])
        (v,) = validate_leftover_graph(p)
        assert "points at itself" in v

    # --- L4 direction ---

    def test_l4_forward_across_days(self) -> None:
        p = plan([meal("X", leftover_of=(1, 0))], [meal("Roast")])
        (v,) = validate_leftover_graph(p)
        assert "points forward" in v

    def test_l4_forward_same_day(self) -> None:
        p = plan([meal("X", leftover_of=(0, 1)), meal("Roast")])
        (v,) = validate_leftover_graph(p)
        assert "points forward" in v

    def test_l4_forward_reported_as_direction_not_bounds(self) -> None:
        # A forward ref that is ALSO out of bounds should read as the direction
        # error — the more useful diagnosis.
        p = plan([meal("X", leftover_of=(0, 9))])
        (v,) = validate_leftover_graph(p)
        assert "points forward" in v

    # --- L5 chains ---

    def test_l5_leftover_of_a_leftover(self) -> None:
        p = plan(
            [meal("Roast")],
            [meal("Reheat", leftover_of=(0, 0))],
            [meal("Reheat again", leftover_of=(1, 0))],
        )
        (v,) = validate_leftover_graph(p)
        assert "another leftover" in v

    # --- L6 cycles ---

    def test_l6_cycles_are_structurally_impossible(self) -> None:
        # Strict backward ordering (L4) makes a cycle unconstructible: any
        # attempted cycle contains at least one forward edge, which L4 rejects.
        # Pinned explicitly so the invariant survives if L4 is ever loosened.
        p = plan([meal("A", leftover_of=(1, 0))], [meal("B", leftover_of=(0, 0))])
        violations = validate_leftover_graph(p)
        assert any("points forward" in v for v in violations)

    # --- L7 source usefulness ---

    def test_l7_source_has_no_ingredients(self) -> None:
        p = plan([meal("Empty", ingredients=[])], [meal("X", leftover_of=(0, 0))])
        (v,) = validate_leftover_graph(p)
        assert "no ingredients to share" in v

    # --- L10 the most likely bad value ---

    def test_l10_first_meal_of_the_plan_cannot_be_a_leftover(self) -> None:
        p = plan([meal("X", leftover_of=(0, 0))])
        (v,) = validate_leftover_graph(p)
        assert "points at itself" in v

    # --- L11 fan-in is ALLOWED ---

    def test_l11_two_leftovers_may_share_one_source(self) -> None:
        p = plan(
            [meal("Sunday roast")],
            [meal("Mon lunch", leftover_of=(0, 0))],
            [meal("Tue lunch", leftover_of=(0, 0))],
        )
        assert validate_leftover_graph(p) == []

    def test_multiple_violations_all_reported(self) -> None:
        p = plan(
            [meal("A", leftover_of=(0, 0))],
            [meal("B", leftover_of=(9, 0))],
        )
        assert len(validate_leftover_graph(p)) == 2


class TestRepair:
    def test_repair_nulls_the_link_and_keeps_the_meal(self) -> None:
        p = plan([meal()], [meal("Broken", leftover_of=(9, 9))])
        violations = validate_leftover_graph(p, repair=True)
        assert violations
        survivor = p.days[1].meals[0]
        assert survivor.leftover_of is None
        assert survivor.is_leftover is False
        assert survivor.name == "Broken"  # degraded to an ordinary meal

    def test_repair_leaves_valid_links_intact(self) -> None:
        p = plan(
            [meal("Roast")],
            [meal("Good", leftover_of=(0, 0)), meal("Bad", leftover_of=(7, 0))],
        )
        validate_leftover_graph(p, repair=True)
        assert p.days[1].meals[0].leftover_of is not None
        assert p.days[1].meals[1].leftover_of is None

    def test_repair_is_idempotent(self) -> None:
        p = plan([meal()], [meal("Broken", leftover_of=(9, 9))])
        validate_leftover_graph(p, repair=True)
        assert validate_leftover_graph(p, repair=True) == []

    def test_validate_without_repair_does_not_mutate(self) -> None:
        p = plan([meal()], [meal("Broken", leftover_of=(9, 9))])
        validate_leftover_graph(p)
        assert p.days[1].meals[0].leftover_of is not None


class TestDependents:
    def test_no_dependents(self) -> None:
        p = plan([meal("Roast")], [meal("Pasta")])
        assert leftover_dependents(p, 0, 0) == []

    def test_finds_every_dependent(self) -> None:
        p = plan(
            [meal("Sunday roast")],
            [meal("Mon lunch", leftover_of=(0, 0))],
            [meal("Tue lunch", leftover_of=(0, 0))],
        )
        assert leftover_dependents(p, 0, 0) == [(1, 0), (2, 0)]

    def test_does_not_confuse_different_sources(self) -> None:
        p = plan(
            [meal("Roast"), meal("Soup")],
            [meal("From roast", leftover_of=(0, 0))],
            [meal("From soup", leftover_of=(0, 1))],
        )
        assert leftover_dependents(p, 0, 0) == [(1, 0)]
        assert leftover_dependents(p, 0, 1) == [(2, 0)]


class TestPlanLeftoverLinks:
    """The deterministic assignment planner. Pure function of the day layouts —
    no LLM, no I/O, no randomness — which is what makes the whole design safe:
    the model is never asked for a cross-day index it structurally cannot know.
    """

    def test_no_links_for_a_single_day_plan(self) -> None:
        assert plan_leftover_links([["hot_dinner"]]) == []

    def test_a_plain_lunch_takes_the_leftovers_of_a_plain_dinner(self) -> None:
        links = plan_leftover_links([["breakfast", "lunch", "dinner"]] * 2)
        assert [(a.day_index, a.meal_index, a.source) for a in links] == [
            (1, 1, LeftoverRef(day_index=0, meal_index=2)),
        ]

    def test_links_lunch_to_the_previous_days_dinner(self) -> None:
        layouts = [["hot_dinner"], ["light_lunch"]]
        (a,) = plan_leftover_links(layouts)
        assert (a.day_index, a.meal_index) == (1, 0)
        assert (a.source.day_index, a.source.meal_index) == (0, 0)

    def test_picks_the_right_slots_within_a_day(self) -> None:
        layouts = [
            ["sweet_breakfast", "snack", "hot_dinner"],
            ["sweet_breakfast", "light_lunch", "hot_dinner"],
        ]
        (a,) = plan_leftover_links(layouts)
        assert (a.day_index, a.meal_index) == (1, 1)  # the light_lunch slot
        assert (a.source.day_index, a.source.meal_index) == (0, 2)  # the dinner

    def test_no_link_without_a_batch_friendly_source(self) -> None:
        # Previous day is breakfast + snack only — nothing worth batching.
        assert plan_leftover_links([["sweet_breakfast", "snack"], ["light_lunch"]]) == []

    def test_no_link_without_a_target_slot(self) -> None:
        assert plan_leftover_links([["hot_dinner"], ["sweet_breakfast", "snack"]]) == []

    def test_only_looks_back_one_day(self) -> None:
        # Day 2 has a lunch slot but day 1 has no batch-friendly slot; the
        # planner must NOT reach back to day 0. Reheating a two-day-old dinner
        # is not something anyone wants.
        layouts = [["hot_dinner"], ["sweet_breakfast"], ["light_lunch"]]
        assert plan_leftover_links(layouts) == []

    def test_respects_the_per_plan_cap(self) -> None:
        layouts = [["hot_dinner", "light_lunch"]] * 6
        for cap in (2, 1, 0):
            policy = replace(ADULT_LEFTOVER_POLICY, max_links=cap)
            assert len(plan_leftover_links(layouts, policy=policy)) == cap

    def test_skips_days_with_no_resolved_layout(self) -> None:
        # The legacy meals_per_day path has no layout, so we cannot know which
        # slot to scale — those days get no leftovers, by construction.
        assert plan_leftover_links([None, None]) == []
        assert plan_leftover_links([["hot_dinner"], None]) == []
        assert plan_leftover_links([None, ["light_lunch"]]) == []

    def test_unknown_slot_strings_do_not_match(self) -> None:
        assert plan_leftover_links([["not_a_real_slot"], ["light_lunch"]]) == []

    def test_never_makes_a_source_of_a_slot_already_used(self) -> None:
        # Day 0 has ONE dinner; days 1 and 2 both have lunches. The single
        # source must not be reused, so only one link is produced (no fan-in
        # from the planner, even though the graph permits it).
        layouts = [["hot_dinner"], ["light_lunch"], ["light_lunch"]]
        links = plan_leftover_links(layouts)
        assert len(links) == 1

    def test_produces_a_graph_the_validator_accepts(self) -> None:
        # The planner and the invariants must agree — this is the contract
        # between them, and it is the thing most likely to silently drift.
        layouts = [
            ["hot_dinner", "light_lunch"],
            ["hot_dinner", "light_lunch"],
            ["hot_dinner", "light_lunch"],
        ]
        links = plan_leftover_links(layouts)
        assert links
        days = []
        for d, layout in enumerate(layouts):
            meals = []
            for m, _slot in enumerate(layout):
                ref = next(
                    (a.source for a in links if a.day_index == d and a.meal_index == m),
                    None,
                )
                meals.append(
                    meal(f"d{d}m{m}", leftover_of=(ref.day_index, ref.meal_index) if ref else None)
                )
            days.append(meals)
        assert validate_leftover_graph(plan(*days)) == []


class TestPortionsForDay:
    def test_all_ones_without_links(self) -> None:
        assert portions_for_day([], 0, 3) == [1, 1, 1]

    def test_source_slot_is_doubled(self) -> None:
        links = plan_leftover_links([["hot_dinner"], ["light_lunch"]])
        assert portions_for_day(links, 0, 1) == [2]
        assert portions_for_day(links, 1, 1) == [1]  # the leftover itself is not scaled

    def test_fan_in_triples(self) -> None:
        # Hand-built (the planner won't produce fan-in), but the portion maths
        # must handle it: two leftovers off one source = 3 servings-worth.
        links = [
            LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
            LeftoverAssignment(2, 0, LeftoverRef(day_index=0, meal_index=0), "hot_dinner", "hot_dinner"),
        ]
        assert portions_for_day(links, 0, 1) == [3]

    def test_ignores_out_of_range_source_slots(self) -> None:
        links = [LeftoverAssignment(1, 0, LeftoverRef(day_index=0, meal_index=9), "hot_dinner", "hot_dinner")]
        assert portions_for_day(links, 0, 2) == [1, 1]


class TestPlannerNeverChains:
    """MAIN_COURSE is in BOTH the source and the target set, so a slot turned
    into a leftover on day D is a perfectly good source candidate on day D+1
    unless explicitly excluded.

    Unguarded, this produced day1.meal0 <- day0.meal0 AND day2.meal0 <-
    day1.meal0 — a "Leftovers: Leftovers: X" meal with no ingredients that the
    invariant checker then rejected, by which point the real dish generated for
    that slot had already been destroyed.

    The original tests missed it because they only used hot_dinner/light_lunch
    layouts, where the two sets happen to be disjoint.
    """

    def test_main_course_only_layout_does_not_chain(self) -> None:
        layouts: list[list[str] | None] = [["main_course", "snack"]] * 3
        links = plan_leftover_links(layouts)
        targets = {(a.day_index, a.meal_index) for a in links}
        sources = {(a.source.day_index, a.source.meal_index) for a in links}
        assert not (targets & sources), f"chain: {sorted(targets & sources)}"

    def test_main_course_in_second_slot_does_not_chain(self) -> None:
        layouts: list[list[str] | None] = [["sweet_breakfast", "main_course"]] * 3
        links = plan_leftover_links(layouts)
        targets = {(a.day_index, a.meal_index) for a in links}
        sources = {(a.source.day_index, a.source.meal_index) for a in links}
        assert not (targets & sources)

    def test_main_course_layout_still_produces_a_valid_graph(self) -> None:
        # The contract test, now on the layout that used to break it.
        layouts: list[list[str] | None] = [["main_course", "snack"]] * 4
        links = plan_leftover_links(layouts)
        days = []
        for d, layout in enumerate(layouts):
            meals = []
            for m in range(len(layout or [])):
                ref = next(
                    (a.source for a in links if a.day_index == d and a.meal_index == m),
                    None,
                )
                meals.append(
                    meal(
                        f"d{d}m{m}",
                        leftover_of=(ref.day_index, ref.meal_index) if ref else None,
                    )
                )
            days.append(meals)
        assert validate_leftover_graph(plan(*days)) == []

    def test_mixed_layouts_do_not_chain(self) -> None:
        layouts: list[list[str] | None] = [
            ["hot_dinner", "main_course"],
            ["main_course", "light_lunch"],
            ["main_course", "light_lunch"],
            ["soup", "main_course"],
        ]
        links = plan_leftover_links(
            layouts, policy=replace(ADULT_LEFTOVER_POLICY, max_links=99)
        )
        targets = {(a.day_index, a.meal_index) for a in links}
        sources = {(a.source.day_index, a.source.meal_index) for a in links}
        assert not (targets & sources)

    def test_every_layout_shape_yields_a_valid_graph(self) -> None:
        """Brute force over small layouts built from the slots that actually
        overlap the two sets — the planner and the invariants must never
        disagree, whatever the user configures.

        Runs over EVERY shipped policy, not just the adult defaults. A wider
        lookback makes chaining easier to hit, not harder: with a 3-day window
        day 3 can reach back to day 1's target as well as day 2's, so the L5
        guard has strictly more chances to be wrong under the baby-food policy.
        """
        from itertools import product

        slots = ["main_course", "hot_dinner", "light_lunch", "snack"]
        policies = {
            "adult": replace(ADULT_LEFTOVER_POLICY, max_links=99),
            "baby": replace(BABY_FOOD_LEFTOVER_POLICY, max_links=99),
        }
        for name, policy in policies.items():
            for combo in product(slots, repeat=2):
                for n_days in (2, 3, 4, 5, 6):
                    layouts: list[list[str] | None] = [list(combo)] * n_days
                    links = plan_leftover_links(layouts, policy=policy)
                    targets = {(a.day_index, a.meal_index) for a in links}
                    sources = {
                        (a.source.day_index, a.source.meal_index) for a in links
                    }
                    assert not (targets & sources), (
                        f"[{name}] chain for layout {combo} over {n_days} days: "
                        f"{sorted(targets & sources)}"
                    )
                    # Every link must also point strictly backwards (L4) and
                    # sit inside the policy's window — the two properties the
                    # longer lookback could plausibly break.
                    for a in links:
                        assert a.source.day_index < a.day_index, (
                            f"[{name}] non-backward link {a}"
                        )
                        assert a.day_index - a.source.day_index <= policy.lookback_days, (
                            f"[{name}] link reaches back "
                            f"{a.day_index - a.source.day_index} days, policy "
                            f"allows {policy.lookback_days}: {a}"
                        )


class TestExpandLeftoverGroups:
    """Regeneration replaces meals POSITIONALLY and never changes list lengths
    (`merged_meals[idx] = next(new_meal_iter)`), so a link whose source is
    regenerated stays IN BOUNDS and resolves cleanly — to a different dish.
    Nothing raises, nothing logs, and the plan under-buys because the leftover's
    ingredients were already excluded from the shopping list.

    A bounds check cannot see that. Freezing groups atomically makes it
    unreachable instead of something to detect afterwards.
    """

    def _linked_plan(self) -> MealPlanResponse:
        # day0: [source, other]; day1: [leftover-of-day0.meal0, other]
        return plan(
            [meal("Roast"), meal("Soup")],
            [meal("Reheat", leftover_of=(0, 0)), meal("Salad")],
        )

    def test_no_links_leaves_the_set_alone(self) -> None:
        p = plan([meal("A"), meal("B")], [meal("C"), meal("D")])
        assert expand_leftover_groups({(0, 0)}, p) == {(0, 0)}

    def test_freezing_the_source_freezes_its_leftover(self) -> None:
        p = self._linked_plan()
        assert expand_leftover_groups({(0, 0)}, p) == {(0, 0), (1, 0)}

    def test_freezing_the_leftover_freezes_its_source(self) -> None:
        p = self._linked_plan()
        assert expand_leftover_groups({(1, 0)}, p) == {(0, 0), (1, 0)}

    def test_unrelated_frozen_meals_are_untouched(self) -> None:
        p = self._linked_plan()
        assert expand_leftover_groups({(0, 1)}, p) == {(0, 1)}

    def test_empty_stays_empty(self) -> None:
        assert expand_leftover_groups(set(), self._linked_plan()) == set()

    def test_does_not_mutate_the_caller_set(self) -> None:
        p = self._linked_plan()
        original = {(0, 0)}
        expand_leftover_groups(original, p)
        assert original == {(0, 0)}

    def test_fan_in_pulls_in_every_dependent(self) -> None:
        # One source feeding two leftovers: freezing any member freezes all three.
        p = plan(
            [meal("Roast")],
            [meal("Mon", leftover_of=(0, 0))],
            [meal("Tue", leftover_of=(0, 0))],
        )
        expected = {(0, 0), (1, 0), (2, 0)}
        assert expand_leftover_groups({(0, 0)}, p) == expected
        assert expand_leftover_groups({(1, 0)}, p) == expected
        assert expand_leftover_groups({(2, 0)}, p) == expected

    def test_reaches_a_fixed_point_across_separate_groups(self) -> None:
        # Two independent groups; freezing one member of each pulls in only
        # that group's members.
        p = plan(
            [meal("RoastA"), meal("RoastB")],
            [meal("FromA", leftover_of=(0, 0)), meal("FromB", leftover_of=(0, 1))],
        )
        assert expand_leftover_groups({(1, 0)}, p) == {(0, 0), (1, 0)}
        assert expand_leftover_groups({(1, 1)}, p) == {(0, 1), (1, 1)}

    def test_out_of_range_link_does_not_crash(self) -> None:
        # A stored blob can hold a stale link; expansion must degrade, not raise.
        p = plan([meal("A")], [meal("B", leftover_of=(0, 0))])
        p.days[1].meals[0].leftover_of = LeftoverRef(day_index=9, meal_index=9)
        assert expand_leftover_groups({(1, 0)}, p) == {(1, 0), (9, 9)}


class TestLeftoverSourceNames:
    def test_snapshots_each_leftovers_source_name(self) -> None:
        p = plan([meal("Sunday Roast")], [meal("Reheat", leftover_of=(0, 0))])
        assert leftover_source_names(p) == {(1, 0): "Sunday Roast"}

    def test_empty_without_links(self) -> None:
        assert leftover_source_names(plan([meal("A")], [meal("B")])) == {}

    def test_skips_an_unresolvable_link(self) -> None:
        p = plan([meal("A")], [meal("B", leftover_of=(0, 0))])
        p.days[1].meals[0].leftover_of = LeftoverRef(day_index=9, meal_index=0)
        assert leftover_source_names(p) == {}


class TestLeftoverPolicySelection:
    """Which policy a request plans under. The limits vary by DIET, not by
    preference — see LeftoverPolicy for why that distinction is load-bearing."""

    def test_defaults_to_the_adult_policy(self) -> None:
        assert leftover_policy_for([]) is ADULT_LEFTOVER_POLICY
        assert leftover_policy_for([DietType.VEGETARIAN]) is ADULT_LEFTOVER_POLICY

    def test_baby_food_gets_its_own_policy(self) -> None:
        assert leftover_policy_for([DietType.BABY_FOOD]) is BABY_FOOD_LEFTOVER_POLICY

    def test_baby_food_wins_over_anything_it_is_combined_with(self) -> None:
        # Order-independent on purpose: a plan that is baby food AND something
        # else is still feeding an infant, so the result must not depend on
        # which chip the user tapped first.
        assert (
            leftover_policy_for([DietType.VEGETARIAN, DietType.BABY_FOOD])
            is BABY_FOOD_LEFTOVER_POLICY
        )
        assert (
            leftover_policy_for([DietType.BABY_FOOD, DietType.VEGETARIAN])
            is BABY_FOOD_LEFTOVER_POLICY
        )

    def test_the_adult_policy_is_exactly_what_shipped_before(self) -> None:
        # Regression guard with teeth: this feature is a policy change, and the
        # only way it can hurt an existing user is by leaking into adult plans.
        assert ADULT_LEFTOVER_POLICY.max_links == DEFAULT_MAX_LEFTOVERS_PER_PLAN
        assert ADULT_LEFTOVER_POLICY.lookback_days == 1
        assert ADULT_LEFTOVER_POLICY.max_per_source == 1

    def test_baby_portions_stay_within_what_the_prompt_can_state(self) -> None:
        # The batch block renders "{{ n }}x the usual", but the whole design
        # assumes a batch a human would actually cook in one go. max_per_source
        # of 2 means portions top out at 3; if this is ever raised, re-read the
        # prompt block before assuming it still reads sensibly.
        assert BABY_FOOD_LEFTOVER_POLICY.max_per_source == 2


class TestAdultPolicyUnchanged:
    """The existing behaviour, re-asserted through the new parameter. If any of
    this moves, an ordinary user's plan changed — which this feature must not
    do."""

    def test_still_looks_back_exactly_one_day(self) -> None:
        # Day 2 reaching past day 1 to day 0 is the thing the adult window
        # exists to prevent.
        layouts: list[list[str] | None] = [
            ["hot_dinner"],
            ["sweet_breakfast"],
            ["light_lunch"],
        ]
        assert plan_leftover_links(layouts) == []

    def test_still_refuses_fan_in(self) -> None:
        layouts: list[list[str] | None] = [
            ["hot_dinner"],
            ["light_lunch"],
            ["light_lunch"],
        ]
        links = plan_leftover_links(layouts)
        sources = [(a.source.day_index, a.source.meal_index) for a in links]
        assert len(sources) == len(set(sources)), "adult plans must not fan in"

    def test_max_per_source_is_what_stops_fan_in__not_just_the_lookback(self) -> None:
        """Isolate the cap, because the test above cannot.

        Under the adult policy fan-in is ALREADY structurally impossible:
        ``lookback_days=1`` means each day reaches back to a different day, so
        two targets can never share a source. Deleting the ``max_per_source``
        check entirely leaves that test green — verified by doing it — so it
        proves nothing about the cap.

        Widening only the lookback isolates the cap as the sole remaining
        guard, which is the configuration the baby-food policy actually runs in.
        """
        layouts: list[list[str] | None] = [
            ["main_course"],
            ["light_lunch"],
            ["light_lunch"],
        ]
        no_fan_in = replace(ADULT_LEFTOVER_POLICY, lookback_days=3, max_links=9)
        links = plan_leftover_links(layouts, policy=no_fan_in)
        sources = [(a.source.day_index, a.source.meal_index) for a in links]
        assert len(sources) == len(set(sources)), (
            f"max_per_source=1 must stop the second link reusing day 0: {sources}"
        )


class TestBabyFoodBatches:
    """Frozen purees. Every adult rule is wrong here for the same reason: the
    food is cooked in a batch, portioned and frozen."""

    def test_reaches_back_further_than_one_day(self) -> None:
        # "Reheat Monday's puree on Thursday" — ordinary for baby food, and
        # exactly what the adult one-day window forbids.
        layouts: list[list[str] | None] = [
            ["main_course"],
            ["snack"],
            ["snack"],
            ["light_lunch"],
        ]
        assert plan_leftover_links(layouts) == []  # adult: nothing
        links = plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY)
        assert len(links) == 1
        assert (links[0].day_index, links[0].source.day_index) == (3, 0)

    def test_its_links_say_the_portions_wait_in_the_freezer(self) -> None:
        # The 3-day lookback is only sound for frozen purees; the link carries
        # that, so the UI shows the freezer line, never the 2-day fridge one.
        layouts: list[list[str] | None] = [["main_course"], ["light_lunch"], ["light_lunch"]]
        baby = plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY)
        adult = plan_leftover_links(layouts)
        assert baby and adult
        assert {a.source.storage for a in baby} == {"freezer"}
        assert {a.source.storage for a in adult} == {"fridge"}

    def test_a_link_stored_before_the_field_reads_as_fridge(self) -> None:
        ref = LeftoverRef.model_validate_json('{"day_index": 0, "meal_index": 1}')
        assert ref.storage == "fridge"

    @staticmethod
    def _stored_plan(links: dict[tuple[int, int], tuple[int, int]], days: int) -> str:
        """A plan blob as stored before LeftoverRef.storage existed: two meals a
        day, `links` maps (day, meal) of a leftover to its source."""
        meal = {"name": "Puree", "meal_type": "main_course", "ingredients": [], "steps": ["Blend"]}
        out_days = []
        for d in range(days):
            meals = []
            for m in range(2):
                src = links.get((d, m))
                ref = {"day_index": src[0], "meal_index": src[1]} if src else None
                meals.append({**meal, "leftover_of": ref})
            out_days.append({"meals": meals})
        return json.dumps({"plan_id": 1, "days": out_days, "shopping_list": []})

    @staticmethod
    def _storages(blob: str) -> list[str]:
        plan = MealPlanResponse.model_validate_json(blob)
        return [m.leftover_of.storage for d in plan.days for m in d.meals if m.leftover_of]

    def test_a_stored_link_more_than_a_day_back_marks_the_plan_freezer(self) -> None:
        # Only the baby policy reaches back 3 days, and one policy makes every
        # link, so the 1-day link in the same plan is baby food too.
        blob = self._stored_plan({(3, 0): (0, 0), (1, 1): (0, 1)}, days=4)
        assert self._storages(blob) == ["freezer", "freezer"]

    def test_a_stored_source_feeding_two_leftovers_marks_the_plan_freezer(self) -> None:
        blob = self._stored_plan({(1, 0): (0, 0), (1, 1): (0, 0)}, days=2)
        assert self._storages(blob) == ["freezer", "freezer"]

    def test_a_stored_adult_plan_stays_fridge(self) -> None:
        blob = self._stored_plan({(1, 1): (0, 0), (2, 1): (1, 0)}, days=3)
        assert self._storages(blob) == ["fridge", "fridge"]

    def test_the_correction_survives_a_write(self) -> None:
        """An edit or a repeat re-serializes the blob; it must keep freezer."""
        blob = self._stored_plan({(3, 0): (0, 0)}, days=4)
        rewritten = MealPlanResponse.model_validate_json(blob).model_dump_json()
        assert self._storages(rewritten) == ["freezer"]
        assert json.loads(rewritten)["days"][3]["meals"][0]["leftover_of"]["storage"] == "freezer"

    def test_never_reaches_back_beyond_its_own_window(self) -> None:
        # One day past the 3-day window: day 4 <- day 0 must NOT be emitted.
        layouts: list[list[str] | None] = [
            ["main_course"],
            ["snack"],
            ["snack"],
            ["snack"],
            ["light_lunch"],
        ]
        assert plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY) == []

    def test_one_batch_can_feed_two_later_days(self) -> None:
        layouts: list[list[str] | None] = [
            ["main_course"],
            ["light_lunch"],
            ["light_lunch"],
        ]
        links = plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY)
        assert len(links) == 2
        sources = {(a.source.day_index, a.source.meal_index) for a in links}
        assert sources == {(0, 0)}, "both days should reheat the same batch"
        # 1 original + 2 dependents = a triple batch on day 0.
        assert portions_for_day(links, 0, 1) == [3]

    def test_stops_fanning_in_at_the_policy_limit(self) -> None:
        # A fourth day must NOT pile onto the same source once it is used twice.
        layouts: list[list[str] | None] = [["main_course"], *([["light_lunch"]] * 3)]
        links = plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY)
        per_source: dict[tuple[int, int], int] = {}
        for a in links:
            key = (a.source.day_index, a.source.meal_index)
            per_source[key] = per_source.get(key, 0) + 1
        assert max(per_source.values()) <= BABY_FOOD_LEFTOVER_POLICY.max_per_source
        assert max(portions_for_day(links, 0, 1)) <= 3

    def test_still_never_chains_across_the_wider_window(self) -> None:
        # main_course is in BOTH the source and target sets, so a leftover slot
        # is a tempting source — and a 3-day window gives the planner three
        # chances to make that mistake instead of one.
        layouts: list[list[str] | None] = [["main_course"]] * 6
        links = plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY)
        targets = {(a.day_index, a.meal_index) for a in links}
        sources = {(a.source.day_index, a.source.meal_index) for a in links}
        assert not (targets & sources)

    def test_produces_a_graph_the_invariants_accept(self) -> None:
        # The planner and validate_leftover_graph must agree; fan-in is L11.
        layouts: list[list[str] | None] = [
            ["main_course"],
            ["light_lunch"],
            ["light_lunch"],
        ]
        links = plan_leftover_links(layouts, policy=BABY_FOOD_LEFTOVER_POLICY)
        assert len(links) == 2, "expected the fan-in this test exists to check"

        # Materialise exactly what the planner decided, using the same helpers
        # the rest of this file builds plans with.
        def day_for(d: int) -> list[PlannedMeal]:
            link = next((a for a in links if a.day_index == d), None)
            if link is None:
                return [meal(f"Pear puree d{d}")]
            return [
                meal(
                    f"Leftovers d{d}",
                    leftover_of=(link.source.day_index, link.source.meal_index),
                )
            ]

        assert validate_leftover_graph(plan(*(day_for(d) for d in range(3)))) == []


class TestLeftoverTextFollowsThePlanLanguage:
    """The name and step the server writes into a leftover are in the plan's
    language. A Czech plan used to show "Leftovers: Těstoviny …" and an English
    reheat step among Czech recipes.

    The strings are pinned exactly, not just "contains the source name": every
    one is an identity key that stored plans are compared against, so changing
    a shipped string silently orphans every plan that carries it."""

    @pytest.mark.parametrize(
        ("language", "name", "step"),
        [
            ("English", "Leftovers: Lentil stew", "Reheat the Lentil stew you cooked earlier and serve."),
            ("Czech", "Zbytky: Čočka na kyselo", "Ohřejte dříve uvařené jídlo „Čočka na kyselo“ a podávejte."),
            ("Slovak", "Zvyšky: Šošovicový prívarok", "Zohrejte skôr uvarené jedlo „Šošovicový prívarok“ a podávajte."),
        ],
    )
    def test_name_and_step_are_in_the_plan_language(self, language: str, name: str, step: str) -> None:
        source = name.split(": ", 1)[1]
        assert leftover_display_name(source, language) == name
        assert leftover_steps(source, language) == [step]

    @pytest.mark.parametrize("language", ["German", "Japanese", "", None])
    def test_a_language_without_copy_gets_english(self, language: str | None) -> None:
        """As server email does: a stored plan can be in any of 33
        languages, the copy exists in three."""
        assert leftover_display_name("Guláš", language) == "Leftovers: Guláš"

    def test_generated_steps_are_recognised_in_any_language(self) -> None:
        """Not only the plan's: plans saved before this carry English text
        whatever their language, and repeat must still skip re-screening them."""
        for language in ("English", "Czech", "Slovak"):
            assert is_generated_leftover_steps(leftover_steps("Guláš", language), "Guláš")
        assert not is_generated_leftover_steps(leftover_steps("Guláš", "Czech"), "Svíčková")
        assert not is_generated_leftover_steps(["Ohřejte v mikrovlnce."], "Guláš")

    def test_refresh_moves_legacy_english_text_into_the_plan_language(self) -> None:
        legacy = meal(
            name=leftover_display_name("Guláš", "English"), leftover_of=(0, 0)
        )
        legacy.steps = leftover_steps("Guláš", "English")
        refresh_leftover_text(legacy, "Guláš", "Hovězí guláš", "Czech")
        assert legacy.name == "Zbytky: Hovězí guláš"
        assert legacy.steps == ["Ohřejte dříve uvařené jídlo „Hovězí guláš“ a podávejte."]

    def test_refresh_keeps_the_users_own_wording(self) -> None:
        """Each field on its own: response_json is the only copy of an edit."""
        edited = meal(name="Guláš na středu", leftover_of=(0, 0))
        edited.steps = leftover_steps("Guláš", "Czech")
        refresh_leftover_text(edited, "Guláš", "Hovězí guláš", "Czech")
        assert edited.name == "Guláš na středu"
        assert edited.steps == leftover_steps("Hovězí guláš", "Czech")

        edited.name = leftover_display_name("Hovězí guláš", "Czech")
        edited.steps = ["Ohřejte v mikrovlnce a přidejte knedlík."]
        refresh_leftover_text(edited, "Hovězí guláš", "Guláš", "Czech")
        assert edited.name == "Zbytky: Guláš"
        assert edited.steps == ["Ohřejte v mikrovlnce a přidejte knedlík."]
