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


_IS_TINNED: Final = re.compile(r"konzerv|plechov|steril|nálev|\b(?:canned|tinned|tins?|cans?|brine)\b")
# Never sold any other way, so nobody says "tinned".
_ALWAYS_TINNED: Final = re.compile(
    r"kokosov\w+ mlé[kc]|\bcoconut milk\b|(?:loupan|drcen)\w+ rajč|\b(?:peeled|crushed) tomato"
    r"|tuňák.*(?:olej|šťáv|vod)|\btuna in .*(?:oil|water)\b|fazol.*(?:omáč|tomat)|\bbaked beans\b"
)
# Not a tin of the food itself: another product made of it, in a size of its own.
_OTHER: Final = re.compile(r"suš|protlak|pyré|passat|polévk|\b(?:dried|paste|puree|soup|frozen)\b|mražen")
_IN_SAUCE: Final = re.compile(r"omáč|tomat|\b(?:sauce|baked beans)\b")

_WHOLE: Final = Tin(grams=400, total_grams=400)
_KINDS: Final = (
    (re.compile(r"tuňák|\btuna\b"), Tin(grams=140, total_grams=185)),
    (re.compile(r"kukuři|\b(?:sweet)?corn\b"), Tin(grams=285, total_grams=330)),
    (re.compile(r"hráš|hrách|\bpeas?\b"), Tin(grams=265, total_grams=400)),
    (
        re.compile(r"fazol|cizrn|čočk|luštěnin|\b(?:beans?|butterbeans?|chickpeas?|garbanzos?|lentils?|pulses)\b"),
        Tin(grams=240, total_grams=400),
    ),
    (re.compile(r"rajč|\btomato(?:es)?\b|kokosov|\bcoconut milk\b"), _WHOLE),
)


@lru_cache(maxsize=4096)
def _tin(name: str) -> Tin | None:
    text = " ".join(name.lower().split())
    if _OTHER.search(text) or not (_IS_TINNED.search(text) or _ALWAYS_TINNED.search(text)):
        return None
    tin = next((tin for food, tin in _KINDS if food.search(text)), None)
    # Beans in tomato sauce are eaten with it.
    return _WHOLE if tin and tin.drained and _IN_SAUCE.search(text) else tin


def tin_of(name: str, name_en: str | None = None) -> Tin | None:
    """The usual tin of the food called ``name`` (or, in a language the words
    here do not cover, ``name_en``). None: not a tinned food, or not one with a
    usual size."""
    return _tin(name) or (_tin(name_en) if name_en else None)


def bought_tins(name: str, name_en: str | None, grams: float, count: int | None) -> tuple[int, float] | None:
    """How many tins ``grams`` on a receipt are, and what the cook gets out of
    one. ``count`` is how many the receipt says, None when it does not. None:
    not tins, or not a weight that says how many."""
    tin = tin_of(name, name_en)
    if tin is None or not 0 < grams < 100_000:  # also refuses NaN and infinity
        return None
    n = count or max(1, round(grams / tin.total_grams))
    each = grams / n
    # Nearer to the whole tin than to what is left of it: the liquid is in it.
    if tin.drained and each >= tin.grams + 0.4 * (tin.total_grams - tin.grams):
        # A much bigger tin loses as large a share of it.
        usual = each <= 1.1 * tin.total_grams
        return n, tin.grams if usual else round(each * tin.grams / tin.total_grams, -1)
    # A size of its own, or the drained weight already.
    return (n, each) if count or abs(each - tin.grams) <= 0.2 * tin.grams else None
