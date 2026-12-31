"""The version of the published legal documents a user's consent is recorded against.

Recording "they accepted" without recording WHAT they accepted is close to
worthless: the Terms say (§12, "Changes to these terms") that continuing to use
Mealbot after a change means accepting it, so the documents will change, and a
bare timestamp cannot answer "which text did this person agree to?" once they
have. (This said §11 until 2026-08-08 — §11 is "Ending the agreement". Wrong
either from a renumbering or from the start; the section TITLE is quoted here so
the next renumber makes the drift visible instead of silent.)

The value is the "Last updated" date printed on ``frontend/terms.html`` and
``frontend/privacy.html``, which is what a user actually sees. A test asserts
all three agree — the failure mode this guards against is editing a legal
document and forgetting the constant, which would silently file new consents
under the old version and make every stored record a lie.

Both documents share one version deliberately. They are presented together, at
one checkbox, in one act of consent; versioning them separately would imply the
user could have accepted one and not the other, which is not what the UI offers.
"""

from datetime import date
from typing import Final

from app.core.i18n import Locale

#: Keep in sync with the "Last updated" line in frontend/terms.html and
#: frontend/privacy.html — pinned by tests/test_legal_version.py.
TERMS_VERSION = "2026-12-31"

#: The version of the explicit consent (GDPR Art. 9(2)(a)) to process diets,
#: allergens and ingredients to avoid: the sentence the SPA shows next to the
#: checkbox (``healthConsent.label`` in frontend/src/i18n). Separate from
#: TERMS_VERSION because accepting the Terms is not this consent and must never
#: count as it. A consent is valid only for THIS version, so bumping it (for a
#: new recipient or purpose the sentence has to name) asks everyone again.
#: The SPA sends the version it displayed; the CI "legal version" job pins the
#: frontend copy (frontend/src/legal.ts) to this one.
HEALTH_CONSENT_VERSION: Final = "2026-12-30"

#: The first HEALTH_CONSENT_VERSION whose text says that household members see
#: each other's saved profiles and that plans are generated with them. Set by
#: household PR 7 together with the bump; while it was None, HOUSEHOLDS_ENABLED
#: had no effect (household_consent_ready).
HOUSEHOLD_CONSENT_VERSION: Final[str | None] = "2026-11-08"


#: The first HEALTH_CONSENT_VERSION whose text covers the diets of people without
#: an account ("for me and for the people I cook for", docs/who-we-cook-for.md).
#: Nobody can save such a diet under an older one (people_consent_ready).
PEOPLE_CONSENT_VERSION: Final[str | None] = "2026-12-30"


def _consent_covers(version: str | None) -> bool:
    return version is not None and date.fromisoformat(
        HEALTH_CONSENT_VERSION
    ) >= date.fromisoformat(version)


def household_consent_ready() -> bool:
    """Whether the consent text users agree to now covers shared households."""
    return _consent_covers(HOUSEHOLD_CONSENT_VERSION)


def people_consent_ready() -> bool:
    """Whether it covers the people without an account somebody cooks for."""
    return _consent_covers(PEOPLE_CONSENT_VERSION)


#: The newest version whose change is MATERIAL: the kind the Privacy Policy
#: ("Changes") and Terms §12 promise to tell users about. A user whose recorded
#: ``terms_version`` is older sees the in-app notice, and the notice email
#: (``services/policy_notice``) is keyed to this value.
#:
#: Separate from TERMS_VERSION on purpose. Every edit to a legal page moves
#: TERMS_VERSION (the CI job pins it to the printed date), so tying the notice
#: to it would make every user re-agree after a typo fix. Move THIS one only for
#: a change that matters to users, and rewrite CHANGE_SUMMARY in the same commit.
MATERIAL_CHANGE_VERSION: Final = "2026-12-30"

#: What MATERIAL_CHANGE_VERSION changed, as plain text, per locale, with an empty
#: line between paragraphs. Shown in the in-app banner and in the notice email,
#: so one reviewed text says it in both.
#: The sentences come from the policy itself (the Czech from the hand-edited
#: cs/privacy.html), so the summary cannot claim more than the policy does.
CHANGE_SUMMARY: Final[dict[Locale, str]] = {
    "en": (
        "You can now save the people you cook for who have no account, such as your "
        "children or a guest: a name (a nickname is enough), for a child the month and "
        "year of birth, and what they have to avoid. Everybody in your household sees "
        "them. Google and OpenAI get the age group of the youngest child who eats and, in one "
        "list, what everybody who eats has to avoid. They never get the names or the month of "
        "birth. The consent to use diets and allergies "
        "now covers these people too. If you use diets or allergies, Mealbot asks you for it "
        "again and makes no new plans with them until you agree. You don't have to agree: you "
        "can still make plans without them.\n\n"
        "When you scan a receipt, food or copied text, we add the names of foods that our "
        "own list does not know to that list, without saying who scanned them.\n\n"
        "Since 26 December 2026, Mealbot is only for people aged 18 and over. Before that the limit was "
        "16. Google, whose AI writes most of the meal plans, does not allow it in "
        "services that younger people are likely to use. If you opened your account "
        "earlier and are under 18, you can use it until 9 January 2027. Until then you can save your recipes and delete "
        "your account in Settings."
    ),
    "cs": (
        "Nově si můžete uložit lidi, pro které vaříte a kteří nemají účet, například "
        "děti nebo hosty: jméno (stačí přezdívka), u dítěte měsíc a rok narození a to, "
        "čemu se mají vyhnout. Vidí je všichni ve vaší domácnosti. Google a OpenAI "
        "dostanou věkovou skupinu nejmladšího dítěte, které jí, a v jednom seznamu "
        "všechno, čemu se má někdo ze strávníků vyhnout. Jména ani měsíc narození nedostanou nikdy. Souhlas s používáním typů stravy a alergií se teď vztahuje "
        "i na tyto lidi. Pokud používáte typy stravy nebo alergie, Mealbot vás o něj požádá "
        "znovu a do té doby s nimi žádný nový jídelníček nesestaví. Souhlasit nemusíte, "
        "jídelníčky můžete tvořit i bez nich.\n\n"
        "Když naskenujete účtenku, jídlo nebo zkopírovaný text, přidáme do svého seznamu "
        "názvů potravin ty, které v něm ještě nejsou, bez údaje o tom, kdo je naskenoval.\n\n"
        "Od 26. prosince 2026 je Mealbot jen pro lidi od 18 let, předtím to bylo od 16. Google, "
        "jehož umělá inteligence píše většinu jídelníčků, ji nedovoluje používat "
        "ve službách, ke kterým se pravděpodobně dostanou i mladší. "
        "Pokud jste si účet založili dřív a ještě vám nebylo "
        "18, můžete ho používat do 9. ledna 2027. Do té doby si můžete uložit recepty "
        "a účet smazat v Nastavení."
    ),
}


def terms_notice_due(terms_version: str | None) -> bool:
    """Whether a user who last accepted ``terms_version`` must see the notice.

    NULL (an account from before the checkbox, or one an operator created) is
    due: there is no record that this person has seen any version. A value that
    is not an ISO date cannot be compared, so it is due too. The server is the
    only writer, so that would be a bug, and showing the notice is the safe way
    to be wrong.
    """
    if terms_version is None:
        return True
    try:
        accepted = date.fromisoformat(terms_version)
    except ValueError:
        return True
    return accepted < date.fromisoformat(MATERIAL_CHANGE_VERSION)
