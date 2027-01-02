"""Transactional email copy, per locale.

Six emails go to users: confirm-your-address, reset-your-password, your-address-
was-changed, the feedback-credit thank-you, the policy-change notice, and the
trial-refused notice. Everything else Resend sends is
an OPERATOR alert (``billing_alerts``, ``disk_alert``) and stays English —
there is one operator and he reads English.

─── Coverage is mypy's job ─────────────────────────────────────────────────────
``EmailCopy`` is a total ``TypedDict``, so a locale's dict literal missing a key
is a type error naming it. Adding an English string without its Czech
counterpart therefore fails CI, the same trick the frontend plays with
``DictionaryFor`` — see ``frontend/src/i18n/en.ts``.

The one thing that trick CANNOT check is the plural sets, because how many forms
a language needs is CLDR data, not type information: ``reset_expiry`` is a plain
mapping and a test asserts each locale covers every category
``plural_category`` can actually return for it. The frontend learned this the
hard way — a Slovak dictionary with only one/other compiled clean.

─── ESCAPING STAYS AT THE CALL SITE ────────────────────────────────────────────
``render`` substitutes values verbatim. Every ``$placeholder`` below that can
carry user- or operator-controlled text (``$link``, ``$new_email``) is escaped
by its caller BEFORE it gets here, exactly as it was before this file existed.
Do not "helpfully" escape here as well — that would double-escape the callers
that already do it, and hide from the next reader that the guarantee lives with
whoever knows what the value is.
"""

from __future__ import annotations

from typing import Final, TypedDict

from app.core.i18n import Locale, PluralCategory, plural_category, render


class EmailCopy(TypedDict):
    """Every user-facing string a locale must supply. Total on purpose."""

    verify_subject: str
    verify_body: str  # $link
    # The one reminder about a day later (email_verification.remind_unconfirmed).
    verify_reminder_subject: str
    verify_reminder_body: str  # $link

    reset_subject: str
    reset_body: str  # $link, $expiry
    # Inflected to sit inside `reset_body` and nowhere else — the Czech forms
    # follow "během", which puts them in the genitive, so they are not a
    # reusable "N minutes" phrase. Same rule as the frontend's link labels
    # being namespaced under the sentence that inflects them.
    reset_expiry: dict[PluralCategory, str]  # $count

    change_notice_subject: str
    change_notice_body: str  # $new_email

    credit_subject: str
    credit_body: str  # $credit_eur, $max_eur

    # The bulk notice for a material change to the legal documents
    # (services/policy_notice). $summary is app.core.legal.CHANGE_SUMMARY.
    policy_notice_subject: str
    policy_notice_body: str  # $summary, $privacy_link, $terms_link

    # Gate B refused a trial because the card already had one (services/trial_guard).
    trial_refused_subject: str
    trial_refused_body: str  # $app_link

    # A few days before a trial without a card ends (services/trial_mail).
    trial_ending_subject: str  # $date
    trial_ending_body: str  # $date, $link


#: Hardcoded in the copy rather than derived, matching the pre-existing English.
#: `test_verification_ttl_matches_the_copy` fails if TOKEN_TTL and this drift.
VERIFY_TTL_HOURS: Final = 48

#: The one thing to click in a mail. Inline, because mail apps drop stylesheets.
_BUTTON: Final = (
    "display: inline-block; padding: 12px 20px; border-radius: 4px; "
    "background: #2F7D3B; color: #FFFFFF; font-weight: bold; text-decoration: none;"
)

_EN: Final[EmailCopy] = {
    "verify_subject": "Confirm your Mealbot email address",
    "verify_body": (
        "<p>Welcome to Mealbot! Please confirm this email address. After that "
        "you can create your meal plan.</p>"
        f'<p><a href="$link" style="{_BUTTON}">Confirm my email address</a></p>'
        "<p>If the button doesn't work, paste this into your browser:<br>"
        "$link</p>"
        "<p>The link is valid for 48 hours. If you didn't create a Mealbot "
        "account, you can ignore this email.</p>"
    ),
    "verify_reminder_subject": "Your Mealbot account isn't confirmed yet",
    "verify_reminder_body": (
        "<p>You created a Mealbot account, but this email address isn't "
        "confirmed yet. Once it is, you can create your meal plan.</p>"
        f'<p><a href="$link" style="{_BUTTON}">Confirm my email address</a></p>'
        "<p>If the button doesn't work, paste this into your browser:<br>"
        "$link</p>"
        "<p>The link is valid for 48 hours and replaces the one we sent you "
        "before. We won't remind you again. If you didn't create a Mealbot "
        "account, you can ignore this email.</p>"
    ),
    "reset_subject": "Reset your Mealbot password",
    "reset_body": (
        "<p>Hi,</p>"
        "<p>Someone asked to reset the password for your Mealbot account. "
        "Click below within $expiry to choose a new one:</p>"
        f'<p><a href="$link" style="{_BUTTON}">Reset your password</a></p>'
        "<p>If the button doesn't work, paste this into your browser:<br>$link</p>"
        "<p>If you didn't ask for this, you can ignore this email. Your "
        "password won't change until the link above is used.</p>"
        "<p>Mealbot</p>"
    ),
    "reset_expiry": {"one": "$count minute", "other": "$count minutes"},
    "change_notice_subject": "Your Mealbot email address was changed",
    "change_notice_body": (
        "<p>The email address on your Mealbot account was just changed to "
        "<strong>$new_email</strong>.</p>"
        "<p>This address will no longer receive account email, and signing in "
        "now uses the new address.</p>"
        "<p><strong>If this wasn't you</strong>, your password is known to "
        "someone else. Reply to this email straight away. Changing the address "
        "requires the account password, so a change you did not make means the "
        "password is compromised.</p>"
    ),
    "credit_subject": "Thanks for your feedback, a credit's on the way \U0001f389",
    "credit_body": (
        "<p>Hi,</p>"
        "<p>Thanks for taking the time to send us feedback. It really helps us improve "
        "Mealbot.</p>"
        "<p>As a thank-you, we've added a <strong>&euro;$credit_eur &lsquo;Feedback "
        "reward&rsquo; credit</strong> to the next invoice for your Mealbot subscription, or "
        "for the one in your household that covers you. It's a line on that bill, and "
        "there's nothing you need to do.</p>"
        "<p>Spotted something else? Keep it coming, you can earn up to "
        "<strong>&euro;$max_eur off per month</strong> for accepted reports.</p>"
        "<p>The Mealbot team</p>"
    ),
    "policy_notice_subject": "We've changed Mealbot's Privacy Policy and Terms",
    "policy_notice_body": (
        "<p>Hi,</p>"
        "<p>We've changed Mealbot's Privacy Policy and Terms of Service.</p>"
        "<p>$summary</p>"
        '<p>You can read the full <a href="$privacy_link">Privacy Policy</a> and '
        '<a href="$terms_link">Terms of Service</a> on our website.</p>'
        "<p>If you keep using Mealbot, the updated terms apply to you. If you "
        "don't agree with them, you can cancel your subscription or delete your "
        "account at any time.</p>"
        "<p>You're getting this email because you have a Mealbot account. It is "
        "a notice about your account, not marketing.</p>"
        "<p>The Mealbot team</p>"
    ),
    "trial_ending_subject": "Your free trial of Mealbot ends on $date",
    "trial_ending_body": (
        "<p>Hi,</p>"
        "<p>Your free trial ends on $date. There is nothing you need to do: it ends by "
        "itself and nothing is charged. Your plans, recipes and fridge stay in your account.</p>"
        "<p>If you'd like to go on planning, you can subscribe now for €4.99 a month or €35.88 "
        "a year. The first payment comes only after the trial.</p>"
        f'<p><a href="$link" style="{_BUTTON}">Keep Mealbot</a></p>'
        "<p>If something didn't work for you, just reply to this email.</p>"
        "<p>The Mealbot team</p>"
    ),
    "trial_refused_subject": "Your Mealbot trial didn't start, and nothing was charged",
    "trial_refused_body": (
        "<p>Hi,</p>"
        "<p>The payment card you just used has already been used for a Mealbot "
        "free trial on another account, and there is one free trial per card. So "
        "we didn't start a new trial and nothing was charged. We cancelled the "
        "subscription you had just set up.</p>"
        "<p>If you'd like to keep using Mealbot, you can subscribe now without a "
        'trial: <a href="$app_link">open Mealbot</a> and choose Subscribe. The '
        "checkout page shows the price before you pay.</p>"
        "<p>If you think this is a mistake, reply to this email and we'll look "
        "into it.</p>"
        "<p>The Mealbot team</p>"
    ),
}

_CS: Final[EmailCopy] = {
    "verify_subject": "Potvrďte svou e-mailovou adresu v Mealbotu",
    "verify_body": (
        "<p>Vítejte v Mealbotu! Potvrďte prosím tuto e-mailovou adresu. Pak si "
        "můžete vytvořit jídelníček.</p>"
        f'<p><a href="$link" style="{_BUTTON}">Potvrdit e-mailovou adresu</a></p>'
        "<p>Pokud tlačítko nefunguje, vložte do prohlížeče tuto adresu:<br>"
        "$link</p>"
        "<p>Odkaz platí 48 hodin. Pokud jste si účet v Mealbotu nezakládali, "
        "můžete tento e-mail ignorovat.</p>"
    ),
    "verify_reminder_subject": "Váš účet v Mealbotu ještě není potvrzený",
    "verify_reminder_body": (
        "<p>Založili jste si účet v Mealbotu, ale tato e-mailová adresa ještě "
        "není potvrzená. Jakmile ji potvrdíte, můžete si vytvořit jídelníček.</p>"
        f'<p><a href="$link" style="{_BUTTON}">Potvrdit e-mailovou adresu</a></p>'
        "<p>Pokud tlačítko nefunguje, vložte do prohlížeče tuto adresu:<br>"
        "$link</p>"
        "<p>Odkaz platí 48 hodin a nahrazuje ten, který jsme vám poslali "
        "předtím. Znovu už vám to připomínat nebudeme. Pokud jste si účet "
        "v Mealbotu nezakládali, můžete tento e-mail ignorovat.</p>"
    ),
    "reset_subject": "Obnovení hesla k účtu Mealbot",
    "reset_body": (
        "<p>Dobrý den,</p>"
        "<p>Někdo požádal o obnovení hesla k vašemu účtu v Mealbotu. "
        "Klikněte během $expiry na tlačítko níže a zvolte si nové:</p>"
        f'<p><a href="$link" style="{_BUTTON}">Obnovit heslo</a></p>'
        "<p>Pokud tlačítko nefunguje, vložte do prohlížeče tuto adresu:<br>$link</p>"
        "<p>Pokud jste o obnovení nežádali, můžete tento e-mail ignorovat. "
        "Heslo se nezmění, dokud odkaz výše nepoužijete.</p>"
        "<p>Mealbot</p>"
    ),
    # Genitive, to follow "během": během 1 minuty / 3 minut / 30 minut.
    "reset_expiry": {
        "one": "$count minuty",
        "few": "$count minut",
        "other": "$count minut",
    },
    "change_notice_subject": "E-mailová adresa u vašeho účtu Mealbot byla změněna",
    "change_notice_body": (
        "<p>E-mailová adresa u vašeho účtu v Mealbotu byla právě změněna na "
        "<strong>$new_email</strong>.</p>"
        "<p>Na tuto adresu už nebudeme posílat e-maily k účtu a přihlašuje se "
        "nyní novou adresou.</p>"
        "<p><strong>Pokud jste to nebyli vy</strong>, vaše heslo zná někdo další. "
        "Odpovězte prosím ihned na tento e-mail. Ke změně adresy je potřeba "
        "heslo k účtu, takže změna, kterou jste neprovedli, znamená, že heslo "
        "bylo prozrazeno.</p>"
    ),
    "credit_subject": "Díky za zpětnou vazbu, posíláme vám kredit \U0001f389",
    "credit_body": (
        "<p>Dobrý den,</p>"
        "<p>Díky, že jste si našli čas nám poslat zpětnou vazbu. Opravdu nám "
        "pomáhá Mealbota zlepšovat.</p>"
        "<p>Jako poděkování jsme přidali kredit "
        "<strong>&euro;$credit_eur &bdquo;Feedback reward&ldquo;</strong> k příští faktuře za "
        "vaše předplatné, nebo za to, které pro vás platí v domácnosti. Je to položka na "
        "vyúčtování a nemusíte nic dělat.</p>"
        "<p>Všimli jste si něčeho dalšího? Posílejte to dál, za přijatá hlášení "
        "můžete získat až <strong>&euro;$max_eur měsíčně</strong>.</p>"
        "<p>Tým Mealbot</p>"
    ),
    "policy_notice_subject": (
        "Změnili jsme zásady ochrany osobních údajů a obchodní podmínky Mealbotu"
    ),
    "policy_notice_body": (
        "<p>Dobrý den,</p>"
        "<p>Změnili jsme zásady ochrany osobních údajů a obchodní podmínky "
        "Mealbotu.</p>"
        "<p>$summary</p>"
        '<p>Celé znění <a href="$privacy_link">zásad ochrany osobních údajů</a> '
        'a <a href="$terms_link">obchodních podmínek</a> najdete na našem webu.</p>'
        "<p>Pokud budete Mealbot používat dál, platí pro vás aktualizované "
        "podmínky. Pokud s nimi nesouhlasíte, můžete kdykoli zrušit předplatné "
        "nebo smazat svůj účet.</p>"
        "<p>Tento e-mail dostáváte, protože máte účet v Mealbotu. Jde o "
        "oznámení k vašemu účtu, ne o reklamu.</p>"
        "<p>Tým Mealbot</p>"
    ),
    "trial_ending_subject": "Zkušební období v Mealbotu vám končí $date",
    "trial_ending_body": (
        "<p>Dobrý den,</p>"
        "<p>zkušební období vám končí $date. Nemusíte nic dělat: skončí samo a nic vám "
        "nestrhneme. Jídelníčky, recepty i lednice vám v účtu zůstanou.</p>"
        "<p>Pokud chcete plánovat dál, můžete si už teď aktivovat předplatné za 4,99 € měsíčně, "
        "nebo 35,88 € ročně. První platba přijde až po zkušebním období.</p>"
        f'<p><a href="$link" style="{_BUTTON}">Pokračovat s Mealbotem</a></p>'
        "<p>Pokud vám něco nevyhovovalo, stačí odpovědět na tento e-mail.</p>"
        "<p>Tým Mealbot</p>"
    ),
    "trial_refused_subject": "Zkušební období v Mealbotu nezačalo a nic jsme vám neúčtovali",
    "trial_refused_body": (
        "<p>Dobrý den,</p>"
        "<p>Platební karta, kterou jste právě zadali, už byla použita pro "
        "zkušební období zdarma v Mealbotu na jiném účtu. Na jednu kartu je jen "
        "jedno zkušební období, proto jsme nové nespustili a nic jsme vám "
        "neúčtovali. Předplatné, které jste právě založili, jsme zrušili.</p>"
        "<p>Pokud chcete Mealbot dál používat, můžete si předplatné aktivovat "
        'hned, jen bez zkušebního období: <a href="$app_link">otevřete Mealbot</a> '
        "a zvolte „Aktivovat“. Cenu uvidíte na platební stránce dřív, než "
        "zaplatíte.</p>"
        "<p>Pokud si myslíte, že jde o omyl, odpovězte na tento e-mail a "
        "podíváme se na to.</p>"
        "<p>Tým Mealbot</p>"
    ),
}

COPY: Final[dict[Locale, EmailCopy]] = {"en": _EN, "cs": _CS}


def expiry_phrase(locale: Locale, minutes: int) -> str:
    """The "30 minutes" fragment for the reset email, in the right plural form."""
    forms = COPY[locale]["reset_expiry"]
    category = plural_category(locale, minutes)
    # "other" is the form every locale defines; falling back to it keeps a
    # missing category rendering a real phrase rather than a KeyError inside a
    # best-effort mail path. `test_every_locale_covers_its_plural_categories`
    # is what actually keeps the fallback unused.
    template = forms.get(category) or forms["other"]
    return render(template, count=str(minutes))
