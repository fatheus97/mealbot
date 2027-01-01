"""Small weights in recipe steps go by the spoon (app/services/spoons.py). Most
sentences are cut from real synthetic plans."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import PlannedMeal
from app.services.recipe_wording import tidy_wording
from app.services.spoons import czech_spoons, english_spoons


@pytest.mark.parametrize(("written", "read"), [
    # What to add: accusative.
    ("Přidejte 2 g soli, 1 g mletého černého pepře a 30 g másla.",
     "Přidejte čtvrt lžičky soli, půl lžičky mletého černého pepře a 2 lžíce másla."),
    ("V hrnci rozehřejte 15 g řepkového oleje a orestujte cibuli.",
     "V hrnci rozehřejte 1 lžíci řepkového oleje a orestujte cibuli."),
    ("Vmíchejte 16 g kakaa a 12 g cukru.", "Vmíchejte 2 lžíce kakaa a 1 lžíci cukru."),
    ("Přilijte 30 ml citronové šťávy.", "Přilijte 2 lžíce citronové šťávy."),
    ("Přidejte 5 g sušené majoránky a 1 g soli.", "Přidejte 1,5 lžíce sušené majoránky a 2 špetky soli."),
    ("15 g másla rozpusťte.", "1 lžíci másla rozpusťte."),
    ("2 g soli rozmíchejte ve vodě.", "Čtvrt lžičky soli rozmíchejte ve vodě."),
    # What to do it with: instrumental.
    ("Maso osolte 5 g soli a potřete 30 g oleje.", "Maso osolte 1 lžičkou soli a potřete 2 lžícemi oleje."),
    ("Osolte 300 g kuřecích prsou 2 g soli a opepřete 2 g pepře.",
     "Osolte 300 g kuřecích prsou čtvrt lžičkou soli a opepřete 1 lžičkou pepře."),
    ("Osolte 800 g kuřete 5 g soli.", "Osolte 800 g kuřete 1 lžičkou soli."),
    ("Kaši přelijte 40 g rozpuštěného másla.", "Kaši přelijte 2,5 lžíce rozpuštěného másla."),
    ("Chléb namažte 30 g másla.", "Chléb namažte 2 lžícemi másla."),
    ("Na chléb namažte 30 g másla.", "Na chléb namažte 2 lžíce másla."),
    ("Na chléb a pečivo namažte 30 g másla.", "Na chléb a pečivo namažte 2 lžíce másla."),
    ("Nakrájejte chléb na plátky a poté namažte 30 g másla.", "Nakrájejte chléb na plátky a poté namažte 2 lžícemi másla."),
    ("Nakrájejte 200 g vánočky na plátky a namažte je 30 g másla.",
     "Nakrájejte 200 g vánočky na plátky a namažte je 2 lžícemi másla."),
    # As far from the smaller spoon as from the bigger one: only the bigger is within a fifth.
    ("Přidejte 10 g cukru a 5 g mleté sladké papriky.", "Přidejte 2,5 lžičky cukru a 2,5 lžičky mleté sladké papriky."),
    ("Přidejte 10 g prášku do pečiva.", "Přidejte 2,5 lžičky prášku do pečiva."),
    # "Koření" ends like an adjective, and "chia" is none.
    ("Posypte rybu 2 g italského koření a půl lžičkou soli.", "Posypte rybu 1 lžičkou italského koření a půl lžičkou soli."),
    ("Vmíchejte 10 g chia semínek a 1 g šafránu.", "Vmíchejte 1 lžíci chia semínek a špetku šafránu."),
    ("Přidejte 1 g rozmarýnu.", "Přidejte 1 lžičku rozmarýnu."),
    # Ginger by the length of the root.
    ("Nastrouhejte 10 g čerstvého zázvoru.", "Nastrouhejte 2 cm čerstvého zázvoru."),
    ("Přidejte 4 g mletého zázvoru.", "Přidejte 2 lžičky mletého zázvoru."),
    # A spoon the model wrote itself, without its case or its accent.
    ("Vmíchejte 1 lžíce hořčice, 1 lžička medu a špetka kmínu.", "Vmíchejte 1 lžíci hořčice, 1 lžičku medu a špetku kmínu."),
    ("Ochuťte 1 lžičkou soli a půl lžičky mletého pepře.", "Ochuťte 1 lžičkou soli a půl lžičkou mletého pepře."),
    ("Promíchejte zeleninu s 1 lžíce oleje.", "Promíchejte zeleninu s 1 lžící oleje."),
    ("Rozehřejte 1 lžici oleje a přidejte půl lžički soli.", "Rozehřejte 1 lžíci oleje a přidejte půl lžičky soli."),
    ("Soli stačí půl lžički.", "Soli stačí půl lžičky."),
    # After a preposition, which grows an e before "dvě" and "tři".
    ("Smíchejte tvaroh s 30 g medu a 1 g skořice.", "Smíchejte tvaroh s 1,5 lžíce medu a půl lžičkou skořice."),
    ("Cibuli orestujte na 30 g oleje.", "Cibuli orestujte na 2 lžících oleje."),
    ("Z 30 g másla a 20 g hladké mouky připravte jíšku.", "Ze 2 lžic másla a 2,5 lžíce hladké mouky připravte jíšku."),
    ("Vařte ve vodě s 1 g soli.", "Vařte ve vodě se 2 špetkami soli."),
    ("Namažte rohlík pomocí 30 g másla.", "Namažte rohlík pomocí 2 lžic másla."),
    # "The remaining" goes by the number.
    ("Vmíchejte zbylých 15 g másla.", "Vmíchejte zbývající 1 lžíci másla."),
    ("Promíchejte se zbývajícími 30 g másla.", "Promíchejte se zbývajícími 2 lžícemi másla."),
    ("Rozehřejte dalších 15 g oleje.", "Rozehřejte další 1 lžíci oleje."),
    ("Opečte na dalších 30 g oleje.", "Opečte na dalších 2 lžících oleje."),
    # Joined by "a" it is still the same list, whatever its case.
    ("Ochuťte maso pomocí půl lžičky soli a 3 g mletého pepře.", "Ochuťte maso pomocí půl lžičky soli a 1,5 lžičky mletého pepře."),
    ("Osmahněte cibuli na 30 g oleje a 10 g másla.", "Osmahněte cibuli na 2 lžících oleje a 2 lžičkách másla."),
    ("Opečte na zbývajících 10 g oleje.", "Opečte na zbývajících 2 lžičkách oleje."),
    # Garlic by the clove, and a count that stood beside the grams goes.
    ("Prolisujte 10 g česneku.", "Prolisujte 2 stroužky česneku."),
    ("Ochuťte 5 g prolisovaného česneku.", "Ochuťte 1 stroužkem prolisovaného česneku."),
    ("Rozehřejte 30 g oleje (2 lžíce).", "Rozehřejte 2 lžíce oleje."),
    # Fresh herbs by the handful, a few leaves of them by the spoon.
    ("Nasekejte 10 g čerstvé bazalky.", "Nasekejte hrst čerstvé bazalky."),
    ("Posypte 15 g nasekané petržele a podávejte.", "Posypte hrstí nasekané petržele a podávejte."),
    ("Smíchejte tvaroh s 10 g pažitky.", "Smíchejte tvaroh s hrstí pažitky."),
    ("Přidejte 5 g čerstvého tymiánu a 10 g nasekaného čerstvého rozmarýnu.",
     "Přidejte 2,5 lžičky čerstvého tymiánu a 1,5 lžíce nasekaného čerstvého rozmarýnu."),
    ("Přidejte 5 g pažitky.", "Přidejte 1 lžíci pažitky."),
    ("Vmíchejte zbylých 10 g čerstvého kopru.", "Vmíchejte zbývající hrst čerstvého kopru."),
    ("Přidejte 2 g sušené pažitky a 2 g sušené máty.", "Přidejte 2 g sušené pažitky a 2 lžičky sušené máty."),
])
def test_czech_steps(written: str, read: str) -> None:
    assert czech_spoons(written) == read


@pytest.mark.parametrize("step", [
    "Přidejte 2 lžíce oleje, 1 lžičku soli a špetku pepře.",  # already right
    "Ze 100 g mouky odeberte 5 lžic.", "Přidejte sůl z 1 lžíce mořské soli.",
    "Stačí 1 lžíce oleje.", "Přidejte olej (1 lžíce).", "Přidejte 1-1 lžíce oleje.",  # no verb that asks for a case, or no whole number
    "Přidejte 60 g másla.", "Přilijte 500 ml vody.",  # for the scale and the jug
    "Nakrájejte 40 g červené papriky.", "Nakrájejte 20 g petržele.", "Přidejte 10 g bazalky.", "Zalijte 4 g černého čaje vodou.", "Nasekejte 30 g čerstvé petržele.", "Nastrouhejte 40 g čerstvého zázvoru.",
    "Přidejte 7 g sušeného droždí a 40 g strouhanky.", "Obalte maso v 40 g hladké mouky.",
    "Přidejte 30 g máslových sušenek.",
    # Only the end of a range.
    "Osolte 5–10 g soli.", "Přidejte 10 – 15 g oleje.", "Přidejte 10-15 g oleje.", "Přidejte 10 až 15 g oleje.",
    "Přidejte 10 g až 15 g oleje.", "Přidejte 1/2 g soli.", "Přidejte 10 nebo 15 g česneku.",
    # A list that began in the locative may be over: no case to be sure of.
    "Maso obalte ve 100 g mouky, 5 g soli.",
])
def test_czech_steps_left_as_written(step: str) -> None:
    assert czech_spoons(step) == step


@pytest.mark.parametrize(("written", "read"), [
    ("Melt 30 g butter in a pan.", "Melt 2 tablespoons of butter in a pan."),
    ("Add 2 g salt and 1 g of ground black pepper.", "Add a quarter teaspoon of salt and half a teaspoon of ground black pepper."),
    ("Add 0.5 g salt.", "Add a pinch of salt."),
    ("Add 3 g salt.", "Add half a teaspoon of salt."),
    ("Add 4 g salt.", "Add half a teaspoon of salt."),  # as near to a whole one: the cook can add some
    ("Add 5 g salt.", "Add 1 teaspoon of salt."),
    ("Drizzle with 20 g honey and 40 g maple syrup.", "Drizzle with 1 tablespoon of honey and 2 tablespoons of maple syrup."),
    ("Drizzle with 5 ml olive oil, then serve.", "Drizzle with 1 teaspoon of olive oil, then serve."),
    ("Stir in the remaining 1 g salt.", "Stir in the remaining 2 pinches of salt."),
    ("Season with the remaining 2 g salt.", "Season with the remaining quarter teaspoon of salt."),
    ("Fry 10 g minced garlic and 5 g garlic clove.", "Fry 2 minced garlic cloves and 1 garlic clove."),
    ("Mince 5 g garlic (1 garlic clove).", "Mince 1 garlic clove."),
    ("Whisk in 10 g sugar and 10 g baking powder.", "Whisk in 2.5 teaspoons of sugar and 2.5 teaspoons of baking powder."),
    ("Add 10 g cornstarch and 5 g ground cumin.", "Add 1.5 tablespoons of cornstarch and 2.5 teaspoons of ground cumin."),
    ("Stir in 5 g vanilla extract and 1 g thyme.", "Stir in 1 teaspoon of vanilla extract and 1 teaspoon of thyme."),
    ("Grate 10 g fresh ginger and add the remaining 5 g ginger.",
     "Grate a 2 cm piece of fresh ginger and add the remaining 1 cm piece of ginger."),
    ("Tear 10 g fresh basil leaves over the top.", "Tear a handful of fresh basil leaves over the top."),
    ("Stir in the remaining 15 g chopped parsley.", "Stir in the remaining handful of chopped parsley."),
    ("Add 5 g fresh thyme and 1 g thyme.", "Add 2.5 teaspoons of fresh thyme and 1 teaspoon of thyme."),
    ("Chop 5 g of fresh chives.", "Chop 1 tablespoon of fresh chives."),
    ("Whisk in 10 g Dijon mustard and 2 g cumin powder.", "Whisk in 2 teaspoons of Dijon mustard and 1 teaspoon of cumin powder."),
    ("Dust 2 g cinnamon lightly over the apple.", "Dust 1 teaspoon of cinnamon lightly over the apple."),
    ("Steep 4 g black tea leaves for 5 minutes.", "Steep 2 teaspoons of black tea leaves for 5 minutes."),
    ("Add 4 g ground ginger.", "Add 2 teaspoons of ground ginger."),
    ("Whisk in 12 g sugar and 8 g cocoa powder.", "Whisk in 1 tablespoon of sugar and 1 tablespoon of cocoa powder."),
])
def test_english_steps(written: str, read: str) -> None:
    assert english_spoons(written) == read


@pytest.mark.parametrize("step", [
    "Add 40 g butter beans.", "Slice 40 g red pepper.", "Add 40 g butter lettuce leaves.", "Add 10 g basil.", "Pour water over 4 g black tea bag.", "Add 2 g dried chives.", "Add 10 g mint chocolate.", "Add 30 g fresh mint.",
    "Add 60 g butter.", "Add 2 tbsp olive oil.", "Pour in 200 ml milk.", "Toast 40 g salted peanuts.",
    "Pour in 10 g ginger ale.", "Add 7 g dried yeast.", "Add 5 to 10 g of salt.", "Add 10–15 g oil.", "Add 5 – 10 g salt.", "Mince 5 or 10 g garlic.",
])
def test_english_steps_left_as_written(step: str) -> None:
    assert english_spoons(step) == step


def test_an_english_recipe_with_a_czech_food_is_english() -> None:
    meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[],
                       steps=["Season the 300 g kuřecích prsou with 2 g salt.", "Fry until golden."])
    tidy_wording([meal])
    assert meal.steps[0] == "Season the 300 g kuřecích prsou with a quarter teaspoon of salt."


def test_a_short_czech_recipe_is_known_by_its_verb() -> None:
    meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[],
                       steps=["Nakrájejte 160 g chleba.", "Mažte 30 g másla na chleba."])
    tidy_wording([meal])
    assert meal.steps[1] == "Namažte 2 lžíce másla na chleba."


@pytest.mark.parametrize("steps", [
    ["Na panvici rozpusťte 30 g masla.", "Nalejte vodu, pridajte 2 g soli a 120 g vajec."],  # Slovak
    ["Smelt 30 g butter i en panne.", "Tilsett 2 g salt og 100 g egg."],  # Norwegian
])
def test_another_language_keeps_its_words(steps: list[str]) -> None:
    meal = PlannedMeal(name="-", meal_type=MealType.HOT_DINNER, ingredients=[], steps=list(steps))
    tidy_wording([meal])
    assert meal.steps == steps
