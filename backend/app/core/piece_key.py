"""Which foods are counted, by name: "3 pcs" of onion instead of 330 g.

The app shows pieces by an English key (``canonical_name``) and looks the weight
of one up under it (frontend/src/utils/pieces.ts). The model gives that key
along with the recipe and leaves it out, or writes it its own way, for about one
countable food in ten. One meal of a week is enough: the shopping list then adds
up grams for a food that the recipe beside it counts. So the names we know are
looked up here first, and what the model said stands only for the others.

Names are matched as foods (``food_key``), so plurals, word order and the Czech
twin of an English name come along by themselves. Listed are the ones that are
another food there ("brambory" are ripe potatoes, "potato" any).
"""

import re
from functools import lru_cache
from typing import Final

from app.core.food_key import food_key

#: Each key of PIECE_WEIGHTS_G that one name means without a doubt, and its other
#: names. Not here: bacon, bread and sausages, which are bought by weight or by the
#: pack as often as by the piece, so only the recipe knows.
_PIECES: Final[dict[str, tuple[str, ...]]] = {
    "egg": ("vejce", "vajíčko", "large egg", "slepičí vejce"),
    "onion": ("cibule", "yellow onion", "white onion", "brown onion", "žlutá cibule", "bílá cibule"),
    "red onion": ("červená cibule",),
    "shallot": ("šalotka",),
    "garlic clove": ("garlic", "česnek", "stroužek česneku"),
    "spring onion": ("jarní cibulka", "scallion", "green onion", "lahůdková cibulka"),
    "leek": ("pórek",),
    "lemon": ("citron",),
    "lime": ("limetka",),
    "orange": ("pomeranč",),
    "apple": ("jablko",),
    "banana": ("banán",),
    "pear": ("hruška",),
    "avocado": ("avokádo",),
    "kiwi": (),
    "peach": ("broskev",),
    "potato": ("brambory", "russet potato", "waxy potato", "floury potato"),
    "sweet potato": ("batát", "sladké brambory"),
    "carrot": ("mrkev",),
    "tomato": ("rajče", "roma tomato", "plum tomato", "vine tomato"),
    "cherry tomato": ("cherry rajče", "cherry rajčátka", "třešňová rajčata"),
    "bell pepper": (
        "paprika červená", "červená paprika", "žlutá paprika", "zelená paprika", "barevná paprika", "čerstvá paprika",
        "red bell pepper", "yellow bell pepper", "green bell pepper", "orange bell pepper",
    ),
    "chilli": ("chilli paprička", "red chilli", "chili pepper"),
    "cucumber": ("okurka", "salátová okurka", "english cucumber"),
    "courgette": ("cuketa",),
    "aubergine": ("lilek",),
    "mushroom": ("žampiony", "button mushroom", "white mushroom"),
    "corn cob": ("kukuřičný klas", "corn on the cob"),
    "chicken breast": ("kuřecí prsa", "kuřecí prso", "boneless chicken breast"),
    "chicken thigh": ("kuřecí stehno", "boneless chicken thigh"),
    "tortilla": ("flour tortilla", "pšeničná tortilla", "whole wheat tortilla", "celozrnná tortilla"),
    "burger bun": ("hamburger bun", "hamburgerová houska"),
    "bagel": (),
}

#: The same food in another size: 200 g of baby carrots is not three of them.
_OTHER_SIZE: Final = re.compile(r"\b(?:mini|baby|snack|medailon|minutkov|sticks?\b|wedges?\b)", re.IGNORECASE)


@lru_cache(maxsize=1)
def _by_food() -> dict[str, str]:
    return {food_key(name): piece for piece, names in _PIECES.items() for name in (piece, *names)}


def piece_key(name: str, name_en: str | None = None) -> str | None:
    """The key of a food that is counted, or None for one that is not or that we do not know."""
    if _OTHER_SIZE.search(f"{name} {name_en or ''}"):
        return None
    pieces = _by_food()
    return pieces.get(food_key(name)) or (pieces.get(food_key(name_en)) if name_en else None)
