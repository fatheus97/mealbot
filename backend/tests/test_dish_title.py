"""A title names only what is in the dish (app/services/dish_title.py)."""
import pytest

from app.core.meal_types import MealType
from app.models.plan_models import IngredientAmount, PlannedMeal
from app.services.dish_title import honest_title, title_as_cooked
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


@pytest.mark.parametrize(("title", "said", "read"), [
    ("Pečené kuřecí prso s rýží", "Na pánvi opékejte kuřecí prso 12 minut.", "Opečené kuřecí prso s rýží"),
    ("Salát s pečeným kuřecím masem", "Kuřecí prsa opékejte 8 minut.", "Salát s opečeným kuřecím masem"),
    ("Grilled Chicken and Quinoa Salad", "Heat the oil in a skillet and cook the chicken breast for 8 minutes.", "Pan-Fried Chicken and Quinoa Salad"),
    ("Roasted chicken breast with rice", "Sear the chicken in a pan.", "Pan-fried chicken breast with rice"),
    ("Salad with roasted broccoli", "Heat the oil and sauté the broccoli.", "Salad with pan-fried broccoli"),
    ("Roasted chickpeas with rice", "Mix the drained chickpeas with the rice.", "Chickpeas with rice"),
    ("Quinoa Salad with Roasted Chickpeas", "Combine the quinoa and the drained chickpeas.", "Quinoa Salad with Chickpeas"),
])
def test_a_title_says_how_it_is_cooked(title: str, said: str, read: str) -> None:
    assert title_as_cooked(title, [said]) == read
    assert title_as_cooked(read, [said]) == read


@pytest.mark.parametrize(("title", "said"), [
    ("Pečené kuřecí prso", "Kuřecí prso opečte na pánvi a dejte do trouby."), ("Pečené kuře", "Kuře pečte 60 minut."),
    ("Hovězí pečeně se smetanou", "Hovězí maso opékejte 5 minut a duste."), ("Chléb s pečenými párky", "Párky opékejte 5 minut."),
    ("Pečené brambory s kuřetem", "Kuřecí prsa opékejte 8 minut."),  # of the potatoes the steps say nothing
    ("Grilled chicken salad", "Grill the chicken in a grill pan."), ("Roast beef sandwich", "Spread butter on the bread."),
    ("Roast beef sandwich", "roast beef. Fry the onion in a pan and add the beef."), ("Pan-roasted duck breast", "Cook the duck in a skillet."),
    ("Roasted turkey breast sandwich", "turkey breast. Put the turkey on the bread."), ("Salad with roasted chickpeas", "Fry the chickpeas until crisp."),
    ("Salad with roasted chickpeas", "Bake the chickpeas at 200 degrees."), ("Grilled Cheese and Chicken Sandwich", "Fry the chicken in a skillet."),
    ("Grilled cheese", "Cook the sandwich in a pan."), ("", ""),
])
def test_every_other_way_of_cooking_stays(title: str, said: str) -> None:
    assert title_as_cooked(title, [said]) == title


def test_a_generated_recipe_gets_it() -> None:
    meal = PlannedMeal(
        name="Omeleta s párky a zelenou cibulkou", meal_type=MealType.BREAKFAST,
        ingredients=[IngredientAmount(name="párky", quantity_grams=200), IngredientAmount(name="vejce", quantity_grams=240)],
        steps=["Párky nakrájejte na kolečka.", "Přilijte vejce a smažte 5 minut."],
    )
    tidy_wording([meal])
    assert meal.name == "Omeleta s párky"
