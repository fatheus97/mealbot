"""Deterministic post-generation allergen screen (slice 4).

The load-bearing safety piece of the dietary differentiator. The prompt (slice 3)
*asks* the LLM to exclude declared allergens; this screen is the deterministic
GUARANTEE behind the "screened against the EU-14" claim: it scans every generated
ingredient name against the declared allergens' term sets
(``DietaryContext.allergen_terms()`` — base name + curated derivatives) and, on a
hit, the caller regenerates. It is a belt to the prompt's suspenders.

**Fail direction — over-flag, never under-flag.** A false positive (flagging a
safe ingredient) costs a wasted regeneration; a false negative (missing a real
allergen) serves an allergen to someone who declared an allergy — the exact
liability this exists to prevent. So the matcher errs toward flagging, and the
generation loop fails CLOSED (no clean plan → no plan) rather than open.

**Precision matching** (or a dairy-free plan loops forever on "coconut milk"):
  1. whole word, tolerating simple English plurals — regular/-es (mussel→mussels)
     AND -y→-ies (anchovy→anchovies); missing a plural is the UNSAFE direction;
  2. ``-free`` negation — ``gluten`` in "gluten-free flour" is not a hit;
  3. plant/free qualifiers — "vegan …" / "plant-based …" has no animal allergen,
     "dairy-free …" no milk, "egg-free …" no egg;
  4. per-allergen safe compounds, applied SPAN-AWARE — "coconut milk" explains
     the "milk" occurrence inside it, but a second, standalone "milk"/"cream" in
     the same name is still flagged.

**Sulphites are excluded** from this deterministic reject→regenerate screen
(``docs/dietary-reference.md`` Part 4): declarability is an *as-consumed* SO₂
threshold the app cannot compute, so they are handled by conservative
prompt-level avoidance only, never a hard reject.

⚠️ NOT a guarantee of safety, and not medical advice. The term lists are curated
best-effort (``docs/dietary-reference.md`` Part 1, ✍️ marked) — the screen checks
the recipe *text*, not the food on the plate; an opaque ingredient name that
doesn't spell out its allergen still slips. Marketing must stay "screened against
…", never "safe for your allergy" (Part 4).
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from functools import cache, lru_cache

from app.core.allergen_terms_cs import (
    CZECH_CLEARED,
    CZECH_SAFE,
    CZECH_TERMS,
    CZECH_WITHOUT,
)
from app.core.bought_ready import (
    NOT_THE_FOOD,
    NOT_THE_FOOD_CS,
    READY_TERMS,
    READY_TERMS_CS,
)
from app.core.dietary import Allergen
from app.core.dietary_reference import ALLERGEN_INFO, FREE_FROM_PRODUCTS, resolve_dietary_context
from app.core.error_copy import ERROR_COPY
from app.core.i18n import Locale, locale_for_language, render
from app.core.shelf_names import shelf_name
from app.models.plan_models import AllergenWarning, CookbookItem, IngredientAmount, PlannedMeal

#: Czech names for the refusal below; the English ones are ALLERGEN_INFO labels.
_LABELS_CS: dict[Allergen, str] = {
    Allergen.CEREALS_WITH_GLUTEN: "lepek (obiloviny)",
    Allergen.CRUSTACEANS: "korýši",
    Allergen.EGGS: "vejce",
    Allergen.FISH: "ryby",
    Allergen.PEANUTS: "arašídy",
    Allergen.SOYBEANS: "sója",
    Allergen.MILK: "mléko",
    Allergen.TREE_NUTS: "skořápkové plody",
    Allergen.CELERY: "celer",
    Allergen.MUSTARD: "hořčice",
    Allergen.SESAME: "sezam",
    Allergen.SULPHITES: "siřičitany",
    Allergen.LUPIN: "vlčí bob",
    Allergen.MOLLUSCS: "měkkýši",
}


@dataclass(frozen=True)
class AllergenViolation:
    """One generated ingredient — or cooking step — that matched a declared
    allergen's term set."""

    meal_name: str
    ingredient: str
    allergen: Allergen
    matched_term: str
    #: Where the match came from. Defaults to "ingredient" so the many existing
    #: positional constructions keep working; a step hit sets "step" and puts the
    #: offending step text in `ingredient`, which is otherwise misnamed for it.
    source: str = "ingredient"


class ScreenError(Exception):
    """Base for every fail-closed safety screen.

    Exists so the API layer can catch ONE type. The three generation entry
    points each map a screen failure to a 422 with `err.user_detail()`; without a
    shared base, adding the infant screen would have meant either a second
    `except` at every call site (easy to miss one — and a missed one is a 500
    instead of a friendly refusal) or making InfantScreenError a subclass of
    AllergenScreenError, which would inherit `offending_allergens()` and its
    `Allergen`-typed return for violations that have no allergen at all.
    """

    def user_detail(self, locale: Locale) -> str:
        """Friendly, honest message for the HTTP boundary, in the reader's
        language. Rendered by the route (``resolve_locale``), not by
        ``LocalizedHTTPException``: the names filled in differ per language."""
        raise NotImplementedError


def hit_counts(matched_terms: Sequence[str]) -> str:
    """Screen hits for the log: how many, never which. A food and the allergy it
    was refused for are health data.

    The unreadable ones (no English name, ``UNSCREENABLE_TERM``) are counted
    apart: they are the only sign in production that the model stopped
    supplying those names.
    """
    return f"{len(matched_terms)} hit(s), {matched_terms.count(UNSCREENABLE_TERM)} unreadable"


class AllergenScreenError(ScreenError):
    """Raised when generation cannot produce a plan free of the declared
    allergens after the bounded retries — fail CLOSED. Carries the last round's
    violations for a user-facing message; its own text goes to the log and only
    counts them (``hit_counts``)."""

    def __init__(self, violations: Sequence[AllergenViolation]) -> None:
        self.violations = list(violations)
        counts = hit_counts([v.matched_term for v in violations])
        super().__init__(f"could not generate a plan free of declared allergens: {counts}")

    def offending_allergens(self) -> list[Allergen]:
        """The DISTINCT allergens actually DETECTED in the final rejected
        attempt, in first-seen order — so a user-facing message can name them
        (the raw ``violations`` list repeats an allergen once per ingredient).

        Excludes UNSCREENABLE violations. Those carry an ARBITRARY declared
        allergen (the screen tags them with ``screenable[0]``) purely so the
        reject→regenerate path can carry them; nothing was actually detected.
        Counting them would name an allergen that was never found — and on a
        MIXED round (one real hit plus one unverifiable ingredient) that is
        exactly what happened: the message listed both, so a user told to
        "remove an allergen" could remove the one that was never ruled out,
        permanently disabling the only deterministic check for it.
        """
        ordered: dict[Allergen, None] = {}
        for v in self.violations:
            if v.matched_term == UNSCREENABLE_TERM:
                continue
            ordered.setdefault(v.allergen, None)
        return list(ordered)

    def user_detail(self, locale: Locale) -> str:
        """A friendly, honest fail-closed message for the HTTP boundary. Names
        the allergen(s) generation could not avoid and steers toward relaxing a
        restriction — retrying the SAME restrictive request is unlikely to help,
        so the generic "generation failed, try again" would mislead.

        Phrased as "avoids", deliberately NOT "free of/from" — a "free-from"
        claim is a guarantee the liability rule forbids
        (``docs/dietary-reference.md`` Part 4) — and it never implies the plan
        we withheld was itself unsafe (it was withheld precisely because it
        wasn't clean)."""
        # Nothing was DETECTED — every violation was an unverifiable ingredient.
        # Naming the arbitrary allergen they carry would tell the user to remove
        # an allergen that was never found, and following that advice walks them
        # down to zero declared allergens, at which point the screen is skipped
        # entirely and the request "succeeds". Worst possible advice to give
        # someone with an allergy, so this case gets its own message.
        detected = self.offending_allergens()
        if self.violations and not detected:
            return ERROR_COPY[locale]["screen_allergen_unchecked"]
        if locale == "cs":
            named = ", ".join(_LABELS_CS[a] for a in detected) or "vybrané alergeny"
        else:
            named = (
                ", ".join(ALLERGEN_INFO[a].label for a in detected)
                or "your selected allergens"
            )
        return render(ERROR_COPY[locale]["screen_allergen_found"], allergens=named)


# Animal-derived allergens — a "vegan"/"plant-based" qualifier rules them out.
_ANIMAL_ALLERGENS = frozenset({
    Allergen.MILK, Allergen.EGGS, Allergen.FISH,
    Allergen.CRUSTACEANS, Allergen.MOLLUSCS,
})

# "<qualifier> X" makes X safe for the mapped allergen(s): a vegan/plant-based
# item carries no animal allergen; a dairy-free item no milk; an egg-free item
# no egg. This generalises the many "vegan cheese" / "vegan mayonnaise" cases so
# they don't each need a safe-compound entry. (Only "vegan"/"plant-based" — NOT
# "vegetarian", which permits dairy and eggs.)
_FREE_QUALIFIERS: dict[str, frozenset[Allergen]] = {
    "vegan": _ANIMAL_ALLERGENS,
    "plant-based": _ANIMAL_ALLERGENS,
    "plant based": _ANIMAL_ALLERGENS,
    "dairy-free": frozenset({Allergen.MILK}),
    "dairy free": frozenset({Allergen.MILK}),
    "egg-free": frozenset({Allergen.EGGS}),
    "egg free": frozenset({Allergen.EGGS}),
    "eggless": frozenset({Allergen.EGGS}),
    # Needed now that "bread"/"flour"/"pasta" are gluten terms: the plain
    # ``-free`` negation only cancels the exact matched word, so "gluten-free
    # bread" would otherwise trip on "bread".
    "gluten-free": frozenset({Allergen.CEREALS_WITH_GLUTEN}),
    "gluten free": frozenset({Allergen.CEREALS_WITH_GLUTEN}),
    "wheat-free": frozenset({Allergen.CEREALS_WITH_GLUTEN}),
    "wheat free": frozenset({Allergen.CEREALS_WITH_GLUTEN}),
}

# Ingredient names that CONTAIN a declared allergen's term but are NOT that
# allergen — the well-known plant-based / mineral / homonym false positives.
# Keyed PER ALLERGEN because a phrase safe for one (peanut butter → no dairy) is
# a real hit for another (peanut butter → PEANUTS). Applied span-aware: a
# compound suppresses only the term occurrence INSIDE it, never a standalone one.
_SAFE_COMPOUNDS: dict[Allergen, frozenset[str]] = {
    Allergen.MILK: frozenset({
        # plant milks
        "coconut milk", "almond milk", "oat milk", "soy milk", "soya milk",
        "rice milk", "cashew milk", "hemp milk", "hazelnut milk", "pea milk",
        "macadamia milk", "flax milk", "walnut milk",
        # "Plant-based" is a qualifier of its own. Missing on purpose: "non-dairy"
        # (such a creamer may hold casein, which is milk), and "plant cream" and
        # "plant cheese" (the English names of "rostlinná šlehačka" and "rostlinný
        # sýr", which often have milk protein).
        "plant milk", "plant butter", "plant yogurt", "plant yoghurt",
        # non-dairy creams
        "coconut cream", "cashew cream", "oat cream", "soy cream", "soya cream",
        "oat cooking cream", "soy cooking cream", "soya cooking cream", "coconut cooking cream",
        "coconut whipped cream",
        # non-dairy fats that contain "butter"
        "peanut butter", "almond butter", "cashew butter", "sunflower butter",
        "seed butter", "nut butter", "cocoa butter", "shea butter",
        "coconut butter", "apple butter",
        # legume / fruit / leaf homonyms
        "butter beans", "butter bean", "custard apple", "butter lettuce",
        # plant "cheese" / mineral
        "cashew cheese", "almond cheese", "coconut cheese", "nutritional yeast",
        "cream of tartar",
        # non-dairy yoghurts
        "coconut yoghurt", "coconut yogurt", "soy yoghurt", "soy yogurt",
        "oat yoghurt", "oat yogurt", "coconut kefir", "water kefir",
        # Not almond or cashew: a dairy yoghurt with nuts goes by that name too.
        "soya yoghurt", "soya yogurt",
    }),
    Allergen.MOLLUSCS: frozenset({
        # a fungus named after the shellfish it resembles — not a mollusc
        "oyster mushroom", "oyster mushrooms", "king oyster",
    }),
    Allergen.FISH: frozenset({
        # a deer, not a fish
        "roe deer",
        # made for fish, not of it
        "fish seasoning", "fish spice", "seasoning for fish", "spice for fish", "spices for fish",
    }),
    Allergen.TREE_NUTS: frozenset({
        # aquatic tuber / fungus — not nuts despite the name
        "water chestnut", "water chestnuts",
        "chestnut mushroom", "chestnut mushrooms",
    }),
    Allergen.CEREALS_WITH_GLUTEN: frozenset({
        # naturally gluten-free flours/starches (oats ARE a gluten cereal, so
        # "oat flour" is deliberately NOT here)
        "rice flour", "almond flour", "coconut flour", "chickpea flour",
        # made for pasta, not of it
        "pasta seasoning", "spaghetti seasoning", "pasta spice", "seasoning for pasta", "spices for pasta",
        "gram flour", "corn flour", "cornflour", "cornstarch", "corn starch",
        "tapioca flour", "tapioca starch", "potato flour", "potato starch",
        "buckwheat flour", "quinoa flour", "cassava flour", "plantain flour",
        "millet flour", "sorghum flour", "teff flour", "amaranth flour",
        "maize flour", "soy flour", "soya flour", "banana flour",
        "arrowroot flour", "arrowroot",
        # gluten-free pasta/noodles/bread/wraps
        "rice noodles", "glass noodles", "shirataki noodles", "kelp noodles",
        "rice pasta", "corn pasta", "chickpea pasta", "lentil pasta",
        "rice bread", "corn tortilla", "rice paper", "rice cracker",
        "rice cake", "rice cakes", "rice vermicelli", "rice noodle",
        "lettuce wrap", "ginger beer", "root beer",
        "corn cake", "corn wrap", "corn tortilla wrap", "potatoes for dumpling", "potatoes for gnocchi",
        # Not here, because some hold wheat flour: buckwheat (soba) and sweet
        # potato noodles, buckwheat and pea pasta, potato pancakes.
        "zucchini noodle", "courgette noodle", "konjac noodle", "mung bean noodle",
        "cassava tortilla", "almond flour tortilla",
        "spaghetti squash", "gold nugget potato", "nugget potato",
    }),
    # Not "egg substitute" or "egg replacer": the first is mostly egg white.
    Allergen.EGGS: frozenset({"custard apple", "flax egg", "chia egg"}),
}


#: Step words that mean a food the meal lists, which was screened by its own name:
#: "the drained noodles" of rice noodles, a batter of chickpea flour. Each with the
#: word a listed food must have ("" = none, a batter is always mixed from the list).
#: Of 3,793 recorded English meals with clean ingredients these refused about 170.
#: ✍️ Curated and short: "serve with bread" on a meal without bread is still a hit,
#: and so are flour, butter and milk, which a cook adds without listing them.
_MEANS_A_LISTED_FOOD: dict[Allergen, dict[str, str]] = {
    Allergen.CEREALS_WITH_GLUTEN: {
        "batter": "", "dough": "flour", "oatmeal": "oat",
        **{word: word for word in ("oat", "noodle", "pasta", "spaghetti", "tortilla", "bread")},
    },
    Allergen.MILK: {"curds": "egg"},  # scrambled eggs
}
#: The omelette, not the flatbread.
_SPANISH_TORTILLA = re.compile(
    r"\bspanish\b.*\btortilla\b(?! wrap)|\btortilla (?:espa[nñ]ola|de pata)|\bšpanělsk\w* .*\btortill", re.IGNORECASE
)
#: A step that names another kind than the listed one: "or with egg noodles".
_ANOTHER_KIND = re.compile(
    r"\b(?:(?:beer|tempura) batter|(?:egg|wheat|instant|ramen) noodle|(?:regular|normal|wheat) pasta|(?:crusty|pita|wheat) bread"
    r"|(?:store-bought|shop-bought|ready-made) (?:pizza )?dough|fresh curds)|\d ?(?:g|ml)\b[^.,;]*\bcurds\b",
    re.IGNORECASE,
)


def _step_terms(meal: PlannedMeal | CookbookItem, allergen: Allergen, terms: Sequence[str]) -> tuple[str, ...]:
    """``terms`` without the words that mean a food this meal lists."""
    means = _MEANS_A_LISTED_FOOD.get(allergen)
    if means is None:
        return tuple(terms)
    dish = meal.name.lower()
    listed = " | ".join([
        *(f"{i.name} | {i.name_en or ''}".lower() for i in meal.ingredients),
        # A "Rice Noodle Salad" lists rice vermicelli.
        *(dish[start:end] for start, end in _safe_spans(dish, _SAFE_COMPOUNDS[allergen])),
    ])
    return tuple(
        term for term in terms
        if not (term in means and (
            not means[term] or any(_term_pattern(word).search(listed) for word in (term, means[term]))
        ))
        and not (term == "tortilla" and _SPANISH_TORTILLA.search(meal.name))
    )


# Kept for good: with all 14 allergens there are more patterns than the 512 that
# ``re`` remembers, and it then built every one again for every ingredient, half a
# second per day of a plan with the server standing still. The terms are our own
# lists, so there is an end to them.
@cache
def _term_pattern(term: str) -> re.Pattern[str]:
    """Whole-word regex for `term`, tolerating a simple English plural:
    regular/-es (mussel→mussels) and consonant-y→-ies (anchovy→anchovies)."""
    esc = re.escape(term)
    if len(term) > 2 and term.endswith("y") and term[-2] not in "aeiou":
        stem = re.escape(term[:-1])
        return re.compile(rf"(?<!\w)(?:{esc}|{stem}ies)(?!\w)")
    return re.compile(rf"(?<!\w){esc}(?:e?s)?(?!\w)")


@cache
def _safe_pattern(compound: str) -> re.Pattern[str]:
    return re.compile(rf"(?<!\w){re.escape(compound)}(?:e?s)?(?!\w)")


def _safe_spans(lname: str, safe_compounds: frozenset[str]) -> list[tuple[int, int]]:
    """Character spans of every safe compound present in `lname`, matched on
    WORD BOUNDARIES — a raw substring search would let "oat milk" match inside
    "goat milk" and wrongly suppress the real dairy.

    Plural-tolerant on the same `(?:e?s)?` tail as `_term_pattern`. Without it
    the two halves disagreed: a TERM matched plurals but a safe COMPOUND did
    not, so "oat milks" and "almond butters" were flagged as MILK while their
    singulars were correctly suppressed. That is only a wasted regeneration for
    allergens — but the infant screen reuses this matcher, and there the same
    gap rejects "ground nuts", a food current guidance actively recommends
    introducing early. Write every safe compound SINGULAR.
    """
    spans: list[tuple[int, int]] = []
    for compound in safe_compounds:
        for m in _safe_pattern(compound).finditer(lname):
            spans.append(m.span())
    return spans


def _find_violation_term(
    ingredient: str, terms: Sequence[str], safe_compounds: frozenset[str],
) -> str | None:
    """Return the allergen term the ingredient matches, or None. Whole-word +
    plural-tolerant, with ``-free`` negation and span-aware safe-compound
    suppression (a match INSIDE a present safe compound doesn't count)."""
    lname = ingredient.lower()
    spans = _safe_spans(lname, safe_compounds)
    for term in terms:
        for m in _term_pattern(term).finditer(lname):
            # "<match>-free" / "<match> free" — an explicit negation, not a hit.
            if re.match(r"[- ]free(?!\w)", lname[m.end():]):
                continue
            # A safe compound present in the name explains THIS occurrence
            # (the "milk" inside "coconut milk") — suppress it, but keep looking:
            # a standalone occurrence elsewhere still counts.
            if any(s <= m.start() and m.end() <= e for s, e in spans):
                continue
            return term
    return None


# One name is asked about for each declared allergen in turn, so a few are enough.
@lru_cache(maxsize=256)
def _qualifier_suppressed(lname: str) -> frozenset[Allergen]:
    """Allergens ruled out by a plant/free qualifier in the ingredient name.

    Negation-aware: a NEGATED qualifier ("non-vegan cheese", "not vegan
    mayonnaise") must NOT suppress — that would pass a self-declared allergen.
    The leading ``(?<![\\w-])`` rejects "non-vegan" (hyphen), and a preceding
    "non"/"not" token is checked explicitly for the space form.
    """
    out: set[Allergen] = set()
    for qualifier, allergens in _FREE_QUALIFIERS.items():
        for m in re.finditer(rf"(?<![\w-]){re.escape(qualifier)}(?!\w)", lname):
            if re.search(r"\b(?:non|not)\W*$", lname[: m.start()]):
                continue
            out |= allergens
            break
    return frozenset(out)


#: Sentinel `matched_term` for an ingredient the screen could not read, because
#: the plan is in another language and the model supplied no English name. It is
#: NOT a detected allergen — it means "unverifiable", which fails closed exactly
#: like a real hit.
UNSCREENABLE_TERM = "<no english name>"


def is_english_language(language: str | None) -> bool:
    """True when generated ingredient names are already the English the term
    lists are written in.

    Unset counts as English: `language` defaults empty on older requests and the
    prompt falls back to English (`{{ language or "English" }}`), so treating
    blank as non-English would fail-close every legacy request instead.
    """
    # Strip BEFORE the emptiness test: a whitespace-only value is truthy, so
    # testing `not language` first would send "   " down the non-English branch
    # and fail-close a request that is really just unset.
    normalized = (language or "").strip().lower()
    if not normalized:
        return True
    return normalized in {"en", "eng", "english", "en-us", "en-gb"}


def screenable_names(
    ingredient: IngredientAmount, *, english: bool, include_localized: bool
) -> list[str] | None:
    """The names to screen for one ingredient, or None when it is UNSCREENABLE.

    Shared by both screens so the language rule cannot drift between them —
    getting it wrong here silently disables a whole safety check for every
    non-English user, which has already happened once (#341).

    `include_localized` is NOT cosmetic:

    * The ALLERGEN screen passes True. Screening the localized name as well
      catches loanwords ("mozzarella", "tofu") and an extra English match there
      can only over-flag, which is its safe direction.
    * The INFANT screen passes False. That rationale does not transfer: its deny
      list contains short, common tokens (`ham`, `msg`, `caper`, `nut`) that
      collide with ordinary words in other languages, and an infant over-flag
      is not free — it can reject a food guidance recommends. On a non-English
      plan `name_en` is required and absent means fail-closed, so the localized
      name adds nothing but collisions.
    """
    name_en = (ingredient.name_en or "").strip()
    if not english and not name_en:
        return None
    if english:
        return [ingredient.name]
    return ([ingredient.name] if include_localized else []) + [name_en]


#: What each letter of a Czech entry written without an accent stands for.
_CZECH_LETTERS = {
    letter: f"[{letter}{accented}]"
    for letter, accented in {
        "a": "áä", "c": "č", "d": "ď", "e": "éěèê", "i": "íî", "l": "ľĺ", "n": "ň",
        "o": "óôö", "r": "řŕ", "s": "š", "t": "ť", "u": "úůü", "y": "ý", "z": "ž",
    }.items()
}


def _czech_pattern(entry: str) -> re.Pattern[str]:
    """One `allergen_terms_cs` entry, matched at the start of a word."""
    letters = "".join(_CZECH_LETTERS.get(char, char) for char in entry)
    return re.compile(rf"(?<!\w)(?:{letters})")


def _czech_rules(allergen: Allergen, ready: bool = False) -> tuple[re.Pattern[str], list[re.Pattern[str]]]:
    """The allergen's Czech terms, and the phrases that hold one and are safe. ``ready``: of
    what a shop sells ready (core/bought_ready.py)."""
    terms = "|".join(READY_TERMS_CS[allergen] if ready else CZECH_TERMS[allergen])
    safe = list(NOT_THE_FOOD_CS if ready else CZECH_SAFE.get(allergen, ()))
    for adjectives, nouns in CZECH_CLEARED.get(allergen, ()):
        noun = rf"(?:{nouns or terms})\w*"
        safe += [
            # "kokosové mléko", "veganský strouhaný sýr". A word in between has to
            # end like the adjective, or "veganský chléb máslem" would pass. Not for
            # "-ou", which nouns have too ("mandlovou moukou smetanu"). And "ne
            # veganský sýr" is not vegan.
            rf"(?<!\bne )(?<!\bne-)(?<!\bnon )(?<!\bnon-)(?<!\bnot )(?:{adjectives})"
            rf"(?:(?!ou )(\w+) (?:\w+\1 ){{1,2}}|\w* ){noun}",
            # "mléko (kokosové)", but not the butter of "máslem veganský chléb".
            rf"{noun} \(?(?:{adjectives})\w*\b(?! \w{{3}})",
        ]
    if allergen in CZECH_WITHOUT:
        # Four at most: without a limit, a name of one word repeated ("sýr sýr sýr") took minutes.
        safe.append(rf"(?:(?:{terms})\w* ){{1,4}}\(?bez (?:{CZECH_WITHOUT[allergen]})\w*")
    safe.append(rf"bez (?:pridan\w+ )?(?:{terms})\w*")
    return _czech_pattern(terms), [_czech_pattern(entry) for entry in safe]


_CZECH_RULES = {allergen: _czech_rules(allergen) for allergen in CZECH_TERMS}
_CZECH_READY = {allergen: _czech_rules(allergen, ready=True) for allergen in READY_TERMS_CS}
_NOT_THE_FOOD = re.compile(NOT_THE_FOOD)
_VEGANSKY = re.compile(r"(?<!ne[- ])\bvegansk")
_NOT_THE_FOOD_CS = [_czech_pattern(entry) for entry in NOT_THE_FOOD_CS]


@lru_cache(maxsize=256)
def _without_other_things(name: str) -> str:
    """The name in lower case, without the phrases that are no food of that name ("pancake pan")."""
    said = _NOT_THE_FOOD.sub(";", " ".join(unicodedata.normalize("NFC", name).lower().split()))
    for phrase in _NOT_THE_FOOD_CS:
        said = phrase.sub(";", said)
    return said


def _ready_hit(names: Sequence[str], allergen: Allergen, *, czech: bool) -> str | None:
    """The word for something bought ready that holds the allergen, in any of a food's names."""
    if any(allergen in _qualifier_suppressed(name.lower()) for name in names):
        return None
    for name in names:
        said = _without_other_things(name)
        free = False
        if czech and allergen in _CZECH_READY:
            terms, others = _CZECH_READY[allergen]
            for phrase in others[len(NOT_THE_FOOD_CS):]:
                said, n = phrase.subn(";", said)
                free = free or n > 0
            if found := terms.search(said):
                return found.group()
        if allergen in (Allergen.MILK, Allergen.EGGS) and _VEGANSKY.search(said):
            return None  # "veganská carbonara": the Czech list cleared only its own words
        if found_en := _find_violation_term(said, READY_TERMS.get(allergen, ()), frozenset()):
            return found_en
        if free:
            return None  # "palačinky (bez vajec)", in English only "pancakes"
    return None


def _czech_hit(text: str, allergen: Allergen) -> tuple[str | None, str]:
    """The Czech word for the allergen in `text` (None = none), and the text in
    lower case without the phrases that hold such a word and are safe."""
    # NFC because some keyboards send an accent as a character of its own.
    rest = " ".join(unicodedata.normalize("NFC", text).lower().split())
    terms, safe = _CZECH_RULES[allergen]
    for phrase in safe:
        # ";" so the words around a removed phrase do not become neighbours.
        rest = phrase.sub(";", rest)
    found = terms.search(rest)
    return (found.group() if found else None), rest


#: Czech words that name the allergen itself. No English name clears those: a
#: "pšenično-kukuřičná tortilla" is a "corn tortilla" there.
_CZECH_FOR_SURE: dict[Allergen, re.Pattern[str]] = {
    allergen: _czech_pattern(words)
    for allergen, words in {
        Allergen.CEREALS_WITH_GLUTEN: "psenic|spald|zitn|jecmen|jecn|krupic|durum|semolin",
        Allergen.MILK: "syrovatk|podmasl|kasein|mlecn",
        Allergen.EGGS: "bilek|bilk(?!ovin)|zloutek|zloutk|vajec|vejce",
    }.items()
}


_SOFT_TORTILLA = re.compile(r"(?s)^(?!.*(?:bezlepk|bez lepk|gluten)).*\btortill(?:a|y|e|u|ou|ám|ami|ách)\b(?! chip)", re.IGNORECASE)


def _cleared_in_english(name_en: str, terms: Sequence[str], allergen: Allergen) -> bool:
    """Whether the English name itself says which kind this is: it holds a term
    that the caller found to be safe ("coconut yoghurt", "rice noodles") or a
    qualifier ("plant-based cream"). The Czech words flag those to be on the safe
    side, which is right for a warning and would here refuse a good day."""
    return (
        allergen in _qualifier_suppressed(name_en.lower())
        or _find_violation_term(name_en, terms, frozenset()) is not None
    )


def screen_meals_for_allergens(
    meals: Sequence[PlannedMeal],
    allergens: Sequence[Allergen],
    *,
    language: str | None,
    dish_name: bool = False,
) -> list[AllergenViolation]:
    """Scan every ingredient of every meal against the declared allergens' term
    sets. Returns all violations (empty ⇒ the day is clean).

    ``dish_name``: the "ingredient" is the name of a dish or a wish for one. Bought
    pancakes hold eggs, a dish of pancakes can be made without (core/bought_ready.py).

    SULPHITES are dropped from the deterministic screen (see module docstring).
    When no screenable allergen is declared this is a no-op — which is why the
    whole feature is inert until a UI (slice 5) lets users declare allergens.

    **Language.** The term lists are ENGLISH. The prompt writes ingredient names
    in the user's language, so on a non-English plan `name` matches nothing and
    the screen silently degrades to prompt-only avoidance — the fail-closed 422
    can then never fire. So on a non-English plan we screen the model-supplied
    `name_en`, and an ingredient without one is reported as UNSCREENABLE rather
    than passed. The caller treats any violation as a reject-and-regenerate, so
    an omission costs a retry and ultimately fails closed; it never ships an
    unverified meal.

    `name` is still screened in BOTH cases — loanwords and untranslated brand
    names ("mozzarella", "tofu") often survive into a localized plan, and an
    extra English match there can only over-flag, which is the safe direction.
    On a Czech plan it is read against the Czech words too
    (`allergen_terms_cs.py`), because the English name can drop what the Czech
    one says. Czech steps are not: on 936 recorded meals that found 11 words, all
    of them harmless ("těsto" of almond flour), and each would refuse a day.

    **Cooking steps are screened too**, because an allergen can enter a recipe
    only in the method — "brush with butter", "serve with bread" — and never
    appear in the ingredient list at all. That was a real hole: the ingredient
    list could be spotless while the instructions told you to add the allergen.

    Two honest limits on the step scan:

    * Steps are prose in the USER'S language and there is no `name_en` for them,
      so on a non-English plan the English terms mostly won't match. The
      structural defence there is the prompt rule forbidding steps from using
      anything absent from the ingredient list — which makes the (screened)
      ingredient list the complete picture. Steps are NEVER reported as
      UNSCREENABLE: unlike an ingredient we can demand a translation for, we
      have nothing to demand here, and failing closed on every non-English step
      would block those users entirely for no gain.
    * An allergen already present in the ingredient list is flagged there
      anyway, so this only ever adds the case it exists for.
    """
    screenable: list[Allergen] = [a for a in allergens if a != Allergen.SULPHITES]
    if not screenable:
        return []

    english = is_english_language(language)
    czech = locale_for_language(language) == "cs"
    context = resolve_dietary_context([], screenable)
    terms_by_allergen = context.allergen_terms()
    ingredient_terms = context.allergen_terms(products=True)
    violations: list[AllergenViolation] = []
    for meal in meals:
        for ing in meal.ingredients:
            candidates = screenable_names(
                ing, english=english, include_localized=True
            )
            if candidates is None:
                # Cannot verify this ingredient at all. Report it against the
                # first declared allergen so the existing reject→regenerate →
                # fail-closed path handles it. The allergen is therefore
                # ARBITRARY, not detected — which is why user_detail special-cases
                # an all-unscreenable round rather than naming it, and why both
                # log sites print matched_term.
                violations.append(
                    AllergenViolation(
                        meal_name=meal.name,
                        ingredient=ing.name,
                        allergen=screenable[0],
                        matched_term=UNSCREENABLE_TERM,
                    )
                )
                continue

            # Qualifier suppression is evaluated per name: "vegan" in the
            # localized name says nothing about the English one, and vice versa.
            for allergen, terms in ingredient_terms.items():
                if not dish_name and (ready := _ready_hit(candidates, allergen, czech=czech)):
                    violations.append(
                        AllergenViolation(meal_name=meal.name, ingredient=ing.name, allergen=allergen, matched_term=ready)
                    )
                    continue
                safe = _SAFE_COMPOUNDS.get(allergen, frozenset())
                # On a Czech plan the first candidate is the Czech name. Its safe
                # phrases go before the English words are looked for in it: the
                # "mozzarella" of "veganská mozzarella" is spelt the same there.
                word, rest = _czech_hit(ing.name, allergen) if czech else (None, ing.name)
                # The fridge gives its one name twice. A soft corn tortilla is mostly wheat, so
                # there it stays hidden; in a recipe it gets the label.
                again = czech and ing.name_en == ing.name
                if again and allergen == Allergen.CEREALS_WITH_GLUTEN and _SOFT_TORTILLA.search(ing.name):
                    rest += "; tortilla"
                english_name = rest if again else ing.name_en or ""
                texts = [rest, *([english_name] if again else candidates[1:])] if czech else candidates
                for candidate, text in zip(candidates, texts, strict=True):
                    if allergen in _qualifier_suppressed(candidate.lower()):
                        continue
                    matched = _find_violation_term(text, terms, safe)
                    if matched is not None:
                        violations.append(
                            AllergenViolation(
                                meal_name=meal.name,
                                ingredient=ing.name,
                                allergen=allergen,
                                matched_term=matched,
                            )
                        )
                        break  # one violation per (ingredient, allergen)
                else:
                    # "kořenová zelenina (mrkev, celer)" comes with the English
                    # name "root vegetables".
                    sure = _CZECH_FOR_SURE.get(allergen)
                    if word and (
                        (sure and sure.search(rest)) or not _cleared_in_english(english_name, terms, allergen)
                    ):
                        violations.append(
                            AllergenViolation(
                                meal_name=meal.name,
                                ingredient=ing.name,
                                allergen=allergen,
                                matched_term=word,
                            )
                        )

        # Steps. An allergen that only ever appears in the method — "brush with
        # butter", "serve with bread" — never reaches the ingredient loop above.
        step_terms = {a: _step_terms(meal, a, terms) for a, terms in terms_by_allergen.items()}
        for step in meal.steps:
            for allergen, terms in (terms_by_allergen if _ANOTHER_KIND.search(step) else step_terms).items():
                if allergen in _qualifier_suppressed(step.lower()):
                    continue
                matched = _find_violation_term(
                    step, terms, _SAFE_COMPOUNDS.get(allergen, frozenset())
                )
                if matched is None:
                    continue
                violations.append(
                    AllergenViolation(
                        meal_name=meal.name,
                        # `ingredient` carries the step text here; `source`
                        # distinguishes it. Truncated because a step can be 1000
                        # chars and this lands in log lines and the exception str.
                        ingredient=step[:80],
                        allergen=allergen,
                        matched_term=matched,
                        source="step",
                    )
                )
                break  # one violation per (step, allergen)
    return violations


def promised_by_name(meal: PlannedMeal, allergens: Sequence[Allergen], *, language: str | None) -> list[str]:
    """The words of a dish's name that say a declared allergen while no ingredient
    stands in for it: "Volská oka" of sausages and asparagus. A "Chléb se šunkou" of
    gluten-free bread is fine."""
    name = meal.name[:100]
    alone = meal.model_copy(update={
        "steps": [], "ingredients": [IngredientAmount(name=name, name_en=name, quantity_grams=1)],
    })
    terms = resolve_dietary_context([], [*allergens]).allergen_terms(products=True)

    def stands_in(allergen: Allergen) -> bool:
        czech = _CZECH_RULES.get(allergen)
        return any(
            (czech and czech[0].search(" ".join(unicodedata.normalize("NFC", ing.name).lower().split())))
            or _find_violation_term(ing.name_en or ing.name, terms.get(allergen, ()), frozenset())
            for ing in meal.ingredients
        )

    return [
        hit.matched_term for hit in screen_meals_for_allergens([alone], allergens, language=language, dish_name=True)
        if not stands_in(hit.allergen)
    ]


_FREE_FROM_LABELS: dict[Locale, dict[Allergen, str]] = {
    "en": {
        Allergen.CELERY: "celery-free", Allergen.MUSTARD: "mustard-free",
        Allergen.CEREALS_WITH_GLUTEN: "gluten-free", Allergen.MILK: "dairy-free",
        Allergen.EGGS: "egg-free", Allergen.SOYBEANS: "soy-free",
    },
    "cs": {
        Allergen.CELERY: "bez celeru", Allergen.MUSTARD: "bez hořčice",
        Allergen.CEREALS_WITH_GLUTEN: "bez lepku", Allergen.MILK: "bez mléka",
        Allergen.EGGS: "bez vajec", Allergen.SOYBEANS: "bez sóji",
    },
}


_LABEL = re.compile(
    r" \((?:{0})(?:, (?:{0}))*\)$".format("|".join(w for words in _FREE_FROM_LABELS.values() for w in words.values()))
)


def without_free_from_label(name: str) -> str:
    """The plain food, for looking it up in a table."""
    return _LABEL.sub("", name)


def label_free_from_products(
    meals: Sequence[PlannedMeal], allergens: Sequence[Allergen], *,
    language: str | None, owned: Collection[str],
) -> None:
    """Say on stock, mayonnaise and the like which kind to buy, in place: the
    screen lets them through because only some brands hold the allergen. Run it on
    meals that passed the screen.

    ``owned``: names in the fridge. The person already has those, and a changed
    name would no longer be taken from the stock."""
    labels = _FREE_FROM_LABELS["cs" if locale_for_language(language) == "cs" else "en"]
    have = {name.strip().casefold() for name in owned}
    for meal in meals:
        for ing in meal.ingredients:
            english = (ing.name_en or ing.name).lower()
            said = f"{english} {ing.name.lower()}"
            missing = [
                labels[allergen] for allergen, products in FREE_FROM_PRODUCTS.items()
                if allergen in allergens
                and re.search(rf"\b(?:{products})s?\b", english)
                and not any(words[allergen] in said for words in _FREE_FROM_LABELS.values())
            ]
            if not missing or ing.name.strip().casefold() in have:
                continue
            label = f" ({', '.join(missing)})"
            # The plain name stays the key for pieces and nutrition.
            ing.name_en = ing.name_en or ing.name
            ing.name = ing.name[:100 - len(label)].rstrip() + label


def edit_warnings(
    meal: PlannedMeal | CookbookItem, allergens: Sequence[Allergen], *, prose: bool = False,
) -> list[AllergenWarning]:
    """What a user's own edit of a meal or a Cook Now recipe brought back, to
    warn about, never to block (AllergenWarning). Also what a saved recipe holds
    of the allergies its household has saved since (api/cookbook.py).

    Reads the typed words against the English lists AND the Czech ones, whatever
    language the recipe is in. A Cook Now edit does not say its language, a plan
    says only the one it was generated in, and people mix them ("cottage sýr").

    This cannot be the generation screen with the plan's language: a renamed or
    added ingredient has no `name_en` and never can (the editor has no field for
    it, and no LLM call here backfills one), so that screen would mark every such
    ingredient UNSCREENABLE and find nothing.

    An ingredient is read by the name our table gives it too: "horalky" are
    "arašídové oplatky" there (core/shelf_names.py).

    ``prose``: the "ingredient" is a sentence, where "the pancakes" are the dish.

    Its honest limit: a word on neither list is not recognised, so nothing typed
    in a third language is.
    """
    context = resolve_dietary_context([], [a for a in allergens if a != Allergen.SULPHITES])
    terms_for = {
        "ingredient": context.allergen_terms(products=True),
        "step": context.allergen_terms(),
    }
    texts = [
        ("ingredient", ing.name, list(dict.fromkeys((
            ing.name, shelf_name(ing.name, None, "Czech"), shelf_name(ing.name, None, "English"),
        )))) for ing in meal.ingredients
    ]
    # "Also add: double cream (100 g)" is our own sentence about a listed food (step_amounts.py), read above.
    listed = re.compile(rf"(?:{'|'.join(re.escape(ing.name) for ing in meal.ingredients) or '$^'}) \(\d+ g\)")
    texts += [("step", step, [listed.sub("", step)]) for step in meal.steps]

    listed_food = {a: _step_terms(meal, a, terms) for a, terms in terms_for["step"].items()}
    warnings: list[AllergenWarning] = []

    def holds(name: str, allergen: Allergen, terms: Sequence[str]) -> bool:
        word, rest = _czech_hit(name, allergen)
        return bool(word) or (
            allergen not in _qualifier_suppressed(name.lower())
            and _find_violation_term(rest, terms, _SAFE_COMPOUNDS.get(allergen, frozenset())) is not None
        )

    for source, text, names in texts:
        looked_for = terms_for[source] if source == "ingredient" or _ANOTHER_KIND.search(text) else listed_food
        for allergen, terms in looked_for.items():
            if any(holds(name, allergen, terms) for name in names) or (
                source == "ingredient" and not prose and any(_ready_hit([name], allergen, czech=True) for name in names)
            ):
                warnings.append(
                    AllergenWarning(
                        allergen=allergen.value,
                        label=ALLERGEN_INFO[allergen].label,
                        # A step can be 1000 characters long.
                        ingredient=text[:80] if source == "step" else text,
                        source=source,
                    )
                )
    return warnings
