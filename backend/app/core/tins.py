"""Tinned food: which names are a tin, and how much of it a tin gives.

A label states two weights, all of it and what is left once the liquid is
poured off, and shops print either on a receipt. "400 g" of beans is one tin or
nearly two, depending on which. Mealbot means one of them everywhere: what the
cook uses. That is the drained weight of food in brine, oil or water, and all
of the tin for tomatoes and coconut milk.

The sizes are the usual ones on the labels of tins sold in Czech shops
(read 2026-12-27): beans and chickpeas 240 g drained of 400 to 420 g, peas 265 g of
400 g, sweetcorn 285 g of 330 g, tuna 140 g of 185 to 195 g, tomatoes 400 g,
coconut milk 400 ml. Steamed beans come as 250 g of 310 g.
"""

import re
from functools import lru_cache
from typing import Final

from pydantic import BaseModel


class Tin(BaseModel, frozen=True):
    """One ordinary tin of a food."""
    grams: float  # what the cook gets out of it
    total_grams: float  # with its liquid: more than ``grams`` only when that is poured off

    @property
    def drained(self) -> bool:
        return self.grams < self.total_grams

    def says_drained(self, piece_grams: float) -> bool:
        """Whether tins of ``piece_grams`` each may be called drained. Not when
        that is the weight of the whole tin: somebody typed what the label says."""
        return self.drained and abs(piece_grams - self.total_grams) > 0.1 * self.total_grams


_IS_TINNED: Final = re.compile(r"konzerv|plechov|steril|nálev|\b(?:canned|tinned|tins?|cans?|brine)\b")
# Never sold any other way, so nobody says "tinned".
_ALWAYS_TINNED: Final = re.compile(
    r"kokosov\w+ mlé[kc]|\bcoconut milk\b|\b(?:loupan|drcen)\w+ rajč|\b(?:peeled|crushed) tomato"
    r"|tuňák.*(?:olej|šťáv|vod)|\btuna in .*(?:oil|water)\b|fazol.*(?:omáč|tomat)|\bbaked beans\b"
)
# Not a tin of the food itself: another product made of it, in a size of its own.
# A dish with meat in it is one too, and is eaten with all that is in the tin.
_OTHER: Final = re.compile(
    r"suš|mražen|prášk|práš[eo]k|protlak|pyré|passat|polévk|jogurt|zmrzlin|nápoj|klobás|párk|guláš|con carne"
    r"|sardin|makrel|\boliv[ay]\b|mouk|škrob|sirup|tortill|hummus|kondenz|plněn|nálev z"
    r"|\b(?:dried|frozen|powder(?:ed)?|paste|pur[ée]e|soup|yogh?urt|ice cream|drink|sausages?|refried|mackerel|olives"
    r"|flour|starch|syrup|condensed|stuffed|coffee|dip|chill?i|aquafaba|chickpea water)\b"
)
_IN_SAUCE: Final = re.compile(r"omáč|tomat|\b(?:sauce|baked beans)\b")

_WHOLE: Final = Tin(grams=400, total_grams=400)
_BEANS: Final = Tin(grams=240, total_grams=400)
_KINDS: Final = (
    (re.compile(r"tuňák|\btuna\b"), Tin(grams=140, total_grams=185)),
    (re.compile(r"kukuři|\b(?:sweet)?corn\b"), Tin(grams=285, total_grams=330)),
    (re.compile(r"hráš|hrách|\bpeas?\b"), Tin(grams=265, total_grams=400)),
    (
        re.compile(r"fazol|cizrn|čočk|luštěnin|\b(?:beans?|butterbeans?|chickpeas?|garbanzos?|lentils?|pulses)\b"),
        _BEANS,
    ),
    (re.compile(r"rajč|\btomato(?:es)?\b|kokosov|\bcoconut milk\b"), _WHOLE),
)


@lru_cache(maxsize=4096)
def _tin(name: str) -> Tin | None:
    text = _folded(name)
    if _OTHER.search(text) or not (_IS_TINNED.search(text) or _ALWAYS_TINNED.search(text)):
        return None
    tin = next((tin for food, tin in _KINDS if food.search(text)), None)
    if tin and tin.drained and _IN_SAUCE.search(text):
        # Eaten with the sauce. Of these only beans come in one usual size.
        return _WHOLE if tin is _BEANS else None
    return tin


def _folded(name: str) -> str:
    return " ".join(name.lower().split())


def tin_of(name: str, name_en: str | None = None) -> Tin | None:
    """The usual tin of the food called ``name`` (or, in a language the words
    here do not cover, ``name_en``). None: not a tinned food, or not one with a
    usual size."""
    if tin := _tin(name):
        return tin
    # Not when the name itself says it is something else ("sušené kokosové mléko").
    return _tin(name_en) if name_en and not _OTHER.search(_folded(name)) else None


def _how_many(grams: float, tin: Tin) -> int:
    """Tins in a weight with no count. 480 g is two tins of 240 g drained, not
    one and a bit of 400 g; 800 g is two whole ones."""
    whole, drained = grams / tin.total_grams, grams / tin.grams
    exact = abs(drained - round(drained)) <= 0.02 < abs(whole - round(whole))
    return max(1, round(drained if exact else whole))


def bought_tins(name: str, name_en: str | None, grams: float, count: int | None) -> tuple[int, float] | None:
    """How many tins ``grams`` on a receipt are, and what the cook gets out of
    one. ``count`` is how many the receipt says, None when it does not. None:
    not tins, or not a weight that says how many."""
    tin = tin_of(name, name_en)
    if tin is None or not 0 < grams < 100_000:  # also refuses NaN and infinity
        return None
    n = count or _how_many(grams, tin)
    each = grams / n
    # Nearer to the whole tin than to what is left of it: the liquid is in it.
    if tin.drained and each >= tin.grams + 0.4 * (tin.total_grams - tin.grams):
        # A much bigger tin loses as large a share of it.
        usual = each <= 1.1 * tin.total_grams
        return n, tin.grams if usual else round(each * tin.grams / tin.total_grams, -1)
    # A size of its own, or the drained weight already.
    return (n, each) if count or abs(each - tin.grams) <= 0.2 * tin.grams else None
