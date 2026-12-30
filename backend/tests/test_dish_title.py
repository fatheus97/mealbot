"""A title names only what is in the dish (app/services/dish_title.py)."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.dish_title import honest_title
from app.services.recipe_wording import tidy_wording


@pytest.mark.parametrize(("title", "foods", "honest"), [
    ("Omeleta s párky a zelenou cibulkou", "párky, vejce, sůl", "Omeleta s párky"),
    ("Párky s chlebem a hořčicí", "párky, hořčice", "Párky s hořčicí"),
    ("Bramborový guláš s párky", "brambory, cibule, sůl", "Bramborový guláš"),
    ("Rýže s dušenou mrkví a fazolemi", "rýže, mrkev", "Rýže s dušenou mrkví"),
    # "s" and "se" go by the word that follows.
    ("Vývar s nudlemi a zeleninou", "kuřecí prsa, mrkev", "Vývar se zeleninou"),
    ("Polévka se zázvorem, kmínem a rajčaty", "červená čočka, rajčata, kmín", "Polévka s kmínem a rajčaty"),
    ("Kuře s rýží i párky", "kuřecí prsa, rýže", "Kuře s rýží"),
    ("Chléb s vejcem, šunkou, rajčaty a okurkou", "chléb, vejce, rajče, okurka", "Chléb s vejcem, rajčaty a okurkou"),
])
def test_a_food_the_dish_lacks_leaves_the_title(title: str, foods: str, honest: str) -> None:
    assert honest_title(title, [foods]) == honest


@pytest.mark.parametrize(("title", "said"), [
    # The food is there, in another form or under a name that does for it.
    ("Bramboráky s česnekem", "brambory, česnek"), ("Kuře s mrkví", "kuřecí prsa, mrkev"),
    ("Polévka s pórkem", "brambory, pórek"), ("Salát s cuketou", "kuskus, cuketa"),
    ("Nudle s krevetami", "rýžové nudle, mražené krevety"), ("Vejce s chlebem", "vejce, celozrnný rohlík"),
    ("Omeleta s vajíčkem", "vejce"), ("Těstoviny se sýrem", "špagety, eidam 30 %"), ("Salát s pečivem", "rajčata, chléb"),
    # "Mušle" are mussels more often than the pasta, and "pasta" is a spread.
    ("Rizoto s mušlemi", "rýže, slávky"), ("Chléb s vaječnou pastou", "chléb, vejce, máslo"), ("Topinky s houbami", "chléb, hříbky"), ("Salát s ořechy", "makadamie"),
    ("Polévka s chlebem", "mrkev, dalamánek"),
    ("Kaše s kakaem", "ovesné vločky, kakao"), ("Salát s těstovinami", "rigatoni, rajčata"),
    ("Špagety s parmazánem", "špagety, parmigiano reggiano"), ("Krém s vejcem", "mléko, žloutky"), ("Losos s citronem", "losos, limetka"),
    # A step says where it comes from.
    ("Vývar s domácími nudlemi", "hovězí kosti, mouka, vejce. Těsto nakrájejte na nudle."),
    # What people make at home, and what the table does not know.
    ("Losos s bramborovou kaší", "losos, brambory, mléko"), ("Maso s knedlíkem", "vepřové maso, mouka, droždí"),
    ("Kuře s kari", "kuřecí prsa, kurkuma"), ("Rizoto se zeleninou", "rýže, mrkev"),
    # What belongs to what is not certain.
    ("Rýže s kuřetem na houbách", "rýže, kuřecí prsa"), ("Salát (s vejcem)", "rajčata"),
    ("Palačinky bez vajec", "mouka, mléko"), ("Omelette with ham", "eggs"), ("Polévka", "voda"), ("s", ""), ("", ""),
])
def test_every_other_title_stays(title: str, said: str) -> None:
    assert honest_title(title, [said]) == title


def test_a_generated_recipe_gets_it() -> None:
    meal = PlannedMeal(
        name="Omeleta s párky a zelenou cibulkou", meal_type=MealType.BREAKFAST,
        ingredients=[IngredientAmount(name="párky", quantity_grams=200), IngredientAmount(name="vejce", quantity_grams=240)],
        steps=["Párky nakrájejte na kolečka.", "Přilijte vejce a smažte 5 minut."],
    )
    tidy_wording([meal])
    assert meal.name == "Omeleta s párky"
