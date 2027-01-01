"""Eggs by the piece and Czech spelling (app/services/recipe_wording.py). The
sentences are cut from real synthetic plans: the model wrote every one."""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.dietary import Allergen
from app.core.meal_types import MealType
from app.models.plan_models import (
    GeneratedMeal,
    IngredientAmount,
    LlmDayResponse,
    MealPlanRequest,
    MealPlanResponse,
    PlannedMeal,
)
from app.services.allergen_screen import AllergenScreenError
from app.services.meal_planner import generate_partial_day, generate_single_day
from app.services.recipe_wording import EGG_GRAMS, is_egg, mend_letters, tidy_wording


def _tidied(*steps: str, name: str = "Snídaně", **ingredients: float) -> PlannedMeal:
    meal = PlannedMeal(
        name=name, meal_type=MealType.HOT_DINNER, steps=list(steps),
        ingredients=[
            IngredientAmount(name=n, name_en=n.replace("_", " "), quantity_grams=g) for n, g in ingredients.items()
        ],
    )
    tidy_wording([meal])
    return meal


class TestEggs:
    @pytest.mark.parametrize(("written", "read"), [
        ("Rozklepněte do mísy 200 g vejce.", "Rozklepněte do mísy 4 vejce."),
        ("V misce rozšlehejte 120 g vajec se solí.", "V misce rozšlehejte 2 vejce se solí."),
        ("Uvařte 50 g vejce natvrdo.", "Uvařte 1 vejce natvrdo."),
        ("Vlijte 300 g vajec do pánve.", "Vlijte 5 vajec do pánve."),
        ("Rozklepněte 100 g vajíček do misky.", "Rozklepněte 2 vejce do misky."),
        ("Smíchejte 80 g mouky, 100 g rozšlehaných vajec a 2 g soli.", "Smíchejte 80 g mouky, 2 rozšlehaná vejce a čtvrt lžičky soli."),
        ("Přidejte 60 g rozšlehaného vejce.", "Přidejte 1 rozšlehané vejce."),
        ("Přidejte 300 g uvařených vajec.", "Přidejte 5 uvařených vajec."),
        ("Ušlehejte bílky ze 120 g vajec.", "Ušlehejte bílky ze 2 vajec."),
        ("Ušlehejte bílky z 50 g vejce.", "Ušlehejte bílky z 1 vejce."),
        ("Oddělte žloutky od bílků u 100 g vajec.", "Oddělte žloutky od bílků u 2 vajec."),
        ("Uvařte 110 g vajec (2 kusy) natvrdo.", "Uvařte 2 vejce natvrdo."),
        ("Rozklepněte 4 vejce (240 g) do misky.", "Rozklepněte 4 vejce do misky."),
        ("Crack 4 eggs (about 200 g) into a bowl.", "Crack 4 eggs into a bowl."),
        ("Crack 120 g eggs into a bowl.", "Crack 2 eggs into a bowl."),
        ("Dip into 50 g beaten egg.", "Dip into 1 beaten egg."),
        ("Crack 100 g of eggs into the pan.", "Crack 2 eggs into the pan."),
    ])
    def test_a_step_counts_them(self, written: str, read: str) -> None:
        # The rest of a recipe tells the language.
        for rest in ("Podávejte s řeřichou.", "Serve it with bread."):
            if ("egg" in written) == ("bread" in rest):
                assert _tidied(written, rest).steps == [read, rest]

    @pytest.mark.parametrize("step", [
        # A number would need the noun in another case.
        "Přelijte klobásu rozšlehanými 270 g vajec.", "Smíchejte brambory se 100 g vajec.",
        "Závin potřete 50 g rozšlehaného vejce.", "Obalte v mouce a v rozšlehaném 50 g vejce.",
        "Obalte ve 40 g mouky, v 60 g rozšlehaných vajec a v 50 g strouhanky.",
        # Not whole eggs.
        "Uvařte 160 g vaječných nudlí.", "Rozklepněte 240 g vaječných bílků.", "Cook 160 g egg noodles.",
        "Whisk 60 g egg whites.", "Boil 100 g egg-free pasta.",
        # Only the end of a range.
        "Rozklepněte 100–150 g vajec.", "Rozklepněte 100 až 150 g vajec.", "Whisk 100 to 150 g eggs.",
        # Half an egg, a baby's portion.
        "Smíchejte 80 g másla a 25 g vejce.", "Rozklepněte 2 vejce do misky.",
    ])
    def test_anything_else_is_left_as_written(self, step: str) -> None:
        rest = "Serve it with bread." if "egg" in step else "Podávejte s řeřichou."
        assert _tidied(step, rest).steps == [step, rest]

    @pytest.mark.parametrize(("grams", "whole"), [
        (50, 1), (60, 1), (100, 2), (110, 2), (120, 2), (150, 3), (180, 3), (200, 4), (240, 4), (250, 5),
    ])
    def test_the_list_says_the_same_number(self, grams: float, whole: int) -> None:
        meal = _tidied(f"Uvařte {grams} g vajec.", eggs=grams)
        assert meal.ingredients[0].quantity_grams == whole * EGG_GRAMS
        assert meal.ingredients[0].canonical_name == "egg"
        assert meal.steps[0].startswith(f"Uvařte {whole} ")

    def test_part_of_an_egg_and_other_foods_keep_their_weight(self) -> None:
        meal = _tidied("Uvařte.", egg=25, egg_whites=120, eggplant=230, quail_eggs=60)
        assert [i.quantity_grams for i in meal.ingredients] == [25, 120, 230, 60]
        assert [i.canonical_name for i in meal.ingredients] == ["egg", None, "aubergine", None]

    def test_which_names_are_eggs(self) -> None:
        assert all(is_egg(n) for n in ("egg", "Eggs", "free-range eggs", "large chicken eggs"))
        assert not any(is_egg(n) for n in (None, "", "egg noodles", "quail eggs", "chocolate egg", "eggnog"))


class TestAmounts:
    @pytest.mark.parametrize(("written", "read"), [
        ("Nakrájejte 300 g vepřová kýta na plátky.", "Nakrájejte 300 g vepřové kýty na plátky."),
        ("Řízky obalte v 50 g pšeničná mouka a v 80 g strouhanka.", "Řízky obalte v 50 g pšeničné mouky a v 80 g strouhanky."),
        ("Přidejte 160 g bulgur, zalijte 480 ml voda.", "Přidejte 160 g bulguru, zalijte 480 ml vody."),
        ("Přidejte 350 g uzené tofu a 300 g kysané zelí.", "Přidejte 350 g uzeného tofu a 300 g kysaného zelí."),
        ("Přidejte 500 g mleté hovězí maso.", "Přidejte 500 g mletého hovězího masa."),
        ("Opečte 300 g kuřecí prsa a 240 g bílé fazole.", "Opečte 300 g kuřecích prsou a 240 g bílých fazolí."),
        ("Propláchněte 120 g jasmínová rýže studenou vodou.", "Propláchněte 120 g jasmínové rýže studenou vodou."),
        ("Přidejte 1 lžičku mletá sladká paprika.", "Přidejte 1 lžičku mleté sladké papriky."),
        ("Přidejte 5 lžic hladká mouka.", "Přidejte 5 lžic hladké mouky."),
        ("Ochuťte je 1 lžičkou čerstvě mletý pepř.", "Ochuťte je 1 lžičkou čerstvě mletého pepře."),
    ])
    def test_the_food_after_an_amount_gets_its_case(self, written: str, read: str) -> None:
        assert _tidied(written).steps == [read]

    def test_the_case_comes_before_the_spoon(self) -> None:
        """Grams of "sůl" stayed grams: spoons go by the genitive."""
        assert _tidied("Přidejte 30 g olivový olej a 5 g sůl.").steps == ["Přidejte 2 lžíce olivového oleje a 1 lžičku soli."]

    @pytest.mark.parametrize("step", [
        "Přidejte 300 g kuřecích prsou, 200 g papriky a 150 g jablka.",
        "Vmíchejte mletý kmín, 4 plátky sýra a olivový olej.",
        "Posypte je 100 g sýr nastrouhaný nahrubo a podávejte.",
        "Přidejte 200 g mrkev-celer směsi.",
        "Pridajte 300 g bravčové mäso a 100 g ryža.",
    ])
    def test_everything_else_is_left_as_written(self, step: str) -> None:
        assert _tidied(step).steps == [step]


class TestSpelling:
    def test_the_common_misspellings(self) -> None:
        meal = _tidied(
            "Na panvici rozhřejte 1 lžíci oleje.", "Nakrajte cibuli, dejte ji do panvice a stlumte plamen.",
            "Privěďte k varu, přidejte půl lžički soli a dušte 5 minut.", "Scedte rýži v sitku.",
            "Pečte na 180 stupňů celzia.", name="Vejce na panvici",
        )
        assert meal.steps == [
            "Na pánvi rozehřejte 1 lžíci oleje.", "Nakrájejte cibuli, dejte ji do pánve a ztlumte plamen.",
            "Přiveďte k varu, přidejte půl lžičky soli a duste 5 minut.", "Sceďte rýži v sítku.",
            "Pečte na 180 stupňů Celsia.",
        ]
        assert meal.name == "Vejce na pánvi"
        assert _tidied("Navrch dejte sýr apečte 15 minut.", "Rozděřte kaši a přidejte 1 lžičku majeránky.").steps == [
            "Navrch dejte sýr a pečte 15 minut.", "Rozdělte kaši a přidejte 1 lžičku majoránky.",
        ]

    @pytest.mark.parametrize(("written", "read"), [
        ("Zakryjte a vařte 10 minutes.", "Zakryjte a vařte 10 minut."),
        ("Povařte 2 minut a odstavte.", "Povařte 2 minuty a odstavte."),
        ("Opékejte 1 minute z každé strany.", "Opékejte 1 minutu z každé strany."),
        ("Pečte 2 až 3 minutes.", "Pečte 2 až 3 minuty."),
        ("Míchejte 1,5 minutes.", "Míchejte 1,5 minuty."),
        ("Duste 2 hours.", "Duste 2 hodiny."),
        ("Mixujte 30 seconds.", "Mixujte 30 sekund."),
        ("Opékejte dalších 4 minut.", "Opékejte další 4 minuty."),
        ("Posledních 2 minutes vařte odkryté.", "Poslední 2 minuty vařte odkryté."),
        ("Během posledních 3 minutes přidejte česnek.", "Během posledních 3 minut přidejte česnek."),
        ("Restujte po dobu 3 minutes.", "Restujte 3 minuty."),
        ("Nechte rozvonět po dobu 1 minute.", "Nechte rozvonět 1 minutu."),
    ])
    def test_a_time_is_said_in_czech(self, written: str, read: str) -> None:
        assert _tidied("Nakrájejte cibuli.", written).steps[1] == read

    @pytest.mark.parametrize("step", [
        "Míchejte 3 minuty.", "Opékejte ještě 5 minut.", "Hotové do 2 minut, podávejte.", "Opékejte je po 3 minutách.",
        "Nakrájejte je na 10 dílků.", "Pečte každých 5 minut z jedné strany.", "Vařte 10 min.", "Cook for 5 minutes until soft, nakrájejte.",
    ])
    def test_a_time_said_right_stays(self, step: str) -> None:
        assert _tidied("Nakrájejte cibuli.", step).steps[1] == step

    @pytest.mark.parametrize(("written", "read"), [
        ("Pridajte cibuľu a restujte ich 3 minutes.", "Pridajte cibuľu a restujte ich 3 minúty."),
        ("Osoľte a varte po dobu 4 minutes.", "Osoľte a varte po dobu 4 minút."),
        ("Dôkladne varte 5 minutes.", "Dôkladne varte 5 minút."),
        ("Pridajte soľ a opekajte ďalších 2 minút.", "Pridajte soľ a opekajte ďalšie 2 minúty."),
    ])
    def test_and_in_slovak(self, written: str, read: str) -> None:
        assert _tidied("Osoľte vodu.", written).steps[1] == read

    def test_slovak_is_left_alone(self) -> None:
        steps = ["Na panvici rozohrejte olej.", "Nakrajajte cibuľu a dajte ju do panvice."]
        assert _tidied(*steps).steps == steps


@pytest.mark.parametrize("allergens", [[], [Allergen.MILK]], ids=["unscreened", "screened"])
@patch("app.services.meal_planner.llm_client")
async def test_every_generated_day_is_tidied(llm: MagicMock, allergens: list[Allergen]) -> None:
    llm.chat_json = AsyncMock(side_effect=lambda **_: LlmDayResponse(meals=[GeneratedMeal(
        name="Vejce", meal_type=MealType.HOT_DINNER, steps=["Do panvice rozklepněte 120 g vajec."],
        ingredients=[IngredientAmount(name="vejce", quantity_grams=120, name_en="egg")],
    )]))
    request = MealPlanRequest(meals_per_day=1, people_count=1, language="Czech", allergens=allergens)
    for day in (
        await generate_single_day(request),
        await generate_partial_day(request, frozen_meals=[], slots_to_generate=[MealType.HOT_DINNER.value]),
    ):
        assert day.meals[0].steps == ["Do pánve rozklepněte 2 vejce."]
        assert day.meals[0].ingredients[0].quantity_grams == 110


@pytest.mark.parametrize(("written", "read"), [
    ("Omyjte 300 g kuřecích prsou, osušte je a nakrájejte je na kousky.", "Osušte 300 g kuřecích prsou a nakrájejte je na kousky."),
    ("Omyjte a osušte 300 g krůtích prsou, potřete je olejem.", "Osušte 300 g krůtích prsou, potřete je olejem."),
    ("Omyjte a nakrájejte 300 g kuřecích prsou na nudličky.", "Osušte a nakrájejte 300 g kuřecích prsou na nudličky."),
    ("Opláchněte 300 g kuřecích prsou pod tekoucí vodou a osušte papírovou utěrkou.", "Osušte 300 g kuřecích prsou papírovou utěrkou."),
    ("Opláchněte 300 g krůtích prsou vodou, osušte je, nakrájejte na dva steaky.", "Osušte 300 g krůtích prsou, nakrájejte na dva steaky."),
    ("Mezitím omyjte 350 g libové vepřové pečeně.", "Mezitím osušte 350 g libové vepřové pečeně."),
    ("Kuřecí prsa omyjte, osušte a nakrájejte na dva plátky.", "Kuřecí prsa osušte a nakrájejte na dva plátky."),
    ("Kuřecí prsa o váze 450 g omyjte a nakrájejte.", "Kuřecí prsa o váze 450 g osušte a nakrájejte."),
    ("Omyjte 300 g kuřecích prsou a 200 g mrkve.", "Osušte 300 g kuřecích prsou a omyjte 200 g mrkve."),
    ("Opláchněte celé kuře, poté ho osolte.", "Osušte celé kuře, poté ho osolte."),
    ("Jehněčí kotlety (400 g) omyjte, osušte a osolte.", "Jehněčí kotlety (400 g) osušte a osolte."),
])
def test_raw_meat_is_patted_dry_not_washed(written: str, read: str) -> None:
    meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[], steps=[written, "Vařte v hrnci, dokud není měkké."])
    tidy_wording([meal])
    assert meal.steps[0] == read


@pytest.mark.parametrize("step", [
    "Omyjte 200 g mrkve a kuřecí prsa nakrájejte.", "Omyjte 150 g rajčat, maso nakrájejte.",
    "Maso dejte stranou a cibuli omyjte.", "Slijte fazole, propláchněte je vodou a přidejte do hrnce k masu.",
    "Propláchněte 140 g rýže v hustém sítku studenou vodou.", "Po práci s masem si omyjte ruce.",
    "Omyjte ruce po kuřecím.", "Po kontaktu s kuřecím masem omyjte ruce.", "Prkénko po kuřecím mase omyjte horkou vodou.",
    "Prkénko od kuřecího masa omyjte.", "Maso osolte, omyjte si ruce.", "Omyjte si ruce, nůž i prkénko od masa.",
    "Nakrájejte kuřecí prsa, omyjte prkénko a nůž.", "Kuřecí maso nakrájejte a omyjte ruce.", "Zeleninu a maso omyjte.",
    "Kuřecí prsa dejte do misky, umyjte ruce.", "Omyjte důkladně ruce i maso.",
    "Opláchněte 300 g pstruha a osušte ho.",
    "Opláchněte 500 g hovězích kostí s masem pod studenou vodou.",
])
def test_what_should_be_washed_still_is(step: str) -> None:
    meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[], steps=[step, "Vařte v hrnci, dokud není měkké."])
    tidy_wording([meal])
    assert meal.steps[0] == step


def test_broken_letters_are_mended() -> None:
    meal = _tidied("Přidejte mlet½ pepř, 1½ lžíce ml©ka a ½ cibule.", "¡Listo! Foto © Eva", name="Gul¡š v asijsk© omáčce", **{"rostlinn½ olej": 10})
    mend_letters([meal])
    assert meal.name == "Guláš v asijské omáčce"
    assert meal.steps == ["Přidejte mletý pepř, 1½ lžíce mléka a ½ cibule.", "¡Listo! Foto © Eva"]
    assert meal.ingredients[0].name == "rostlinný olej"


@pytest.mark.parametrize(("written", "read"), [
    (";apple cider vinegar", "apple cider vinegar"), (".olive oil", "olive oil"), ("canonical_name_onion", "onion"),
    ("7 up", "7 up"), ("žampiony", "žampiony"), ("—", "—"),
])
def test_what_stands_before_a_name_by_mistake_goes(written: str, read: str) -> None:
    meal = _tidied("Cook.", salt=10)
    meal.ingredients[0].name = written
    mend_letters([meal])
    assert meal.ingredients[0].name == read


@patch("app.services.meal_planner.llm_client")
async def test_the_allergen_screen_reads_the_mended_word(llm: MagicMock) -> None:
    llm.chat_json = AsyncMock(return_value=LlmDayResponse(meals=[GeneratedMeal(
        name="Kaše", meal_type=MealType.SAVORY_BREAKFAST, steps=["Uvařte."],
        ingredients=[IngredientAmount(name="ml©ko", name_en="drink", quantity_grams=200)],
    )]))
    with pytest.raises(AllergenScreenError):
        await generate_single_day(MealPlanRequest(meals_per_day=1, people_count=1, language="Czech", allergens=[Allergen.MILK]))


# ── A tin is drained, and the steps say so ──────────────────────────────────


@pytest.mark.parametrize("food, step, read", [
    # The owner's breakfast of 2026-12-29.
    ("bílé fazole v nálevu", "Přidejte 200 g bílých fazolí v nálevu a prohřívejte 5 minut.",
     "Fazole z plechovky slijte a propláchněte vodou. Přidejte 200 g bílých fazolí a prohřívejte 5 minut."),
    # The weight after draining asks for nothing.
    ("konzervovaná cizrna", "Přidejte 1 plechovku cizrny (240 g po slití).",
     "Cizrnu z plechovky slijte a propláchněte vodou. Přidejte 1 plechovku cizrny (240 g po slití)."),
    ("tuňák v konzervě", "Vmíchejte tuňáka.", "Tuňáka z plechovky slijte. Vmíchejte tuňáka."),
    ("canned chickpeas", "Stir in the chickpeas.", "Drain and rinse the canned chickpeas. Stir in the chickpeas."),
    ("canned beans", "Stir in 1 can of beans (240 g drained).", "Drain and rinse the canned beans. Stir in 1 can of beans (240 g drained)."),
])
def test_a_tin_is_drained_where_it_is_first_used(food: str, step: str, read: str) -> None:
    grams = {food: 240.0}
    last = "Serve with the rest." if step.startswith("Stir") else "Podávejte, dokud je teplé."
    meal = _tidied("Heat the pan." if step.startswith("Stir") else "Rozehřejte pánev.", step, last, name="Snídaně", **grams)
    assert meal.steps[1:] == [read, last]


@pytest.mark.parametrize("food, step", [
    ("konzervované fazole", "Otevřete 1 plechovku fazolí (240 g po slití), slijte je a propláchněte."),
    ("konzervované fazole", "Přidejte 240 g slitých a propláchnutých fazolí."),
    ("canned tuna", "Top with 160 g drained tuna and the eggs."),
    # All of the tin is used, or there is no tin.
    ("loupaná rajčata", "Přidejte 1 plechovku loupaných rajčat (400 g)."),
    ("fazole v tomatové omáčce", "Ohřejte 1 plechovku fazolí."),
    ("fazolové lusky", "Uvařte 200 g fazolových lusků."),
])
def test_nothing_is_said_about_draining_when_it_need_not_be(food: str, step: str) -> None:
    last = "Serve with the rest." if step.startswith("Top") else "Podávejte, dokud je teplé."
    grams = {food: 240.0}
    assert _tidied(step, last, name="Snídaně", **grams).steps[0] == step


def test_a_plan_stored_before_the_rules_reads_like_a_new_one_once() -> None:
    old = PlannedMeal(
        name="Fazolová snídaně", meal_type=MealType.SAVORY_BREAKFAST,
        ingredients=[IngredientAmount(name="bílé fazole v nálevu", quantity_grams=200), IngredientAmount(name="vejce", name_en="egg", quantity_grams=130)],
        steps=["Oloupejte 60 g cibule.", "Přidejte 200 g bílých fazolí v nálevu a 5 g soli."],
    )
    def read(meal: PlannedMeal) -> PlannedMeal:
        stored = {"plan_id": 1, "days": [{"meals": [meal.model_dump(mode="json")]}], "shopping_list": []}
        return MealPlanResponse.model_validate(stored).days[0].meals[0]

    now = read(old)
    assert now.steps[1] == "Fazole z plechovky slijte a propláchněte vodou. Přidejte 200 g bílých fazolí a 1 lžičku soli."
    # The list and the fridge went by the amounts.
    assert [i.quantity_grams for i in now.ingredients] == [200, 130]
    # What somebody writes into it afterwards is left alone.
    theirs = now.model_copy(update={"steps": ["Oloupejte cibuli.", "Přidejte fazole i s nálevem a 5 g soli."]})
    assert read(theirs).steps == theirs.steps


@pytest.mark.parametrize("step", ["Kuhajte 200 g riža v 400 ml vode 15 minut.", "Dodajte 100 g luka i pecite 3 minute."])
def test_slovenian_and_croatian_get_no_slovak_times(step: str) -> None:
    meal = PlannedMeal(name="-", meal_type=MealType.DINNER, ingredients=[], steps=[step])
    tidy_wording([meal])
    assert meal.steps == [step]


def test_a_czech_recipe_without_czech_letters_gets_no_slovak_times() -> None:
    assert _tidied("Nalijte olej a restujte cibuli 5 minut.").steps == ["Nalijte olej a restujte cibuli 5 minut."]


@pytest.mark.parametrize(("grams", "steps", "read"), [
    (180, ("Crack 4 eggs into a bowl.",), 220), (720, ("Whisk 12 eggs with salt.",), 660), (165, ("Rozklepněte čtyři vejce do misky.",), 220), (200, ("Rozbite 4 vajcia.",), 220), (300, ("Rozšlehejte šest vajec.",), 330),
    # Two numbers, one that cannot be meant, and none.
    (260, ("Whisk 4 eggs.", "Boil 2 eggs."), 275), (110, ("Serve with 4 eggs.",), 110), (165, ("Crack the eggs.",), 165), (165, ("Whisk 2-3 eggs.",), 165),
])
def test_the_list_has_the_eggs_that_are_cracked(grams: float, steps: tuple[str, ...], read: float) -> None:
    assert _tidied(*steps, eggs=grams).ingredients[0].quantity_grams == read
