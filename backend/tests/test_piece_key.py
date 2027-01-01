"""Food that is counted: the key the app shows pieces by, from our table and not from the model."""
import pytest

from app.core.food_key import food_key
from app.core.piece_key import _PIECES, piece_key
from app.models.plan_models import IngredientAmount


@pytest.mark.parametrize(("name", "name_en", "key"), [
    ("cibule", "onion", "onion"), ("cibule", None, "onion"), ("Cibule", None, "onion"), ("yellow onion", None, "onion"),
    ("červená cibule", "red onion", "red onion"), ("brambory", None, "potato"), ("Kartoffel", "potato", "potato"),
    ("paradajka", "tomatoes", "tomato"), ("vejce", None, "egg"), ("vajíčka", None, "egg"), ("zucchini", None, "courgette"),
    ("paprika", "bell pepper", "bell pepper"), ("garlic", None, "garlic clove"), ("česnek", "garlic", "garlic clove"),
    ("kuřecí prsa", None, "chicken breast"), ("flour tortilla", None, "tortilla"),
])
def test_a_food_we_know_is_counted_in_any_language(name: str, name_en: str | None, key: str) -> None:
    assert piece_key(name, name_en) == key


@pytest.mark.parametrize(("name", "name_en"), [
    ("lemon juice", None), ("citronová šťáva", "lemon juice"), ("nakládaná okurka", "pickled cucumber"), ("sladké brambory", "x"),
    ("mletá paprika", "ground paprika"), ("paprika", None), ("sušený česnek", "garlic powder"), ("sušená cibule", "dried onion"),
    ("rajčatový protlak", "tomato paste"), ("loupaná rajčata v konzervě", "canned tomatoes"), ("bramborová kaše", "mashed potatoes"),
    ("jablečný džus", "apple juice"), ("jablečný ocet", "apple cider vinegar"), ("vaječné žloutky", "egg yolks"),
    ("kuřecí vývar", "chicken stock"), ("mleté kuřecí maso", "ground chicken"), ("pomerančová kůra", "orange zest"),
    ("bramborový škrob", "potato starch"), ("banánový chléb", "banana bread"), ("sušené houby", "dried mushrooms"),
    ("mini papriky", None), ("baby karotka", "carrot"), ("miniokurky", None), ("lime wedges", None), ("kuřecí medailonky", "chicken breast"),
    ("slanina", "bacon"), ("chléb", "bread"), ("olivový olej", "olive oil"), ("mouka", "flour"), ("", None),
])
def test_what_is_made_of_it_or_weighed_is_not(name: str, name_en: str | None) -> None:
    assert piece_key(name, name_en) in {None, "sweet potato" if name_en == "x" else None}


def test_no_name_means_two_foods() -> None:
    seen: dict[str, str] = {}
    for piece, names in _PIECES.items():
        for name in (piece, *names):
            assert seen.setdefault(food_key(name), piece) == piece, name


def test_our_table_comes_before_the_model() -> None:
    def key(name: str, said: str | None, name_en: str | None = None) -> str | None:
        return IngredientAmount(name=name, quantity_grams=100, canonical_name=said, name_en=name_en).canonical_name

    assert key("cibule", None, "onion") == key("cibule", "cibule", "onion") == "onion"
    assert key("red onion", "onion") == "red onion"
    # Not in the table: what the model says stands, also when that is nothing.
    assert key("toastový chléb", "bread slice", "toast bread") == "bread slice"
    assert key("mouka", None, "flour") is None
