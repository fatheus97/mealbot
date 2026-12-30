import type { DictionaryFor } from ".";

/**
 * Czech. The type argument names the plural categories the language has, and
 * the annotation then requires EVERY English key plus a form for each of those
 * categories — so `tsc -b` fails the moment a string is added without its
 * Czech counterpart, and names the missing key (see ./en.ts).
 *
 * Two things Czech forces that English hides:
 *
 * • FOUR plural categories, not two. `Intl.PluralRules("cs")` returns "one" for
 *   1, "few" for 2–4, "many" for decimals ("1,5 minuty") and "other" for 0 and
 *   5+ — and the noun differs in all four. Every `_one`/`_other` pair in the
 *   English file therefore wants `_few` and `_many` here.
 *
 * • CASE. A noun's ending changes with its grammatical role, so a phrase cannot
 *   be assembled from independently-translated fragments. "Podmínky služby"
 *   (nominative) becomes "Podmínkami služby" after "Souhlasím s" (instrumental)
 *   — which is why link labels live inside the sentence key that uses them.
 */
export const cs: DictionaryFor<"one" | "few" | "many" | "other"> = {
  // ─── Language switcher ────────────────────────────────────────────────────
  "lang.label": "Jazyk",
  // Info hints (ROADMAP U-9). Vykání, termíny z UI aplikace; viz en.ts.
  "lang.hint":
    "Platí pro celou aplikaci, nové jídelníčky a\u00a0recepty i\u00a0naše e-maily. Co už máte uložené, zůstane v\u00a0původním jazyce.",

  // ─── Auth panel ───────────────────────────────────────────────────────────
  "auth.login": "Přihlášení",
  "auth.email": "E-mail",
  "auth.password": "Heslo",
  "auth.signIn": "Přihlásit se",
  // Reflexive, like "Přihlásit se" / "Odhlásit se" beside it. Bare
  // "Registrovat" is transitive and wants an object — it labels a button that
  // registers a device, not one that signs YOU up.
  "auth.register": "Zaregistrovat se",
  "intro.title": "Jídelníček z\u00a0vaší lednice",
  "intro.stepFridge": "Vyfoťte lednici nebo účtenku, nebo napište, co máte doma.",
  "intro.stepPlan": "Dostanete jídelníček na den nebo na týden. Začne tím, co je potřeba sníst nejdřív.",
  "intro.stepShopping": "Dokoupíte jen to, co chybí, podle jednoho nákupního seznamu.",
  "intro.haveAccount": "Už mám účet",
  "auth.logout": "Odhlásit se",
  "auth.busy": "...",
  "auth.forgotPassword": "Zapomněli jste heslo?",
  "auth.householdInvite":
    "Máte pozvánku do společné domácnosti. Přihlaste se, nebo si založte účet na e-mail, pro který pozvánka platí.",

  "auth.error.login": "Přihlášení se nezdařilo. Zkontrolujte přihlašovací údaje.",
  "auth.error.accountDisabled":
    "Tento účet byl zablokován. Pokud si myslíte, že jde o omyl, napište na " +
    "{supportEmail}.",
  "auth.error.tooManyAttempts":
    "Příliš mnoho pokusů o přihlášení. Počkejte prosím minutu a zkuste to znovu.",
  "auth.error.passwordTooShort": "Heslo musí mít alespoň 8 znaků.",
  "auth.error.acceptTerms":
    "Pro vytvoření účtu prosím potvrďte, že je vám alespoň 18 let a souhlasíte s Podmínkami služby a Zásadami ochrany osobních údajů.",
  "auth.error.accountCreated": "Účet je vytvořený. Pokračujte přihlášením.",
  "auth.error.register":
    "Registrace se nezdařila. Pokud už účet máte, přihlaste se. Jinak to prosím zkuste znovu nebo napište na {supportEmail}.",
  "auth.error.tooManyRegisterAttempts":
    "Z vaší sítě přišlo příliš mnoho pokusů o registraci. Zkuste to prosím znovu později.",

  "auth.emailPlaceholder": "vas@email.cz",
  "error.subscriptionRequired": "K této funkci potřebujete předplatné.",
  "error.server": "Něco se u\u00a0nás pokazilo. Zkuste to prosím za chvíli znovu.",
  "error.connection": "Nepodařilo se spojit s Mealbotem. Zkontrolujte připojení a zkuste to znovu.",
  "error.checkout": "Platbu se nepodařilo otevřít.",
  "error.billingPortal": "Správu předplatného se nepodařilo otevřít.",
  "auth.genericError": "Něco se pokazilo.",

  "auth.forgot.title": "Obnovení hesla",
  "auth.forgot.body":
    "Zadejte svůj e-mail a pošleme vám odkaz pro nastavení nového hesla.",
  "auth.forgot.send": "Poslat odkaz",
  "auth.forgot.sending": "Odesílám…",
  // Two sentences where the English has a dash. Czech does not punctuate an
  // afterthought that way, and "just in case" has no natural Czech carrier —
  // "i složku se spamem" already carries it.
  "auth.forgot.sent":
    "Pokud účet s adresou {email} existuje, poslali jsme na něj odkaz pro " +
    "obnovení hesla. Zkontrolujte si schránku i složku se spamem. " +
    "Odkaz platí 30 minut.",
  "auth.forgot.done": "Hotovo",
  "auth.forgot.failed": "E-mail se nepodařilo odeslat.",
  "auth.forgot.cancel": "Zrušit",

  "auth.reset.title": "Zvolte si nové heslo",
  "auth.reset.newPassword": "Nové heslo",
  "auth.reset.confirmPassword": "Nové heslo znovu",
  "auth.reset.submit": "Nastavit heslo",
  "auth.reset.saving": "Ukládám…",
  "auth.reset.done":
    "Heslo bylo změněno a z bezpečnostních důvodů jsme vás odhlásili na všech " +
    "zařízeních. Napište svůj e-mail a novým heslem vás přihlásíme.",
  "auth.reset.wrongEmail":
    "Přihlášení se nepovedlo. Zkontrolujte, jestli je to adresa, na kterou vám odkaz přišel.",
  "auth.reset.close": "Zavřít",
  "auth.reset.newLink": "Poslat nový odkaz",
  "auth.reset.signIn": "Přihlásit se",
  "auth.reset.failed": "Heslo se nepodařilo změnit.",
  "auth.reset.cancel": "Zrušit",

  // "obsahovat" takes the accusative and each noun inflects differently
  // ("velké písmeno" / "číslici"), which is exactly why these are whole
  // sentences rather than fragments dropped into a shared carrier.
  "auth.password.rules": "Aspoň 8 znaků, velké i malé písmeno a číslice.",
  "auth.password.tooLong": "Heslo může mít nejvýše 128 znaků.",
  "auth.password.needsUpper": "Heslo musí obsahovat velké písmeno.",
  "auth.password.needsLower": "Heslo musí obsahovat malé písmeno.",
  "auth.password.needsDigit": "Heslo musí obsahovat číslici.",
  "auth.password.mismatch": "Hesla se neshodují.",

  "auth.invite.title": "Vytvořte si účet",
  "auth.invite.body":
    "Dostali jste pozvánku do Mealbotu. Zvolte si níže přihlašovací údaje.",
  "auth.invite.email": "E-mail",
  "auth.invite.password": "Heslo",
  "auth.invite.confirmPassword": "Heslo znovu",
  "auth.invite.submit": "Vytvořit účet",
  "auth.invite.creating": "Vytvářím…",
  "auth.invite.cancel": "Zrušit",
  "auth.invite.needsSignIn":
    "Účet byl vytvořen, ale nepodařilo se vás automaticky přihlásit. " +
    "Přihlaste se prosím e-mailem a heslem, které jste si právě zvolili.",
  "auth.invite.signIn": "Přihlásit se",

  "auth.changeEmail.title": "Změna e-mailové adresy",
  "auth.changeEmail.body":
    "Napsali jste ji při registraci špatně, nebo používáte jinou? Zadejte " +
    "správnou adresu a potvrzovací odkaz pošleme na ni.",
  "auth.changeEmail.newEmail": "Nová e-mailová adresa",
  "auth.changeEmail.currentPassword": "Současné heslo",
  "auth.changeEmail.why":
    "Heslo po vás chceme proto, že kdo se dostane do vaší e-mailové schránky, " +
    "může si ho nechat obnovit.",
  "auth.changeEmail.submit": "Změnit adresu",
  "auth.changeEmail.changing": "Měním…",
  "auth.changeEmail.unchanged": "Tuto adresu už na účtu máte.",
  "auth.changeEmail.cancel": "Zrušit",
  "auth.changeEmail.doneTitle": "Zkontrolujte novou schránku",
  "auth.changeEmail.doneBody":
    "Váš účet teď používá {email}. Poslali jsme tam potvrzovací odkaz, " +
    "otevřete ho a změnu tím dokončíte. Od této chvíle se budete přihlašovat " +
    "novou adresou a na ostatních zařízeních jsme vás odhlásili.",
  "auth.changeEmail.done": "Hotovo",
  "auth.changeEmail.failed": "E-mailovou adresu se nepodařilo změnit.",
  "auth.changeEmail.invalidEmail": "Zadejte prosím platnou e-mailovou adresu.",
  "auth.changeEmail.rateLimited": "Příliš mnoho pokusů. Zkuste to prosím později.",

  "auth.changePassword.title": "Změna hesla",
  "auth.changePassword.body":
    "Změnou hesla se odhlásíte na ostatních zařízeních, na tomto ale zůstanete přihlášeni.",
  "auth.changePassword.currentPassword": "Současné heslo",
  "auth.changePassword.newPassword": "Nové heslo",
  "auth.changePassword.confirmPassword": "Nové heslo znovu",
  "auth.changePassword.submit": "Změnit heslo",
  "auth.changePassword.changing": "Měním…",
  "auth.changePassword.cancel": "Zrušit",
  "auth.changePassword.doneTitle": "Heslo bylo změněno",
  "auth.changePassword.doneBody":
    "Na tomto zařízení zůstáváte přihlášeni, na ostatních zařízeních jsme vás odhlásili.",
  "auth.changePassword.done": "Hotovo",
  "auth.changePassword.failed": "Heslo se nepodařilo změnit.",
  "auth.changePassword.rateLimited": "Příliš mnoho pokusů, počkejte prosím minutu a zkuste to znovu.",

  "auth.deleteAccount.title": "Smazání účtu",
  "auth.deleteAccount.body":
    "Je to trvalé a projeví se okamžitě. Nejde to vzít zpět a není žádná ochranná lhůta.",
  "auth.deleteAccount.pointData":
    "Vaše jídelníčky, recepty, kuchařka, lednice, zásoby spíže a předvolby se smažou.",
  "auth.deleteAccount.pointHousehold":
    "Vaše předvolby se smažou. Vaše domácnost si ponechá potvrzené jídelníčky, recepty, kuchařku, lednici a zásoby spíže. Vaše nepotvrzené návrhy se smažou. Plány vytvořené s vašimi dietami nebo alergiemi si ponechají jídla, ale přijdou o všechny údaje o dietách a alergiích.",
  "auth.deleteAccount.pointPeople":
    "Smaže se i\u00a0to, co jste vyplnili o\u00a0dětech a\u00a0hostech, pro které vaříte. Jejich jména a\u00a0věk ve vaší domácnosti zůstanou.",
  "auth.deleteAccount.pointCovering":
    "Ostatní v domácnosti používají Mealbot díky vašemu přístupu a s vaším účtem o něj přijdou.",
  "auth.deleteAccount.pointSubscription":
    "Předplatné se hned zruší. Zbytek už zaplaceného období se nevrací.",
  "auth.deleteAccount.pointApple":
    "Předplatné z\u00a0App Storu poběží dál a\u00a0my ho za vás zrušit nemůžeme. Apple vám ho bude účtovat, dokud ho {cancel}.",
  "auth.deleteAccount.pointAppleCancel": "nezrušíte ve svém účtu Apple",
  "auth.deleteAccount.pointInvoices":
    "Záznamy o fakturách zůstávají bez vazby na váš účet, ukládá nám to daňový zákon.",
  "auth.deleteAccount.pointBackups":
    "V zálohách databáze zůstanete až 14 dní, pak se zálohy samy smažou.",
  "auth.deleteAccount.exportFirst":
    "Jestli chcete něco z účtu mít u sebe, stáhněte si nejdřív svoje data. Potom už to nepůjde.",
  "auth.deleteAccount.currentPassword": "Současné heslo",
  "auth.deleteAccount.submit": "Smazat můj účet",
  "auth.deleteAccount.deleting": "Mažeme…",
  "auth.deleteAccount.done": "Váš účet je smazaný.",
  "auth.deleteAccount.cancel": "Zrušit",
  "auth.deleteAccount.failed": "Účet se nepodařilo smazat",
  "auth.deleteAccount.rateLimited":
    "Příliš mnoho pokusů. Počkejte prosím minutu a zkuste to znovu.",

  // Instrumental case after "Souhlasím s" — see the file header.
  "auth.acceptTerms": "Je mi alespoň 18 let a souhlasím s {terms} a {privacy}.",
  "auth.acceptTerms.termsLink": "Podmínkami služby",
  "auth.acceptTerms.privacyLink": "Zásadami ochrany osobních údajů",

  // ─── Souhlas se zpracováním údajů o stravě (HealthConsentCheckbox) ────────
  "healthConsent.label":
    "Souhlasím, aby Mealbot údaje, které zadám (typy stravy, alergie a suroviny k vynechání), používal ke generování a kontrole jídelníčků a receptů pro mě a pro lidi, pro které vařím, za tímto účelem je předával společnostem Google a OpenAI (obě je mohou zpracovávat i mimo EU, včetně USA) a zobrazoval je členům mé domácnosti. Tyto údaje mohou vypovídat o zdraví nebo náboženském vyznání, mém i těchto lidí. Souhlas mohu kdykoli odvolat v Nastavení. Více v {privacy}.",
  "healthConsent.privacyLink": "Zásadách ochrany osobních údajů",
  "healthConsent.note":
    "Potřeby jiných lidí zadávejte jen s jejich souhlasem, nebo pokud jste jejich rodič či zákonný zástupce nebo vám to rodič dovolil. Bez tohoto souhlasu můžete jídelníčky generovat dál, jen bez těchto omezení. Lidi, u kterých jste nějaké omezení uložili, do nich ale nezařadíte.",
  "healthConsent.failed": "Souhlas se nepodařilo uložit. Zkuste to prosím znovu.",
  "healthConsent.stale": "Text souhlasu se mezitím změnil. Obnovte prosím stránku.",

  // ─── Aplikace se ptá před AI (AskBeforeAi) ────────────────────────────────
  // Věcně totéž co cs/privacy.html, „Vaše údaje o stravě předáváme společnosti
  // Google a někdy také OpenAI“; viz en.ts.
  "aiAsk.title": "Mealbot používá AI od Googlu a\u00a0OpenAI",
  "aiAsk.does":
    "AI vám píše jídelníčky a\u00a0recepty, čte účtenky a\u00a0fotky jídla, které naskenujete, a\u00a0třídí vaši zpětnou vazbu.",
  "aiAsk.sent": "Proto Googlu a\u00a0někdy i\u00a0OpenAI posíláme:",
  "aiAsk.sentPlan":
    "co zadáte pro jídelníček nebo recept, třeba chutě, pro kolik lidí vaříte, věkovou skupinu nejmladšího dítěte a\u00a0co máte v\u00a0lednici, názvy jídel z\u00a0posledních jídelníčků, a\u00a0když vám v\u00a0receptu něco chybí, tak i\u00a0ten recept a\u00a0zásoby vaší spíže",
  "aiAsk.sentScan": "účtenky, fotky a\u00a0zkopírovaný text, které skenujete",
  "aiAsk.sentFeedback": "text vaší zpětné vazby",
  "aiAsk.anthropic": "Text zpětné vazby čte i\u00a0AI od Anthropicu, ale jen když to ve formuláři dovolíte.",
  "aiAsk.identity": "Vaše jméno ani e-mailovou adresu k\u00a0tomu nikdy nepřidáváme.",
  "aiAsk.health":
    "Typy stravy, alergie a\u00a0suroviny, kterým se chcete vyhnout, posíláme jen se samostatným souhlasem: vaším, nebo toho člena domácnosti, který je uložil.",
  "aiAsk.healthWhen": "Požádáme vás o\u00a0něj, až něco z\u00a0toho poprvé zadáte.",
  "aiAsk.more": "Více v\u00a0{privacy}.",
  "aiAsk.more.privacyLink": "Zásadách ochrany osobních údajů",
  "aiAsk.needed":
    "Bez vašeho souhlasu tu Mealbot nenapíše jídelníček ani recept, nepřečte fotky a\u00a0nepřijme zpětnou vazbu. Zbytek funguje a\u00a0zeptáme se znovu, až budete něco z\u00a0toho chtít.",
  "aiAsk.withdraw": "Souhlas můžete později vzít zpět tím, že se odhlásíte.",
  "aiAsk.agree": "Souhlasím a\u00a0pokračuji",
  "aiAsk.later": "Teď ne",
  "aiAsk.declined": "Nic jsme neodeslali. Tohle potřebuje váš souhlas s\u00a0použitím AI.",

  "auth.closedAlpha": "Toto je uzavřená alfa verze. O přístup si napište na {supportEmail}.",

  // ─── Email verification banner ────────────────────────────────────────────
  "verify.title": "Potvrďte svou e-mailovou adresu",
  "verify.body":
    "{title}, abyste mohli začít vytvářet jídelníčky. Odkaz jsme poslali na {email}. Zkontrolujte doručenou poštu (i spam).",
  "verify.sent": "Odesláno ✓",
  "verify.sending": "Odesílání…",
  "verify.resend": "Poslat odkaz znovu",
  "verify.resendHintLabel": "O starších odkazech",
  "verify.resendHint":
    "Každé nové odeslání zruší předchozí odkazy, takže funguje jen odkaz z nejnovějšího e-mailu.",
  "verify.wrongAddress": "Špatná adresa?",
  "verify.resendFailed": "Odeslání se teď nepovedlo. Zkuste to prosím za minutu.",
  "verify.cardTitle": "Potvrďte e-mail, než vytvoříte první jídelníček",
  "verify.cardSentTo": "Odkaz jsme poslali na {email}.",
  "verify.cardSpam": "Podívejte se i\u00a0do spamu.",
  "verify.cardResend": "Poslat znovu",

  // ─── Policy-change banner (TermsUpdateBanner) ─────────────────────────────
  "termsUpdate.title": "Změnili jsme zásady ochrany osobních údajů a obchodní podmínky",
  // Genitive, to follow "celé znění": the labels are inflected for this sentence.
  "termsUpdate.readFull": "Přečtěte si celé znění {privacy} a {terms}.",
  "termsUpdate.readFull.privacy": "zásad ochrany osobních údajů",
  "termsUpdate.readFull.terms": "obchodních podmínek",
  "termsUpdate.continuing":
    "Pokud budete Mealbot používat dál, platí pro vás aktualizované podmínky.",
  "termsUpdate.disagree":
    "Pokud s nimi nesouhlasíte, můžete kdykoli zrušit předplatné nebo smazat svůj účet.",
  "termsUpdate.agree": "Souhlasím",
  "termsUpdate.saving": "Ukládání…",
  "termsUpdate.failed": "Uložení se nepovedlo. Zkuste to prosím znovu.",
  "termsUpdate.stale":
    "Dokumenty se mezitím znovu změnily. Přečtěte si prosím aktualizované shrnutí.",

  // ─── Confirmation-link toast (VerifyEmailHandler) ─────────────────────────
  "verifyToast.confirmed": "✅ E-mail je potvrzený, máte hotovo.",
  "verifyToast.confirmedLoggedOut": "✅ E-mail potvrzen. Přihlaste se tady, nebo se vraťte tam, kde jste se registrovali.",
  "verifyToast.alreadyUsed": "✅ Tento odkaz už byl použit. Váš e-mail je potvrzený.",
  // No button name: the banner and the first-run screen call it differently.
  "verifyToast.invalid":
    "Tento potvrzovací odkaz je neplatný nebo mu vypršela platnost. Nechte si poslat nový z upozornění nahoře na stránce.",
  "verifyToast.invalidLoggedOut":
    "Tento potvrzovací odkaz je neplatný nebo mu vypršela platnost. Přihlaste se a nechte si poslat nový.",
  "toast.dismiss": "Zavřít",

  // ─── Settings modal ───────────────────────────────────────────────────────
  "settings.loading": "Načítání...",
  "settings.saveFailed": "Nastavení se nepodařilo uložit. Zkuste to prosím znovu.",
  "settings.emailAddress": "E-mailová adresa",
  "settings.changeEmail": "Změnit",
  "settings.changeEmailHintLabel": "Co způsobí změna e-mailu",
  "settings.changeEmailHint":
    "Dokud novou adresu nepotvrdíte, nemůžete vytvářet nové jídelníčky a recepty ani skenovat. Na ostatních zařízeních vás navíc odhlásíme.",
  "settings.changePassword": "Změnit heslo",
  "settings.yourData": "Vaše data",
  // Settings screen (boards P-Settings, D-Settings).
  "settings.saved": "Uloženo",
  "settings.back": "Zpět",
  "settings.backToIndex": "Zpět na nastavení",
  "settings.sections": "Oddíly nastavení",
  "settings.group.cooking": "Vaření a domácnost",
  "settings.group.account": "Účet a\u00a0předplatné",
  "settings.group.app": "Aplikace",
  "settings.section.preferences": "Předvolby",
  "settings.section.health": "Údaje o dietách a\u00a0alergiích",
  "settings.section.account": "Účet",
  "settings.section.feedback": "Zpětná vazba",
  "settings.section.language": "Jazyk aplikace",
  "settings.section.pantry": "Spíž",
  "settings.section.nutrition": "Výživové hodnoty",
  "settings.summary.on": "{name}: zapnuto",
  "settings.summary.off": "{name}: vypnuto",
  "settings.summary.onScreen": "Na obrazovce",
  "settings.preferencesText": "Podle nich Mealbot vytváří jídla a ukazuje lednici a nákup.",
  "settings.summary.pantry_one": "{count} položka, nikdy na nákupním seznamu",
  "settings.summary.pantry_few": "{count} položky, nikdy na nákupním seznamu",
  "settings.summary.pantry_many": "{count} položky, nikdy na nákupním seznamu",
  "settings.summary.pantry_other": "{count} položek, nikdy na nákupním seznamu",
  "settings.summary.household_one": "{count} člen",
  "settings.summary.household_few": "{count} členové",
  "settings.summary.household_many": "{count} člena",
  "settings.summary.household_other": "{count} členů",
  "settings.summary.healthOn": "Souhlas udělen {date}",
  "settings.summary.healthGiven": "Souhlas udělen",
  "settings.summary.healthNone": "Souhlas neudělen",
  "settings.summary.healthRenew": "Souhlas je třeba obnovit",
  "settings.summary.data": "Stáhnout data, smazat účet",
  "settings.summary.account": "{email}, heslo",
  "settings.summary.unitsMetric": "metrické jednotky",
  "settings.summary.unitsImperial": "imperiální jednotky",
  "settings.summary.unitsNone": "jednotky podle jazyka",
  "settings.section.subscription": "Předplatné",
  "settings.subscription.summary.trial": "Zkušební období",
  "settings.subscription.summary.trialDaysLeft_one": "Zkušební období, zbývá {count} den",
  "settings.subscription.summary.trialDaysLeft_few": "Zkušební období, zbývají {count} dny",
  "settings.subscription.summary.trialDaysLeft_many": "Zkušební období, zbývá {count} dne",
  "settings.subscription.summary.trialDaysLeft_other": "Zkušební období, zbývá {count} dní",
  "settings.subscription.summary.monthlyRenews": "Měsíčně, obnovuje se {date}",
  "settings.subscription.summary.annualRenews": "Ročně, obnovuje se {date}",
  "settings.subscription.summary.activeRenews": "Aktivní, obnovuje se {date}",
  "settings.subscription.summary.active": "Aktivní",
  "settings.subscription.summary.endsOn": "Zrušeno, končí {date}",
  "settings.subscription.summary.canceled": "Zrušeno",
  "settings.subscription.summary.pastDue": "Platba neproběhla, aktualizujte kartu",
  "settings.subscription.summary.trialRefused": "Karta už zkušební období využila",
  "settings.subscription.summary.none": "Bez předplatného",
  "settings.subscription.summary.comped": "Přístup zdarma",
  "settings.subscription.summary.compedBilled": "Zdarma, předplatné stále běží",
  "settings.subscription.summary.household": "V\u00a0rámci domácnosti",
  "settings.subscription.summary.notNeeded": "Předplatné není potřeba",
  "settings.subscription.summary.appleRenews": "App Store, obnovuje se {date}",
  "settings.subscription.summary.appleEnds": "App Store, končí {date}",
  "settings.subscription.summary.appleFailed": "Platba v\u00a0App Storu neproběhla",
  "settings.subscription.apple.renews": "Předplatné z\u00a0App Storu se obnovuje {date}.",
  "settings.subscription.apple.ends": "Předplatné z\u00a0App Storu je zrušené a\u00a0končí {date}.",
  "settings.subscription.apple.failed": "Platba za předplatné z\u00a0App Storu neprošla.",
  "settings.subscription.apple.comped":
    "Přístup máte zdarma, ale předplatné z\u00a0App Storu pořád běží a\u00a0Apple vám ho {date} znovu naúčtuje.",
  "settings.subscription.apple.note": "Předplatné vám účtuje Apple. Změníte nebo zrušíte ho ve svém účtu Apple.",
  "settings.subscription.apple.manage": "Otevřít můj účet Apple",
  "settings.subscription.apple.fixPayment": "Opravit platbu u\u00a0Apple",
  "settings.subscription.summary.googleRenews": "Google Play, obnovuje se {date}",
  "settings.subscription.summary.googleEnds": "Google Play, končí {date}",
  "settings.subscription.summary.googleFailed": "Platba v\u00a0Google Play neproběhla",
  "settings.subscription.google.renews": "Předplatné z\u00a0Google Play se obnovuje {date}.",
  "settings.subscription.google.ends": "Předplatné z\u00a0Google Play je zrušené a\u00a0končí {date}.",
  "settings.subscription.google.failed": "Platba za předplatné z\u00a0Google Play neprošla.",
  "settings.subscription.google.comped":
    "Přístup máte zdarma, ale předplatné z\u00a0Google Play pořád běží a\u00a0Google vám ho {date} znovu naúčtuje.",
  "settings.subscription.google.note": "Předplatné vám účtuje Google. Změníte nebo zrušíte ho v\u00a0Google Play.",
  "settings.subscription.google.manage": "Otevřít Google Play",
  "settings.subscription.google.fixPayment": "Opravit platbu v\u00a0Google Play",
  "settings.subscription.comped": "Přístup máte zdarma, nic neplatíte.",
  "settings.subscription.household": "Přístup pro celou vaši domácnost má {email}, takže nic neplatíte.",
  "settings.subscription.notNeeded": "Váš účet má plný přístup i\u00a0bez předplatného.",
  "settings.subscription.confirmFirst": "Nejdřív potvrďte svou e-mailovou adresu.",
  "settings.subscription.invoices": "Zobrazit moje faktury",
  "settings.subscription.portalNote":
    "Předplatné, faktury a\u00a0platební kartu spravujete na zabezpečené stránce Stripe.",
  "settings.summary.feedbackNoReward": "Nahlaste chybu nebo navrhněte vylepšení",
  "settings.summary.feedback": "Sleva 1 € za přijaté hlášení, až 3 € měsíčně",
  "staples.remove": "Odebrat {name}",
  "staples.loadFailed": "Zásoby spíže se nepodařilo načíst: {message}",
  "prefs.groupRecipes": "Recepty",
  "prefs.groupFridge": "Lednice a nákup",
  "eaters.title": "Kdo bude jíst",
  "eaters.titleRepeat": "Pro koho zopakovat jídelníček",
  "eaters.hintLabel": "Jak se vaří pro víc lidí",
  "eaters.hint":
    "Jídla se uvaří pro všechny, kdo jsou tu zaškrtnutí, s jejich uloženými dietami, alergiemi a surovinami k vynechání a s tím, co vyberete níže. Najdete je v Nastavení v části Domácnost. Zaškrtnutý vždy zůstane aspoň jeden člověk a koho odškrtnete, to si zařízení pamatuje.",
  "eaters.hintRepeat":
    "Opakovaný jídelníček se zkopíruje pro všechny, kdo jsou tu zaškrtnutí. Jeho jídla se zkontrolují podle jejich uložených alergií a dětské stravy, a pokud některé nevyhovuje, kopie se odmítne. Najdete je v Nastavení v části Domácnost. Zaškrtnutý vždy zůstane aspoň jeden člověk a koho odškrtnete, to si zařízení pamatuje.",
  "eaters.you": "{email} (vy)",
  "eaters.summaryTitle": "Jejich uložené diety a alergie, přidané k tomu, co vyberete níže:",
  "eaters.summaryTitleRepeat": "Jejich uložené diety a alergie, pro které se kopie vytvoří:",
  "eaters.summaryDiets": "Diety: {list}",
  "eaters.summaryAllergies": "Alergie: {list}",
  "eaters.summaryTraces": "I stopy: {list}",
  "eaters.summaryAvoid": "Vynechat: {list}",
  "eaters.summaryNone": "Zaškrtnutí lidé nemají uložené žádné diety ani alergie.",
  "eaters.babyFood": "Dětská strava platí pro každé jídlo a pro všechny, kdo jedí, ne jen pro jednoho člověka.",
  "eaters.smallChild": "Jídlo se kontroluje i podle toho, co nemá dostat dítě do pěti let, třeba celé ořechy.",
  "eaters.baby": "{name}: když zaškrtnete miminko, uvaří se všechno jako dětská strava, pro všechny.",
  "eaters.babyRepeat": "{name}: když zaškrtnete miminko, půjde zkopírovat jen jídelníček s dětskou stravou.",
  "eaters.tooYoung": "{name}: od {date} půjde zaškrtnout, pro dítě mladší než půl roku jídla neplánujeme.",
  "eaters.unknown":
    "{name}: zatím nikdo nevyplnil, čemu se vyhnout. Doplňte to v Nastavení v části Domácnost, nebo zrušte zaškrtnutí.",
  "eaters.needsYourConsentFor":
    "{name}: co jste tu uložili, se použije jen s vaším souhlasem. Zaškrtněte políčko se souhlasem níže, nebo zrušte zaškrtnutí u této osoby.",
  "eaters.needsConsentFor":
    "{name}: kdo vyplnil, čemu se vyhnout, zatím nepotvrdil souhlas s použitím. Zrušte zaškrtnutí, nebo požádejte o potvrzení v Nastavení.",
  "eaters.people": "Děti a hosté, pro které vaříte",
  "eaters.notCookedFor": "Nevaří se pro: {list}.",
  "eaters.needsYourConsent":
    "Vaše uložené diety a alergie se použijí jen s vaším souhlasem: zaškrtněte políčko se souhlasem níže, nebo zrušte zaškrtnutí u sebe a vařte bez nich.",
  "eaters.needsConsent":
    "U {email} chybí potvrzený souhlas s použitím diet a alergií. Zrušte zaškrtnutí, chcete-li vařit bez nich, nebo požádejte o potvrzení v Nastavení.",
  "household.title": "Domácnost",
  "household.hint":
    "Všichni v domácnosti sdílejí jednu lednici, zásoby spíže, potvrzené plány a kuchařku a vidí navzájem své uložené diety a alergie. Plány vytvořené dřív, než se někdo připojil, s jeho dietami a alergiemi nepočítají. Každý má dál svůj vlastní účet a jedno předplatné platí pro všechny.",
  "household.members": "Členové",
  "household.you": "{email} (vy)",
  "household.inviteEmail": "E-mail toho, koho zvete",
  "household.inviteButton": "Vytvořit pozvánku",
  "household.inviting": "Vytvářím…",
  "household.full": "Tato domácnost je plná ({maximum} členů).",
  "household.codeFor": "Pozvánka pro {email}",
  "household.codeLabel": "Odkaz s pozvánkou",
  "household.codeNote":
    "Tento odkaz pošlete sami. Otevře Mealbot, kde se pozvaný přihlásí nebo si založí účet na tuto adresu a připojí se. Vlastní předplatné nepotřebuje, jedno platí pro celou domácnost. Odkaz platí jednou, do {date}. Znovu ho už neuvidíte.",
  "household.copy": "Kopírovat",
  "household.share": "Sdílet",
  "household.shareText": "Připojte se k mé domácnosti v Mealbotu:",
  "household.copied": "Zkopírováno",
  "household.openInvites": "Otevřené pozvánky",
  "household.inviteUntil": "{email}, do {date}",
  "household.revoke": "Zrušit",
  "household.joinTitle": "Připojit se k domácnosti",
  "household.joinHint":
    "Otevřete pozvánku, kterou vám někdo z té domácnosti poslal, nebo ji vložte sem. Jedno předplatné platí pro celou domácnost, takže když ho někdo z ní má, vy už vlastní nepotřebujete. Vaše potvrzené plány, kuchařka, lednice, zásoby spíže a lidé, pro které vaříte, půjdou s vámi a zůstanou tam, i když později odejdete. Nepotvrzené návrhy se smažou.",
  "household.joinInvited":
    "Někdo vás zve do společné domácnosti. Jedno předplatné platí pro celou domácnost, takže když ho někdo z ní má, vy už vlastní nepotřebujete. Vaše potvrzené plány, kuchařka, lednice, zásoby spíže a lidé, pro které vaříte, půjdou s vámi a zůstanou tam, i když později odejdete. Nepotvrzené návrhy se smažou.",
  "household.joinCode": "Pozvánka",
  "household.joinButton": "Připojit se",
  "household.joining": "Připojuji…",
  "household.leave": "Odejít z domácnosti",
  "household.leaveConfirm":
    "Dostanete vlastní domácnost s prázdnou lednicí. Potvrzené plány, kuchařka, lednice a zásoby spíže zůstanou tady. Vaše nepotvrzené návrhy se smažou a vaše diety a alergie se z plánů, které tu necháte, odeberou. Uložený profil vám zůstane.",
  "household.leaveCovered": "Přístup, který má {email}, pro vás přestane platit.",
  "household.leaveCovering": "Svůj přístup si necháte, ale ostatním přestane platit.",
  "household.leaveButton": "Odejít",
  "household.leaving": "Odcházím…",
  "household.cancel": "Zrušit",
  "household.failed": "Něco se nepovedlo. Zkuste to prosím znovu.",
  "household.rateLimited": "Příliš mnoho pokusů. Počkejte prosím minutu a zkuste to znovu.",
  "household.loadFailed": "Domácnost se nepodařilo načíst.",
  "household.profileTitle": "Vaše uložené diety a alergie",
  "household.profileHintLabel": "K čemu slouží uložené diety a alergie",
  "household.profileHint":
    "Plány pro sdílenou domácnost se vaří pro všechny, kdo jedí, s uloženými dietami, alergiemi a surovinami k vynechání každého z nich. Ostatní v domácnosti vidí, co si tu uložíte. Dokud vaříte jen pro sebe, počítá se jen to, co zadáte před generováním.",
  "household.profileSaving": "Ukládám…",
  "household.profileSaved": "Uloženo.",
  "household.profileSavedOn": "Naposledy uloženo {date}.",
  "household.profileRemove": "Smazat uložené diety a alergie",
  "household.profileRemoveConfirm":
    "Vaše uložené diety a alergie se smažou. Plány, které už vznikly, si ponechají to, s čím byly vytvořené; chcete-li to odebrat i z nich, odvolejte svůj souhlas v Nastavení v části Údaje o dietách a\u00a0alergiích.",
  "household.profileRemoveButton": "Smazat",
  "household.profileRemoving": "Mažu…",
  "household.profileFailed": "Diety a alergie se nepodařilo uložit. Zkuste to prosím znovu.",
  "household.profileLoadFailed": "Uložené diety a alergie se nepodařilo načíst.",

  // Lidé bez účtu (docs/who-we-cook-for.md)
  "notChecked.yours": "Diety a\u00a0alergie, které jste uložili, teď nepoužíváme, protože se změnil text souhlasu.",
  "notChecked.confirm": "Potvrdit znovu",
  "notChecked.others": "Čemu se mají vyhnout tito lidé, nevíme, nebo to teď nemůžeme použít: {list}.",
  "notChecked.settings": "Zobrazit v\u00a0Nastavení",
  "household.memberNeedsConsent":
    "Uložené diety a\u00a0alergie tohoto člena se nepoužívají, dokud nepotvrdí souhlas ve svém Nastavení v\u00a0části Údaje o\u00a0dietách a\u00a0alergiích.",
  "people.title": "Pro koho vaříte",
  "people.hintLabel": "Kdo sem patří",
  "people.hint":
    "Děti, babička nebo hosté: každý, pro koho vaříte a kdo nemá vlastní účet. Vidí je všichni ve vaší domácnosti.",
  "people.add": "Přidat osobu",
  "people.full": "Víc lidí už sem uložit nejde ({maximum}).",
  "people.adult": "dospělý člověk",
  "people.newborn": "méně než měsíc",
  "people.months_one": "{count}\u00a0měsíc",
  "people.months_few": "{count}\u00a0měsíce",
  "people.months_many": "{count}\u00a0měsíce",
  "people.months_other": "{count}\u00a0měsíců",
  "people.years_one": "{count}\u00a0rok",
  "people.years_few": "{count}\u00a0roky",
  "people.years_many": "{count}\u00a0roku",
  "people.years_other": "{count}\u00a0let",
  "people.nothing": "Bez diet a\u00a0alergií.",
  "people.gone": "Tuto osobu mezitím odebral někdo jiný.",
  "people.unknown": "Doplňte, co nesmí jíst.",
  "people.hidden":
    "Co nesmí jíst, vyplnil jiný člen domácnosti. Uvidíte to, až znovu potvrdí svůj souhlas.",
  "people.startAgain": "Smazat a vyplnit znovu",
  "people.startAgainConfirm":
    "Co tam je vyplněné, se smaže natrvalo a předem to tu neuvidíte. Než to někdo vyplní znovu, nebudeme vědět, co tato osoba nesmí jíst.",
  "people.edit": "Upravit",
  "people.editNamed": "Upravit: {name}",
  "people.remove": "Odebrat",
  "people.removeNamed": "Odebrat: {name}",
  "people.removeConfirm": "Hotové plány zůstanou tak, jak vznikly.",
  "people.name": "Jméno",
  "people.nameNote": "Stačí přezdívka. Vidí ji jen vaše domácnost.",
  "people.kind": "Dospělý, nebo dítě",
  "people.adultChoice": "Dospělý",
  "people.adultHint": "Na věk se neptáme.",
  "people.child": "Dítě",
  "people.childHint": "Co dítě smí jíst, záleží na věku.",
  "people.month": "Měsíc narození",
  "people.year": "Rok narození",
  "people.mustAvoid": "Co nesmí jíst",
  "people.nothingNote": "Když nic nevyberete a zaškrtnete potvrzení níže, počítáme s tím, že žádnou dietu ani alergii nemá.",
  "people.vouchChild": "Jsem rodič nebo zákonný zástupce dítěte, nebo s uložením souhlasil jeho rodič.",
  "people.vouchAdult": "Tato osoba ví, že to o ní ukládám, a souhlasí s tím.",
  "people.save": "Uložit",
  "people.along": "Kdo jde s vámi?",
  "people.alongNote":
    "Co jste o nich vyplnili vy, odejde s těmi, které berete s sebou, a u ostatních se smaže. Co vyplnili ostatní, zůstane tady. Jména a věk tu zůstanou taky.",
  "phoneHealth.apple.title": "Aplikace Zdraví",
  "phoneHealth.google.title": "Health Connect",
  "phoneHealth.alone": "Každý přepínač funguje sám za sebe.",
  "phoneHealth.apple.switch": "Přidávat uvařená jídla do aplikace Zdraví",
  "phoneHealth.google.switch": "Přidávat uvařená jídla do Health Connect",
  "phoneHealth.off":
    "Nic nového se nepřidává. Jídla přidaná dřív tam zůstanou, dokud u\u00a0nich označení Uvařeno nezrušíte.",
  "phoneHealth.apple.text":
    "Když označíte jídlo jako uvařené, Mealbot přidá jednu jeho porci do aplikace Zdraví od Applu: energii, bílkoviny, tuky a\u00a0sacharidy. Když označení na stejném iPhonu zrušíte, záznam zmizí. Jídla s\u00a0neúplnými údaji se nepřidávají. Mealbot z\u00a0aplikace Zdraví nic nečte.",
  "phoneHealth.google.text":
    "Když označíte jídlo jako uvařené, Mealbot přidá jednu jeho porci do Health Connect: energii, bílkoviny, tuky a\u00a0sacharidy. Když označení na stejném telefonu zrušíte, záznam zmizí. Jídla s\u00a0neúplnými údaji se nepřidávají. Mealbot z\u00a0Health Connect nic nečte.",
  "phoneHealth.apple.change":
    "Poprvé se vás iPhone zeptá. Pokud jste to odmítli a\u00a0chcete to povolit, otevřete aplikaci Zdraví, klepněte na svůj profil, pak na Aplikace a\u00a0na Mealbot.",
  "phoneHealth.google.change":
    "Poprvé se vás telefon zeptá. Pokud jste to odmítli a\u00a0chcete to povolit, vyhledejte v\u00a0nastavení telefonu Health Connect a\u00a0otevřete Oprávnění aplikací a\u00a0Mealbot.",
  "phoneHealth.apple.added":
    "Jedna porce tohoto jídla je teď v\u00a0aplikaci Zdraví. Mealbot ji tam přidá pokaždé, když označíte jídlo jako uvařené. Vypnout to můžete v\u00a0Nastavení, v\u00a0oddílu Výživové hodnoty.",
  "phoneHealth.google.added":
    "Jedna porce tohoto jídla je teď v\u00a0Health Connect. Mealbot ji tam přidá pokaždé, když označíte jídlo jako uvařené. Vypnout to můžete v\u00a0Nastavení, v\u00a0oddílu Výživové hodnoty.",
  "settings.healthConsent.givenOn":
    "Dne {date} jste souhlasili se zpracováním typů stravy, alergií a surovin k vynechání, které zadáte.",
  "settings.healthConsent.given":
    "Souhlasili jste se zpracováním typů stravy, alergií a surovin k vynechání, které zadáte.",
  "settings.healthConsent.none":
    "Se zpracováním typů stravy, alergií ani surovin, kterým se chcete vyhnout, jste zatím nesouhlasili. Mealbot se zeptá, až je přidáte, nebo můžete souhlas udělit zde.",
  "settings.healthConsent.changed":
    "Text souhlasu se od té doby změnil. Dokud ho nepotvrdíte znovu, uložené diety a\u00a0alergie nepoužíváme.",
  "settings.healthConsent.withdraw": "Odvolat souhlas",
  "settings.healthConsent.confirmPeople":
    "Smaže se i\u00a0to, co jste vyplnili o\u00a0dětech a\u00a0hostech, pro které vaříte. Dokud to někdo nevyplní znovu, nepůjde pro ně vařit.",
  "settings.healthConsent.confirm":
    "Odvoláním souhlasu se smažou vaše uložené typy stravy, alergie a suroviny, kterým se chcete vyhnout. Jídelníčky, které s nimi počítaly, přijdou o všechny údaje o stravě a alergiích, i o ty od ostatních. Jídla v nich zůstanou, ale už je nepůjde kontrolovat na alergie, přegenerovat ani zopakovat. Chcete souhlas odvolat?",
  "settings.healthConsent.confirmButton": "Odvolat",
  "settings.healthConsent.withdrawing": "Odvolávám…",
  "settings.healthConsent.cancel": "Zrušit",
  "settings.healthConsent.failed": "Souhlas se nepodařilo odvolat. Zkuste to prosím znovu.",
  "settings.exportData": "⬇️ Stáhnout moje data",
  "settings.exporting": "Připravujeme…",
  "settings.exportFailed": "Export dat se nepodařilo připravit",
  "settings.exportRateLimited":
    "O tohle jste už párkrát žádali. Zkuste to prosím později.",
  "settings.deleteAccount": "Smazat můj účet",
  "settings.sendFeedback": "💬 Poslat zpětnou vazbu",
  "settings.feedbackHintText":
    "Za každé přijaté hlášení chyby nebo návrh funkce získáte slevu 1 €, nejvýš 3 € měsíčně. Objeví se jako kredit „Feedback reward“ na příští faktuře, takže ho můžete dostat, jen když máte vy nebo někdo z vaší domácnosti měsíční tarif (předplatné nebo zkušební dobu). Roční tarify už jsou zlevněné.",

  // ─── První spuštění: Welcome (board P-Welcome) ────────────────────────────
  "tastes.newTitle": "Vaše chutě",
  "tastes.close": "Zavřít",
  "tastes.newLead": "Tohle jsme se vás při registraci ještě neptali. Odpovídat nemusíte a\u00a0kdykoli to změníte v\u00a0Předvolbách.",
  "tastes.step": "Vaše chutě, {n} ze {total}",
  "tastes.lead": "Vyberte, co vám chutná, nebo připište vlastní. Mealbot to občas uvaří a\u00a0přidá jídla v\u00a0podobném duchu.",
  "tastes.breakfasts.title": "Co rádi snídáte?",
  "tastes.breakfasts.examples":
    "míchaná vajíčka, ovesná kaše, jogurt s müsli, chléb se sýrem a šunkou, chléb s pomazánkou, palačinky, lívance, tvaroh s ovocem, vejce natvrdo, sladké pečivo",
  "tastes.lunches.title": "Co rádi obědváte?",
  "tastes.lunches.examples":
    "kuře s rýží, těstoviny, řízek, guláš, svíčková, rizoto, ryba s bramborami, polévka, čočka, velký salát",
  "tastes.dinners.title": "Co rádi večeříte?",
  "tastes.dinners.examples":
    "pizza, zapékané brambory, omeleta, polévka, kari, tortilla, burger, salát, zapékané těstoviny, pečená zelenina",
  "tastes.likes.title": "Jaké kuchyně vám chutnají?",
  "tastes.likes.examples":
    "česká klasika, italská kuchyně, asijská kuchyně, indická kuchyně, mexická kuchyně, středomořská kuchyně, francouzská kuchyně, řecká kuchyně, jídla jako z restaurace, poctivá domácí jídla, lehčí jídla, pikantní jídla, hodně zeleniny, hodně masa, jídla bez masa, rychlá jídla, jídla pro děti",
  "tastes.dietsElsewhere": "Diety a\u00a0alergie sem nepište. Nastavíte je při tvorbě jídelníčku a\u00a0platí pro každé jídlo.",
  "tastes.none": "Zatím nic nevybráno",
  "tastes.own": "Něco jiného",
  "tastes.add": "Přidat",
  "tastes.full": "Máte vybráno {max}, víc se jich do jednoho seznamu nevejde.",
  "tastes.next": "Dál",
  "tastes.done": "Hotovo",
  "tastes.back": "Zpět",
  "tastes.skip": "Přeskočit otázky",
  "tastes.failed": "Odpovědi se nepodařilo uložit. Zkuste to znovu.",
  "tastes.link": "Oblíbená jídla nastavíte v\u00a0Předvolbách",
  "prefs.tastes": "Co rádi jíte",
  "prefs.tastesHint": "Mealbot na to myslí v\u00a0každém jídelníčku, který vytvoříte. Nikdo jiný z\u00a0domácnosti to neuvidí.",

  "welcome.eyebrow": "Vítejte v\u00a0Mealbotu",
  "welcome.title": "Čím začneme?",
  "welcome.fridgeEmpty": "Lednice je zatím prázdná.",
  "welcome.cooksFromHome": "Mealbot vaří z\u00a0toho, co máte doma, takže nejvíc pomůže začít nákupem.",
  "welcome.recommended": "Doporučujeme",
  "welcome.scanTitle": "Naskenovat nákup",
  "welcome.scanPhoto": "Vyfoťte účtenku nebo potraviny.",
  "welcome.scanReview": "Položky zkontrolujete a\u00a0přidáte do lednice.",
  "welcome.cookTitle": "Rovnou vymyslet jídlo",
  "welcome.cookOne": "Jeden recept na teď podle toho, na co máte chuť.",
  "welcome.cookLater": "Lednici doplníte později.",
  "welcome.prefsWhat": "Země, styl kuchyně, jednotky",
  "welcome.prefsAction": "Nastavit předvolby",

  // ─── Preferences form ─────────────────────────────────────────────────────
  "prefs.country": "Země",
  "prefs.countryHint": "Používá se pro dostupnost surovin a regionální recepty",
  "prefs.countryNone": "Nevybráno",
  "prefs.countryInvalid": "Vyberte zemi ze seznamu.",

  "prefs.cuisineStyle": "Styl kuchyně",
  "prefs.traditional": "Tradiční",
  "prefs.experimental": "Experimentální",
  "prefs.traditionalHint": "Osvědčená jídla vaší země a\u00a0kuchyní, které máte rádi",
  "prefs.experimentalHint": "Nápadité kombinace, fusion kuchyně a nové techniky",

  "prefs.units": "Jednotky v postupu",
  "prefs.unitsMetric": "Metrické",
  "prefs.unitsImperial": "Imperiální",
  "prefs.unitsNone": "Podle mého jazyka",
  "prefs.unitsMetricHint": "Gramy, mililitry a °C v postupu vaření, malá množství na lžíce a špetky",
  "prefs.unitsImperialHint": "Šálky, unce a °F v postupu vaření",
  "prefs.unitsNoneHint": "Jednotky obvyklé pro váš jazyk a zemi",

  "prefs.includeSpices": "Zahrnout koření do nákupního seznamu",
  "prefs.includeSpicesHint":
    "Jen dochucovadla (sůl, pepř, bylinky). Když je volba vypnutá, nové jídelníčky je nedají na nákupní seznam ani je neodečtou z lednice (v postupu zůstávají). Na potraviny, které máte doma vždy (olej, mouku, rýži), použijte oddíl Spíž.",
  "prefs.showPieces": "Zobrazovat kusy místo gramů",
  "prefs.showPiecesHint":
    "U věcí, které kupujete celé: „2 cibule“ místo „220 g“. Jen tam, kde množství odpovídá celým kusům; jinde zůstávají gramy. Vejce jsou v\u00a0kusech vždycky. Na počítači uvidíte přesnou gramáž, když na množství najedete myší.",
  "prefs.showNutrition": "Zobrazovat přibližné výživové hodnoty",
  "prefs.showNutritionHint":
    "Energie, bílkoviny, tuky a sacharidy na porci u jídel v jídelníčku, spočítané z tabulky potravin Ciqual 2025 a u několika balených českých potravin z etiket výrobků v Open Food Facts. Jídla naplánovaná do 12. listopadu 2026 včetně a jejich kopie vytvořené přes Zopakovat hodnoty mít nemusí.",
  "prefs.trackSnacks": "Sledovat sladkosti a snacky z účtenek",
  "prefs.trackSnacksHint":
    "Když je volba vypnutá, hotové výrobky (dezerty, snacky, nápoje) se při skenování účtenek a fotek jídla přeskočí",
  "prefs.needToUseEnabled": "Zapnout sledování „spotřebovat brzy“",
  "prefs.needToUseEnabledHint":
    "Když je volba vypnutá, příznak „spotřebovat brzy“ se nikde v lednici nezobrazuje a při generování jídelníčku se už nezohledňuje. Kdykoliv ji můžete znovu zapnout, nic se neztratí.",

  "prefs.wasteTracking": "Ptát se, kam potravina zmizela",
  "prefs.wasteTrackingHint":
    "Mealbot se ptá, kam potravina zmizela: když něco odeberete z lednice a když dokončujete jídelníček a v lednici jsou položky po uvedeném datu. Odpověď je vždy dobrovolná. Ve výchozím stavu je to vypnuté. Dokud to nezapnete, nikdo se vás na nic neptá a nic se nezaznamenává.",

  "prefs.dayLayout": "Výchozí rozvržení dne",
  "prefs.dayLayoutHint":
    "Jídla, která obvykle chcete mít v naplánovaném dni, v pořadí. Jednotlivé dny v plánu to mohou přepsat.",
  "prefs.saving": "Ukládání...",

  // ─── Pantry staples ───────────────────────────────────────────────────────
  "staples.title": "Zásoby spíže",
  "staples.hint":
    "Potraviny, které máte doma vždy (olej, mouku, rýži, cukr), vynecháme z generovaných nákupních seznamů, ať je nekupujete znovu. Dochucovadla (sůl, pepř, bylinky) řeší nastavení {includeSpices} v\u00a0Předvolbách.",
  "staples.hintIncludeSpices": "Zahrnout koření",
  "staples.matchHintLabel": "Jak se zásoby spíže porovnávají",
  "staples.matchHint":
    "Položka ze zásob skryje tutéž surovinu, i\u00a0když je zapsaná jinak: „černý pepř“ platí i\u00a0pro „mletý černý pepř“. Jiný druh na seznamu zůstane, třeba červená cibule, když máte v\u00a0zásobách cibuli.",
  "staples.loading": "Načítání zásob…",
  "staples.connecting": "Připojování k serveru…",
  "staples.placeholder": "Přidat položku (např. olivový olej)",
  "staples.newStapleLabel": "Název nové položky",
  "staples.add": "Přidat",
  "staples.saving": "Ukládání…",
  "staples.saved": "Uloženo",
  "staples.saveFailed": "Uložení se nezdařilo",
  "staples.empty": "Zatím žádné položky. Přidejte věci, které nikdy nemusíte kupovat.",
  // 1 položku / 2-4 položky / 5+ položek
  "staples.max_one": "Můžete mít nejvýše {count} položku.",
  "staples.max_few": "Můžete mít nejvýše {count} položky.",
  "staples.max_many": "Můžete mít nejvýše {count} položky.",
  "staples.max_other": "Můžete mít nejvýše {count} položek.",

  // ─── Day layout editor ────────────────────────────────────────────────────
  "layout.empty": "Není nastaveno. Plány místo toho použijí počet z „Jídel denně“.",
  "layout.addSlot": "+ Přidat jídlo",
  "layout.addSlotMax": "+ Přidat jídlo (max {max})",
  "layout.slot": "Jídlo {n}",
  "layout.moveUp": "Posunout jídlo {n} nahoru",
  "layout.moveDown": "Posunout jídlo {n} dolů",
  "layout.remove": "Odebrat jídlo {n}",
  "layout.ariaLabel": "Rozvržení dne",

  "mealType.breakfast": "Snídaně",
  "mealType.sweet_breakfast": "Sladká snídaně",
  "mealType.savory_breakfast": "Slaná snídaně",
  "mealType.brunch": "Brunch",
  "mealType.snack": "Svačina",
  "mealType.soup": "Polévka",
  "mealType.lunch": "Oběd",
  "mealType.light_lunch": "Lehký oběd",
  "mealType.main_course": "Hlavní chod",
  "mealType.side_dish": "Příloha",
  "mealType.dinner": "Večeře",
  "mealType.hot_dinner": "Teplá večeře",
  "mealType.cold_dinner": "Studená večeře",
  "mealType.dessert": "Dezert",

  // ─── Dietary selector ─────────────────────────────────────────────────────
  // ⚠️ Nikdy neslibovat bezpečnost — "pomůcka, ne záruka". Viz en.ts.
  "diet.askDoctor":
    "Pokud takhle jíte kvůli zdravotnímu stavu nebo vaříte pro miminko, řiďte se radami svého lékaře. Mealbot neposkytuje lékařské rady.",
  "diet.screeningDisclaimer":
    "Recepty kontrolujeme proti vámi zvoleným alergenům a jejich běžným derivátům — je to pomůcka, ne záruka. Vždy si sami zkontrolujte etikety výrobků.",
  "diet.sectionDiets": "Diety (lze kombinovat)",
  "diet.sectionAllergies": "Alergeny, kterým se vyhnout",
  "diet.traces": "Vyhnout se i stopám",
  "diet.tracesNote":
    "Stopy alergenů Mealbot nevidí. Když tohle zapnete, recept i nákupní seznam vám připomenou, abyste u všeho baleného zkontrolovali etiketu.",
  "diet.tracesToo": "i stopy",
  "diet.tracesLine": "Vyhněte se i stopám: {list}. U všeho baleného zkontrolujte etiketu.",
  "diet.sulphiteHintLabel": "O kontrole siřičitanů",
  "diet.sulphiteHintText":
    "Se siřičitany zacházíme jinak. Umělé inteligenci říkáme, aby se jim vyhnula, ale na rozdíl od ostatních 13 alergenů neprobíhá žádná následná automatická kontrola. Jestli se siřičitany musí uvádět, závisí na tom, kolik jich zůstane v hotovém výrobku, což z receptu spočítat nelze. Etikety na víně, octu a sušeném ovoci si zkontrolujte sami.",

  "diet.vegetarian": "Vegetariánská",
  "diet.vegan": "Veganská",
  "diet.pescatarian": "Pescatariánská",
  "diet.gluten_free": "Bezlepková",
  "diet.dairy_free": "Bez mléka",
  "diet.keto": "Keto",
  "diet.paleo": "Paleo",
  "diet.mediterranean": "Středomořská",
  "diet.dash": "DASH",
  "diet.low_fodmap": "Nízký obsah FODMAP",
  "diet.diabetic": "Diabetická / nízký GI",
  "diet.high_protein": "Vysoký obsah bílkovin",
  "diet.low_carb": "Nízký obsah sacharidů",
  "diet.halal": "Halal",
  "diet.kosher": "Košer",
  "diet.balanced": "Vyvážená",
  "diet.baby_food": "Příkrmy (6–12 měsíců)",

  // Znění podle českého značení potravin (nařízení 1169/2011, příloha II).
  "allergen.cereals_with_gluten": "Lepek (obiloviny)",
  "allergen.crustaceans": "Korýši",
  "allergen.eggs": "Vejce",
  "allergen.fish": "Ryby",
  "allergen.peanuts": "Arašídy",
  "allergen.soybeans": "Sója",
  "allergen.milk": "Mléko",
  "allergen.tree_nuts": "Skořápkové plody",
  "allergen.celery": "Celer",
  "allergen.mustard": "Hořčice",
  "allergen.sesame": "Sezam",
  "allergen.sulphites": "Siřičitany",
  "allergen.lupin": "Vlčí bob",
  "allergen.molluscs": "Měkkýši",

  // ─── Meal planner ─────────────────────────────────────────────────────────
  "planner.cookNow": "Uvařit hned",
  "planner.intro": "Jídla na několik dní a nákupní seznam k nim.",
  "form.modes": "Co chcete udělat",
  "form.fewerDays": "Méně dní",
  "form.moreDays": "Více dní",
  "form.fewerMeals": "Méně jídel denně",
  "form.moreMeals": "Více jídel denně",
  "form.fewerPeople": "Méně osob",
  "form.morePeople": "Více osob",
  "form.dietTitle": "Dieta a alergeny",
  "form.dietNone": "Nic nevybráno",
  "form.dietEdit": "Upravit",
  "form.dietEditLabel": "Upravit dietu a alergeny",
  "form.savedUnused":
    "Dokud jste v domácnosti sami, počítají se jen diety a alergie vybrané tady, ne ty uložené.",
  "form.savedAdd": "Přidat uložené",
  "form.more": "Další přání",
  "form.moreCook": "chutě, čemu se vyhnout, poznámka",
  "form.useUpPanelHint": "Položky „spotřebovat brzy“ přidáte z lednice vpravo tlačítkem +.",
  "form.morePlan": "chutě, čemu se vyhnout",
  "atHome.meals_one": "Při tomto počtu osob zásoby stačí asi na {count}\u00a0jídlo.",
  "atHome.meals_few": "Při tomto počtu osob zásoby stačí asi na {count}\u00a0jídla.",
  "atHome.meals_many": "Při tomto počtu osob zásoby stačí asi na {count}\u00a0jídla.",
  "atHome.meals_other": "Při tomto počtu osob zásoby stačí asi na {count}\u00a0jídel.",
  "atHome.none": "Zásoby teď nestačí ani na jedno celé jídlo.",
  "atHome.shortTitle": "Doma na to není dost surovin",
  "atHome.shortNone":
    "Z\u00a0toho, co máte doma, se teď pořádné jídlo uvařit nedá. Vypněte vaření jen ze zásob a\u00a0chybějící suroviny se přidají na nákupní seznam.",
  "atHome.shortNonePlan":
    "Z\u00a0toho, co máte doma, se teď pořádné jídlo uvařit nedá. Plán můžete vytvořit i\u00a0tak, chybějící suroviny se přidají na nákupní seznam.",
  "atHome.shortSome":
    "To, co máte doma, stačí asi na {meals} z\u00a0{asked} jídel. První uvaříte jen ze zásob a\u00a0u\u00a0ostatních se chybějící suroviny přidají na nákupní seznam.",
  "atHome.back": "Zpět",
  "atHome.goOn": "Vytvořit i tak",
  "generating.eyebrow": "Generuje se",
  "generating.inProgress": "Probíhá",
  "generating.asked": "Vaše zadání",
  "generating.planTitle": "Vytváříme jídelníček",
  "generating.recipeTitle": "Vytváříme recept",
  "generating.planExplainer": "Většinou je to hotové do půl minuty, výjimečně to trvá déle. Až bude jídelníček hotový, ukážeme vám ho tady ke\u00a0schválení.",
  "generating.recipeExplainer": "Většinou je to hotové za pár sekund, výjimečně to trvá déle. Až bude recept hotový, ukáže se tady.",
  "generating.planNote": "Z\u00a0lednice se nic neodečte, dokud jídlo neoznačíte jako uvařené.",
  "generating.recipeNote": "Z\u00a0lednice se nic neodečte, dokud recept neoznačíte jako uvařený.",
  "generating.start": "Začátek",
  "generating.length": "Délka",
  "generating.days_one": "{count}\u00a0den",
  "generating.days_few": "{count}\u00a0dny",
  "generating.days_many": "{count}\u00a0dne",
  "generating.days_other": "{count}\u00a0dní",
  "generating.mealsEachDay": "Jídla každý den",
  "generating.perDay": "Pro každý den zvlášť",
  "generating.useUp": "Spotřebovat přednostně",
  "generating.stockOnly": "Jen ze zásob",
  "generating.fridgeOnly": "Jen z\u00a0lednice",
  "generating.yes": "Ano",
  "generating.no": "Ne",
  "generating.someMeals": "U\u00a0vybraných jídel",
  "planner.planAhead": "Naplánovat dopředu",
  "planner.days": "Počet dní",
  "planner.mealsPerDay": "Jídel denně",
  "planner.people": "Počet osob",
  "planner.stockOnly": "Vařit jen z\u00a0toho, co máte doma",
  "planner.tastes": "Chuťové preference (oddělené čárkou)",
  "planner.tastesPlaceholder": "např. pikantní, slané, asijské",
  "planner.avoid": "Suroviny, kterým se vyhnout",
  "planner.avoidPlaceholder": "Napište surovinu a stiskněte Enter",
  "planner.useUp": "Suroviny ke spotřebování (jen pro toto generování)",
  "planner.useUpPlaceholder": "Napište surovinu a stiskněte Enter (položky z lednice se napovídají)",
  "planner.customizeDays": "Upravit typy jídel pro jednotlivé dny",
  // Info hints (ROADMAP U-9). Vykání ("dostanete", "vaše") jako ve zbytku aplikace.
  // "Nápověda: X" keeps X in the nominative, so the interpolated label never has
  // to be declined — the same reason the plural keys elsewhere avoid gluing a
  // numeral onto a noun.
  "planner.mealsPerDayHintLabel": "Nápověda: jídel denně",
  "planner.mealsPerDayHint":
    "Tento počet se nepoužije, když platí rozvržení po dnech: buď je zapnuté „Upravit typy jídel pro jednotlivé dny“, nebo máte v Nastavení uložené výchozí rozvržení dne.",
  "planner.homeMeals": "Jen u\u00a0některých jídel",
  "planner.homeMealsHint": "Třeba dnešní snídaně a\u00a0oběd, než přijde nákup. Na ostatní jídla se nakoupí.",
  "planner.homeMealsNone": "Klepněte na jídla, která chcete uvařit z\u00a0toho, co máte doma. Dokud žádné nevyberete, nakoupí se na celý plán.",
  "planner.stockOnlyHintLabel": "Nápověda: jen ze zásob",
  "planner.stockOnlyHint":
    "Na kolik jídel zásoby stačí, tolik se jich uvaří jen z\u00a0nich, od nejbližších. Když jich naplánujete víc, u\u00a0ostatních se chybějící suroviny přidají na nákupní seznam. Počítáme s\u00a0tím, že sůl, pepř a\u00a0sušené koření doma máte.",
  "planner.tastesHintLabel": "Nápověda: chuťové preference",
  "planner.tastesHint":
    "Podle nich se jídla vybírají a dochucují. V jídelníčku na více dní se rozloží mezi dny a přání jako „ryba dvakrát týdně“ se počítá za celý jídelníček. Použije se prvních 20.",

  "planner.customizeDaysHint":
    "Vypnuto: použije se vaše uložené výchozí rozvržení, a pokud žádné nemáte, počet z „Jídel denně“ · Zapnuto: přepíše se po dnech",
  "planner.day": "{n}. den",
  "planner.dayEmpty": "Na tento den není nic naplánováno.",
  "planner.dayLayoutLabel": "Rozvržení {n}. dne",
  "planner.startDate": "Datum začátku",
  "planner.replacesDraft": "Nový jídelníček nahradí váš nepotvrzený návrh.",
  "planner.generate": "Vytvořit jídelníček",
  "planner.generating": "Vytváříme jídelníček (chvíli to potrvá)...",
  "planner.errorPrefix": "Chyba:",
  "planner.generateFailed": "Jídelníček se nepodařilo vytvořit. Zkuste to prosím znovu.",
  "planner.regenerateFailed": "Přegenerovat se nepodařilo. Zkuste to prosím znovu.",
  "planner.newPlan": "Nový jídelníček",
  "planner.badgeFinished": "Dokončeno",

  "planner.regenerate": "Přegenerovat nezamčené",
  "planner.regenerating": "Přegenerovávám...",
  "planner.confirm": "Potvrdit jídelníček",
  "planner.confirming": "Potvrzuji...",
  "planner.unconfirm": "Zrušit potvrzení",
  "planner.unconfirming": "Ruším potvrzení...",
  "planner.unconfirmTitle": "Vrátit se k\u00a0upravitelnému návrhu",
  "planner.finish": "Dokončit jídelníček",
  "planner.finishing": "Dokončuji...",
  "planner.reopen": "Znovu otevřít",
  "planner.reopening": "Otevírám...",
  "planner.reopenTitle": "Vrátit se k\u00a0aktivnímu jídelníčku",
  "planner.regenerateHintLabel": "O zamykání a přegenerování",
  "planner.regenerateHint":
    "Zamkněte jídla, která chcete ponechat, a použijte „Přegenerovat nezamčené“. Zbývající jídla se vytvoří znovu podle původního zadání tohoto jídelníčku. Zbytky nemají vlastní tlačítko „Zamknout“ a zůstanou zachované, když zamknete jídlo, ze kterého pocházejí.",
  // "jídlo" declines after the numeral: 1 jídlo / 2–4 jídla / 5+ jídel, and
  // the verb agrees with it: "je zamčené" for one, "jsou zamčená" for the
  // 2–4 form, neuter singular "je zamčeno" for 5+ and for decimals (1,5 jídla).
  // PlanDraft joins this and planner.unfrozenRegenerated with a space: one
  // key per sentence.
  "planner.frozenCount_one": "1 jídlo je zamčené.",
  "planner.frozenCount_few": "{count} jídla jsou zamčená.",
  "planner.frozenCount_many": "{count} jídla je zamčeno.",
  "planner.frozenCount_other": "{count} jídel je zamčeno.",
  "planner.unfrozenRegenerated": "Nezamčená jídla se přegenerují.",
  "planner.confirmHintLabel": "O potvrzení jídelníčku",
  "planner.finishEditFirst": "Nejdřív uložte nebo zrušte úpravu receptu.",
  "planner.confirmHint":
    "Uloží jídelníček a\u00a0přidá ho do společného nákupního seznamu. Suroviny z\u00a0lednice se na jeho jídla jen zamluví. Odečtou se, až jídlo označíte jako uvařené.",
  "planner.saveFailed": "Uložení se nezdařilo",

  "planner.shoppingList": "Nákupní seznam",
  "planner.copy": "Kopírovat",
  "planner.copied": "Zkopírováno ✓",
  "planner.copyFailed": "Nešlo zkopírovat",
  "planner.copyLabel": "Kopírovat nákupní seznam",
  "planner.share": "Sdílet",
  "planner.shareLabel": "Sdílet nákupní seznam",
  "shopping.inBasket": "V košíku {done} z {total}",
  "shopping.tickFailed": "Odškrtnutí se nepodařilo uložit. Zkuste to prosím znovu.",
  "app.waitingToRead": "Jste bez signálu. Načte se to samo, až se zase připojíte.",
  "app.waitingToSend":
    "Jste bez signálu. Odešle se to samo, až se zase připojíte. Do té doby nechte aplikaci otevřenou.",
  "shopping.noSignal":
    "Jste bez signálu. Co odškrtnete, se uloží samo, až se zase připojíte. Když aplikaci mezitím zavřete, stačí ji ještě dnes znovu otevřít.",
  "shopping.forDraftFrom": "K\u00a0návrhu od {date}",
  "shopping.forDraft": "K\u00a0tomuto návrhu",
  "shopping.draftHint":
    "Co by potvrzení tohoto návrhu přidalo do společného nákupního seznamu: co jeho jídla potřebují a\u00a0nepokryje to lednice ani zásoby spíže. Potraviny v\u00a0lednici, se kterými počítají potvrzené jídelníčky, zůstávají jim. Odškrtávat tu nic nejde, protože se zatím nenakupuje. Po potvrzení se tyto položky přesunou do společného seznamu a\u00a0tam je můžete odškrtávat.",
  "shopping.draftNothingToBuy": "K\u00a0tomuto návrhu není potřeba nic nakupovat.",
  "shopping.forAllPlanned": "Ke všem naplánovaným jídlům",
  "shopping.sharedHint":
    "Seznam sčítá, co ještě potřebují neuvařená jídla ze všech potvrzených jídelníčků od dneška dál, a odečítá, co na ně máte v lednici, i zásoby spíže. Uvařené jídlo ze seznamu zmizí. Odškrtnutí vidí celá domácnost. Pokud nový jídelníček potřebuje odškrtnuté položky víc, odškrtnutí se zruší.",
  "shopping.staplesLeftOff": "Zásoby spíže v seznamu nejsou.",
  "shopping.nothingToBuy": "K naplánovaným jídlům není potřeba nic dokoupit.",
  "shopping.noPlans": "Nákupní seznam se tu ukáže, až potvrdíte jídelníček.",
  "shopping.loading": "Načítám nákupní seznam...",
  "shopping.loadFailed": "Nákupní seznam se nepodařilo načíst. Zkontrolujte připojení a zkuste to znovu.",
  "shopping.retry": "Zkusit znovu",
  "shopping.boughtAll": "Nakoupeno vše",
  "shopping.boughtAllDone": "Vše je odškrtnuté.",
  "shopping.undo": "Vrátit zpět",
  "shopping.ticksFailed": "Odškrtnutí se nepodařilo uložit. Zkuste to prosím znovu.",
  "shopping.toFridgeAsk": "Přidat je i do lednice?",
  "shopping.toFridgeYes": "Ano",
  "shopping.toFridgeNo": "Ne",
  "shopping.toFridgeTicked": "Přidat odškrtnuté do lednice",
  "shopping.toFridgeOpening": "Zjišťuji trvanlivost...",
  "shopping.toFridgeIntro": "Než nákup přidáte do lednice, zkontrolujte ho.",
  "shopping.toFridgeHintLabel": "O těchto množstvích",
  "shopping.toFridgeHint":
    "Množství se přebírají z nákupního seznamu. Upravte je podle toho, co jste koupili, třeba na 500 g, když seznam chtěl 100 g a balení bylo větší.",
  "shopping.toFridgeGone":
    "Tyto položky už na seznamu nejsou odškrtnuté: {names}. Pokud je do lednice mezitím přidal někdo z domácnosti, odeberte je tady. Jinak klepněte na Přidat do lednice ještě jednou.",
  "shopping.toFridgeAdded": "Přidáno do lednice.",
  "planner.shoppingListHintLabel": "O nákupním seznamu",

  "chips.remove": "Odebrat {chip}",
  "chips.count": "{count} z {max}",
  "chips.limitReached": "Víc než {max} položek přidat nejde. Jednu odeberte, abyste mohli přidat další.",
  "fields.tastesOverLimit": "Použije se jen prvních {max}. Zadali jste {count}.",
  "fields.avoidHintLabel": "O surovinách k vynechání",
  "fields.avoidHint":
    "AI dostane pokyn tyto suroviny vynechat, ale hotový recept už nic nekontroluje. U alergií raději použijte výběr alergenů výše.",

  // ─── Meal card ────────────────────────────────────────────────────────────
  "meal.freeze": "Zamknout",
  "meal.frozen": "Zamčeno",
  "meal.freezeTitle": "Zamknout toto jídlo",
  "meal.unfreezeTitle": "Odemknout toto jídlo",
  "meal.lockedWithSource": "Zamčeno s původním jídlem",
  "meal.cooked": "Uvařeno",
  "meal.notCooked": "Neuvařeno",
  "meal.markCooked": "Označit jako uvařené",
  "meal.markNotCooked": "Označit jako neuvařené",
  "meal.eaten": "Snědeno",
  "meal.notEaten": "Nesnědeno",
  "meal.markEaten": "Označit jako snědené",
  "meal.markNotEaten": "Označit jako nesnědené",
  "meal.eatenFailed": "Nepodařilo se to uložit. Zkontrolujte připojení a zkuste to znovu.",
  "meal.cookFailed": "Nepodařilo se označit jako uvařené. Zkontrolujte připojení a zkuste to znovu.",
  "meal.uncookFailed": "Nepodařilo se označit jako neuvařené. Zkontrolujte připojení a zkuste to znovu.",
  "meal.edit": "Upravit",
  "move.today": "Dnes nevařím",
  "move.other": "Posunout na později",
  "move.title": "Posunout jídlo?",
  "move.rests": "Sníte místo toho něco, co zbylo? Kolik porcí?",
  "move.loading": "Zjišťuju, co se kam posune…",
  "move.first": "Jídlo „{name}“ se posune na {day} a suroviny na něj zůstanou zamluvené.",
  "move.others": "Posunou se i další jídla:",
  "move.empty": "V jídelníčku pak bude chybět {meal} ({day}). Jídlo doplníte tlačítkem „{button}“.",
  "addMeal.open": "Přidat jídlo",
  "addMeal.title": "Přidat jídlo do jídelníčku?",
  "addMeal.message": "Mealbot na {day} vymyslí jedno jídlo, pro stejné lidi a se stejnými přáními jako zbytek jídelníčku. Co nemáte doma, přibude do nákupu. Když se vám nebude líbit, zkusíte jiné.",
  "addMeal.confirm": "Vytvořit jídlo",
  "addMeal.making": "Vymýšlím jídlo…",
  "addMeal.failed": "Jídlo se nepodařilo přidat. Zkontrolujte připojení a zkuste to znovu.",
  "addMeal.done": "Jídlo je v jídelníčku.",
  "addMeal.another": "Zkusit jiné",
  "addMeal.anotherTitle": "Zkusit jiné jídlo?",
  "addMeal.anotherMessage": "Místo „{name}“ Mealbot vymyslí něco jiného, než co tu zatím navrhl. Nákup se podle toho upraví.",
  "addMeal.anotherDone": "Místo toho máte v\u00a0jídelníčku: {name}",
  "move.longer": "Jídelníček se prodlouží a {day} bude poslední.",
  "move.taken": "Na {day} už máte jiný jídelníček. V\u00a0kalendáři uvidíte oba.",
  "move.expired": "Datum už prošlo: {foods}. Než začnete vařit, zkontrolujte to, nebo kupte nové.",
  "move.pastDate": "Do té doby projde datum: {foods}. Co jde zamrazit, dejte do mrazáku, nebo jídlo uvařte dřív.",
  "move.confirm": "Posunout",
  "move.moving": "Posouvám…",
  "move.failed": "Jídlo se nepodařilo posunout. Zkontrolujte připojení a zkuste to znovu.",
  "move.done": "Posunuto na {day}: {name}",
  "move.doneNotRests": "Posunuto na {day}: {name}. Snědené porce se nepodařilo uložit, odečtěte je v\u00a0seznamu „Zbylo z\u00a0vaření“.",
  "meal.editTitle": "Upravit tento recept",
  "meal.editIngredientsHintLabel": "O úpravách surovin",
  "meal.editIngredientsHint":
    "Úpravy zde se promítnou do nákupního seznamu návrhu. Položky označené jako koření se z\u00a0lednice nikdy neodečítají.",
  "meal.editIngredientsHintConfirmed":
    "Úpravy zde se promítnou do nákupního seznamu. Z\u00a0lednice se suroviny odečtou, až jídlo označíte jako uvařené. Položky označené jako koření se neodečítají nikdy.",
  "missing.button": "Něco mi chybí",
  "missing.title": "Co vám chybí?",
  "missing.message": "Zaškrtněte, co nemáte nebo čeho máte málo, a\u00a0my se podle vaší lednice podíváme, jak si poradit.",
  "missing.have": "Kolik toho máte (nepovinné)",
  "missing.enough": "Na recept to stačí, takže to nechybí.",
  "missing.ask": "Jak si poradit?",
  "missing.asking": "Hledám…",
  "missing.failed": "Nepodařilo se zjistit, jak si poradit bez toho. Zkuste to prosím znovu.",
  "missing.answerTitle": "Jak si poradit",
  "missing.willChange": "Když budete souhlasit, recept podle toho přepíšeme.",
  "missing.cookbookToo": "Stejný recept máte v\u00a0kuchařce, takže se změní i\u00a0tam.",
  "missing.leftoversToo": "Změní se i\u00a0zbytky, které jsou z\u00a0tohoto jídla naplánované.",
  "missing.neededTitle": "Bez toho to nepůjde",
  "missing.shortTitle": "Tohle stačit nebude",
  "missing.haveSome": "{food}, doma: {amount}",
  "missing.instead": "Místo toho: {use}",
  "missing.makeUp": "Na doplnění: {use}",
  "missing.isEnough": "To, co máte, stačí",
  "missing.needsMore": "Tohle jídlo toho potřebuje víc",
  "missing.leaveOut": "Klidně to vynechte",
  "missing.needed": "Tohle jídlo to potřebuje",
  "missing.atHome": "Máte doma",
  "missing.notAtHome": "Podle vašich seznamů toho doma není dost, tak se podívejte, jestli to máte.",
  "missing.stillListed": "V\u00a0seznamu lednice to pořád je. Smažte to tam, jinak s\u00a0tím budou počítat další jídla.",
  "missing.listsMore": "V\u00a0seznamu lednice je toho pořád víc. Opravte to tam, jinak s\u00a0tím budou počítat další jídla.",
  "missing.makesLess": "V\u00a0receptu bude míň i\u00a0ostatních surovin, takže jídla vyjde míň.",
  "missing.alsoAdded": "Do receptu přibude i: {foods}.",
  "missing.take": "Přepsat recept",
  "missing.taking": "Přepisuji…",
  "missing.keep": "Nechat, jak je",
  "missing.again": "Vybrat znovu",
  "missing.close": "Zavřít",
  "missing.changed": "Jídlo nebo jídelníček se mezitím změnily, takže recept zůstal, jak byl. Zavřete okno a\u00a0podívejte se na něj.",
  "meal.startCooking": "Začít vařit",
  "meal.startCookingTitle": "Vařit tento recept krok za krokem",
  "meal.leftovers": "Zbytky",
  "meal.leftoverFavoriteTitle":
    "Zbytky nelze uložit do kuchařky. Uložte místo nich původní jídlo.",
  // "z jídla „X“" — název jídla zůstává nesklonovaný v uvozovkách.
  "meal.leftoverFrom": "Využívá zbytky z jídla „{source}“, není potřeba nic dokupovat.",
  "meal.leftoverFromUnknown": "Využívá zbytky z dřívějšího jídla, není potřeba nic dokupovat.",
  "storage.leftoversFridge":
    "Uchovávejte v lednici a snězte do 2 dnů (vařenou rýži do 24 hodin), nebo dejte do mrazáku. Ohřívejte jen jednou, a to tak, aby bylo horké i uprostřed (aspoň 75 °C). Polévky a omáčky přiveďte k varu. Zdroje: Státní zdravotní ústav (SZÚ), Ministerstvo zemědělství, britská agentura FSA.",
  "storage.leftoversFreezer":
    "Zbylé porce nechte vychladnout v malých nádobách a do 2 hodin od uvaření (vařenou rýži do 1 hodiny) je dejte do mrazáku. Rozmrazujte je v lednici, podejte do 24 hodin a ohřívejte jen jednou. Co dítě v misce nedojí, vyhoďte. Zdroje: Ministerstvo zemědělství, britské úřady FSA a NHS.",
  "storage.cookHold": "{food}: tepelně upravte tak, aby střed dosáhl aspoň {core}\u00a0°C, nebo {hold}\u00a0°C po dobu {minutes} minut.",
  "storage.cookCore": "{food}: tepelně upravte tak, aby střed dosáhl aspoň {core}\u00a0°C.",
  "storage.cookSources": "Zdroje: {sources}.",
  "storage.cookSourceUs": "Doporučení z USA. Zdroj: {sources}.",
  "storage.foodPoultry": "Drůbež",
  "storage.foodMinced": "Mleté maso a klobásy",
  "storage.foodPork": "Vepřové maso",
  "storage.foodEgg": "Vejce",
  "storage.foodFish": "Ryby a mořské plody",
  "storage.sourceSzu": "Státní zdravotní ústav (SZÚ)",
  "storage.sourceFsa": "britská agentura FSA",
  "storage.sourceEfsa": "evropský úřad EFSA",
  "storage.sourceUsda": "ministerstvo zemědělství USA (USDA)",
  "storage.atRisk":
    "Jste těhotná, je vám přes 65 let, vaříte pro kojence nebo máte oslabenou imunitu? Platí přísnější doporučení, například od {szu}, v těhotenství také od britské {nhs}.",
  "storage.cookLookupFailed": "Teploty pro tepelnou úpravu tohoto jídla se nepodařilo načíst.",
  "storage.rowUseBy": "Spotřebujte do {date}",
  "storage.rowBestBefore": "Minimální trvanlivost do {date}",
  "storage.rowEstimate": "Odhad: {date}",
  "storage.kindEstimate": "Odhad",
  "storage.kindHintLabel": "O tomto datu",
  "storage.kindHintTable":
    "Odhad podle americké tabulky USDA FoodKeeper: spodní hranice doby, po kterou tato potravina v lednici obvykle vydrží. Datum na obalu má vždy přednost.",
  "storage.kindHintOpened":
    "Balení je otevřené. Datum je odhad podle americké tabulky USDA FoodKeeper: spodní hranice doby, po kterou tato potravina v lednici obvykle vydrží, a pokud to tabulka uvádí, tak po otevření. Pokyny na obalu mají vždy přednost.",
  "storage.kindHintAi": "Datum odhadla AI, z obalu se nečte. Datum na obalu má vždy přednost.",
  "storage.keepsDays_one": "V lednici obvykle vydrží {count} den, podle USDA FoodKeeper (USA).",
  "storage.keepsDays_few": "V lednici obvykle vydrží {count} dny, podle USDA FoodKeeper (USA).",
  "storage.keepsDays_many": "V lednici obvykle vydrží {count} dne, podle USDA FoodKeeper (USA).",
  "storage.keepsDays_other": "V lednici obvykle vydrží {count} dní, podle USDA FoodKeeper (USA).",
  "storage.keepsDaysRange_one": "V lednici obvykle vydrží {low} až {count} den, podle USDA FoodKeeper (USA).",
  "storage.keepsDaysRange_few": "V lednici obvykle vydrží {low} až {count} dny, podle USDA FoodKeeper (USA).",
  "storage.keepsDaysRange_many": "V lednici obvykle vydrží {low} až {count} dne, podle USDA FoodKeeper (USA).",
  "storage.keepsDaysRange_other": "V lednici obvykle vydrží {low} až {count} dní, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeks_one": "V lednici obvykle vydrží {count} týden, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeks_few": "V lednici obvykle vydrží {count} týdny, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeks_many": "V lednici obvykle vydrží {count} týdne, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeks_other": "V lednici obvykle vydrží {count} týdnů, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeksRange_one": "V lednici obvykle vydrží {low} až {count} týden, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeksRange_few": "V lednici obvykle vydrží {low} až {count} týdny, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeksRange_many": "V lednici obvykle vydrží {low} až {count} týdne, podle USDA FoodKeeper (USA).",
  "storage.keepsWeeksRange_other": "V lednici obvykle vydrží {low} až {count} týdnů, podle USDA FoodKeeper (USA).",
  "meal.leftoversShort": "↻ Zbytky",
  "meal.fromHome": "Jen ze zásob",
  "meal.homeShort": "Je potřeba dokoupit",
  "meal.fromCookbook": "Z\u00a0vaší kuchařky",
  "meal.leftoversFromTitle": "Zbytky z jídla „{source}“",
  "meal.leftoversFromBadge": "↻ Zbytky z jídla „{source}“",

  // "z" + genitive for the date; a COLON, not a dash, introduces the dish —
  // Czech does not punctuate an apposition with an em-dash.
  "calendar.leftoverFromDateAndName": "Zbytky z {date}: {name}",
  "calendar.leftoverFromDate": "Zbytky z {date}",
  "calendar.leftoverFromName": "Zbytky: {name}",

  // ─── Výživové hodnoty (MealNutrition.tsx) ─────────────────────────────────
  "nutrition.chip": "≈ {kcal} kcal na porci",
  "nutrition.chipShort": "≈ {kcal} kcal",
  "nutrition.chipAtLeast": "Nejméně {kcal} kcal na porci",
  "nutrition.chipAtLeastShort": "Nejméně {kcal} kcal",
  "nutrition.chipNoData": "Na výpočet není dost údajů",
  "nutrition.dayTotal": "≈\u00a0{kcal}\u00a0kcal · {protein}\u00a0g bílkovin · {fat}\u00a0g tuku · {carbohydrate}\u00a0g sacharidů na osobu",
  "nutrition.dayTotalAtLeast": "Nejméně\u00a0{kcal}\u00a0kcal · {protein}\u00a0g bílkovin · {fat}\u00a0g tuku · {carbohydrate}\u00a0g sacharidů na osobu",
  "nutrition.dayTotalShort": "≈\u00a0{kcal}\u00a0kcal na osobu",
  "nutrition.dayTotalAtLeastShort": "Nejméně\u00a0{kcal}\u00a0kcal na osobu",
  "nutrition.perServing": "Na porci, přibližně",
  "nutrition.perServingAtLeast": "Na porci, nejméně",
  "nutrition.energy": "Energie",
  "nutrition.protein": "Bílkoviny",
  "nutrition.fat": "Tuky",
  "nutrition.carbohydrate": "Sacharidy",
  "nutrition.kcalUnit": "kcal",
  "nutrition.kjUnit": "kJ",
  "nutrition.servings_one": "Jídlo je jedna porce.",
  "nutrition.servings_few": "Jídlo je rozdělené na {count} stejné porce.",
  "nutrition.servings_many": "Jídlo je rozdělené na {count} stejné porce.",
  "nutrition.servings_other": "Jídlo je rozdělené na {count} stejných porcí.",
  "nutrition.servingNote": "Porce je stejný díl jídla, ne to, kolik sní konkrétní člověk.",
  "nutrition.notEnoughData":
    "U tohoto jídla se dá započítat příliš málo surovin, proto hodnoty neuvádíme.",
  "nutrition.leftoverNote":
    "Zbytky z dřívějšího jídla: hodnoty a jejich zdroje najdete u něj.",
  "nutrition.notCounted": "Nezapočteno: {names}",
  "nutritionReason.not_recognised": "nerozpoznáno",
  "nutritionReason.not_in_table": "není v tabulce potravin",
  "nutritionReason.amount_not_given": "množství není uvedené",
  "nutritionReason.frying_fat": "tuk na smažení, snědené množství nelze určit",
  "nutrition.provenanceLabel": "Odkud jednotlivé hodnoty pocházejí",
  "nutrition.colIngredient": "Surovina",
  "nutrition.colGrams": "Hmotnost",
  "nutrition.colFood": "Přiřazená potravina",
  "nutrition.colPer100": "kcal na 100 g",
  "nutrition.colDish": "kcal v jídle",
  "nutrition.colConfidence": "Spolehlivost",
  "nutrition.toTaste": "dle chuti",
  "nutrition.confidenceHint":
    "Spolehlivost: nejhorší hodnocení, které Ciqual dává bílkovinám, tukům a sacharidům dané potraviny, od A (nejspolehlivější) po D (nejméně spolehlivé).",
  "nutrition.matchedByAiHint":
    "* Tenhle řádek k\u00a0surovině vybrala AI a\u00a0nikdo to zatím nezkontroloval. Samotné hodnoty jsou z\u00a0tabulky.",
  "nutrition.captionCalculated":
    "Spočítáno z\u00a0tabulky složení potravin Ciqual 2025 podle hmotností surovin v\u00a0tomto receptu a\u00a0rozděleno rovným dílem na porce.",
  "nutrition.labelMedian_one": "medián z etiket, {count} výrobek",
  "nutrition.labelMedian_few": "medián z etiket, {count} výrobky",
  "nutrition.labelMedian_many": "medián z etiket, {count} výrobku",
  "nutrition.labelMedian_other": "medián z etiket, {count} výrobků",
  "nutrition.labelMedianHint":
    "Medián z etiket: každá hodnota je ta prostřední z nutričních údajů na etiketách uvedeného počtu balených výrobků prodávaných v Česku nebo na Slovensku (při sudém počtu průměr dvou prostředních) a stejný recept pod více značkami se počítá jen jednou.",
  "nutrition.captionLabels":
    "Řádky označené „medián z etiket“ místo toho vycházejí z mediánu údajů na etiketách balených výrobků.",
  "nutrition.captionRealValues":
    "Skutečné hodnoty závisí na konkrétním výrobku, kusu masa a\u00a0způsobu přípravy.",
  "nutrition.captionNotAdvice":
    "Nejde o\u00a0výživové ani lékařské doporučení. Hodnoty nepoužívejte k\u00a0dávkování inzulinu ani jiných léků.",
  "nutrition.source": "Zdroj: {source}, aktualizace {date}",
  "nutrition.offNotice": "Obsahuje informace z databáze {off}, která je zde k dispozici pod licencí {odbl}.",
  "nutrition.offRows": "Hodnoty z etiket, které používáme, zveřejňujeme pod stejnou licencí {folder}.",
  "nutrition.offRows.folderLink": "v našem veřejném repozitáři",
  "nutrition.unavailable": "U tohoto jídelníčku se výživové hodnoty nezobrazují.",
  "nutrition.unavailableHintLabel": "Proč tu hodnoty nejsou",
  "nutrition.unavailableInfantHint":
    "Jídelníček obsahuje příkrmy. Dělit jídlo rovným dílem mezi porce dospělých a dítěte nedává smysl, proto hodnoty nezobrazujeme.",
  "nutrition.unavailableRemovedHint":
    "Typy stravy a alergie, pro které jídelníček vznikl, byly odstraněny, takže nevíme, jestli neobsahoval příkrmy. Proto hodnoty nezobrazujeme.",

  // ─── Cook Now form ────────────────────────────────────────────────────────
  "cookNow.intro":
    "Vygenerujte jeden recept na to, co právě vaříte. Označte ho jako uvařený a suroviny se odečtou z lednice.",
  "cookNow.markCookedHintLabel": "O označení jako uvařené",
  "cookNow.markCookedHint":
    "Odečte tato množství ze stejných surovin v lednici, i když jsou zapsané trochu jinak. Koření se odečte také, pokud v Nastavení nemáte vypnuté „Zahrnout koření do nákupního seznamu“. Suroviny, které v lednici nemáte, se přeskočí. Vrátit to nelze.",
  "cookNow.mealType": "Typ jídla",
  "cookNow.people": "Počet osob",
  "cookNow.stockOnly": "Použít jen to, co je v lednici",
  "cookNow.tastes": "Chuťové preference (oddělené čárkou)",
  "cookNow.tastesPlaceholder": "např. pikantní, lehké, středomořské",
  "cookNow.avoid": "Suroviny, kterým se vyhnout",
  "cookNow.avoidPlaceholder": "Napište surovinu a stiskněte Enter",
  "cookNow.feature": "Suroviny, které použít",
  "cookNow.featurePlaceholder": "Napište surovinu a stiskněte Enter",
  "cookNow.note": "Poznámka (nepovinné)",
  "cookNow.notePlaceholder": "např. těstoviny, rychlovka, spotřebovat koriandr",
  "cookNow.generate": "Vytvořit recept",
  "cookNow.generating": "Vytvářím…",
  "cookNow.generateFailed": "Recept se nepodařilo vytvořit.",
  "cookNow.newRecipe": "Nový recept",
  "cookNow.saveFailed": "Recept se nepodařilo uložit.",
  "cookNow.dismissError": "Zavřít",
  "cookNow.favoriteFailed": "Nepodařilo se uložit do kuchařky. Zkontrolujte připojení a zkuste to znovu.",
  "cookNow.unfavoriteFailed": "Nepodařilo se odebrat z kuchařky. Zkontrolujte připojení a zkuste to znovu.",
  "cookNow.saving": "Ukládám…",
  "cookNow.cookFailed": "Nepodařilo se uložit. Zkontrolujte připojení a zkuste to znovu.",

  // ─── Cook mode ────────────────────────────────────────────────────────────
  "cook.done": "Dovařeno",
  "cook.leftoversNote": "Část tohoto jídla je v plánu jako zbytky na později.",
  "cook.closeTitle": "Zavřít režim vaření",
  "cook.ingredients": "Suroviny",
  "cook.hideIngredients": "Skrýt suroviny",
  "cook.startTimer": "Spustit časovač",
  "cook.cancel": "Zrušit",
  "cook.dismiss": "Skrýt",
  "cook.pause": "Pozastavit",
  "cook.resume": "Pokračovat",
  "cook.addAnotherTimer": "Přidat další:",
  "cook.firstTimerHint": "Klepněte na čas v kroku, nebo si nastavte vlastní:",
  "cook.minutesAbbrev": "min",
  "cook.customTimerLabel": "Vlastní čas v minutách",
  "cook.setTimer": "Nastavit časovač",
  "cook.stepOf": "Krok {n} z {total}",
  "cook.saving": "Ukládám…",
  "cook.timeUp": "⏰ Čas vypršel!",
  "cook.timerRemaining": "Časovač, zbývá {clock}",
  "cook.back": "Zpět",
  "cook.next": "Další",
  "cook.coreTemperature": "Teplota uvnitř",
  "cook.screenAwake": "Obrazovka zůstane rozsvícená, dokud vaříte.",
  "cook.progress": "Postup vaření",
  "cook.backToCooking": "Zpět k vaření: {label}",
  "cook.timerFor": "Časovač: {label}",
  "cook.dismissTimer": "Skrýt časovač: {label}",
  "cook.cancelTimer": "Zrušit časovač: {label}",
  "cook.notificationTitle": "Časovač na {duration} doběhl",
  "cook.alarmStop": "Zastavit",
  "cook.alarmOpen": "Otevřít",
  "cook.lockNote":
    "Na zamčeném telefonu časovače nezazvoní, dokud v nastavení telefonu nepovolíte oznámení pro Mealbot.",
  "cook.lockNoteLate":
    "Na zamčeném telefonu může časovač zazvonit až o hodinu později, dokud pro Mealbot nepovolíte budíky a připomenutí.",
  "cook.lockNoteAllow": "Povolit",
  "cook.lockNoteQuiet":
    "Na zamčeném telefonu nemusí časovač v tichém režimu ani v režimu soustředění zazvonit, dokud v nastavení telefonu nepovolíte budíky pro Mealbot.",
  "cook.timersChannel": "Časovače při vaření",

  // ─── Meal editor ──────────────────────────────────────────────────────────
  "editor.header": "Úprava: {mealType} (typ jídla nelze změnit)",
  "editor.nameLabel": "Název",
  "editor.name": "Název jídla",
  "editor.totalTime": "Celkový čas (v minutách, nepovinné)",
  "editor.totalTimeLabel": "Celkový čas v minutách",
  "editor.ingredients": "Suroviny",
  "editor.ingredient": "Surovina",
  "editor.needsPositiveAmount": "Každá surovina musí mít kladné množství v gramech.",
  "editor.saving": "Ukládám…",
  "editor.cancel": "Zrušit",
  "editor.save": "Uložit",
  "editor.grams": "g",
  "editor.spice": "koření",
  "editor.addIngredient": "+ Přidat surovinu",
  "editor.steps": "Postup",
  "editor.addStep": "+ Přidat krok",
  "editor.ingredientName": "Název suroviny {n}",
  "editor.ingredientGrams": "Množství suroviny {n} v gramech",
  "editor.ingredientSpice": "Surovina {n} je koření",
  "editor.removeIngredient": "Odebrat surovinu {n}",
  "editor.step": "Krok {n}",
  "editor.removeStep": "Odebrat krok {n}",

  // ─── Fridge ───────────────────────────────────────────────────────────────
  "fridge.title": "Lednice",
  "fridge.titleHintLabel": "Jak se mění obsah lednice",
  "fridge.titleHint":
    "Tady je to, co máte doma. Potvrzený jídelníček si suroviny jen zamluví a\u00a0odečtou se, až jídlo označíte jako uvařené, nejdříve ty s\u00a0nejbližším datem. Když ho pak označíte jako neuvařené, zase se vrátí. „Po jídlech z\u00a0plánu“ ukazuje, co zbude, až všechno naplánované uvaříte. Jen s\u00a0tím počítá další jídelníček. Když tu množství opravíte, nákupní seznam se podle toho hned upraví.",
  "fridge.loginPrompt": "Pro zobrazení a úpravu lednice se prosím přihlaste.",
  "fridge.loading": "Načítání zásob...",
  "fridge.connecting": "Připojování k serveru…",
  "fridge.empty": "Lednice je prázdná.",
  "fridge.addIngredient": "Přidat surovinu",
  "fridge.addShort": "Přidat",
  "fridge.scan": "Naskenovat do lednice",
  "fridge.scanShort": "Naskenovat",
  "fridge.startFresh": "Začít nanovo",
  "fridge.startFreshHintLabel": "O tlačítku „Začít nanovo“",
  "fridge.startFreshHint":
    "Tlačítko „Začít nanovo“ nahradí celý seznam v lednici tím, co teď naskenujete. Hned potom to můžete vrátit. Staré položky se nepočítají jako vyhozené jídlo. Pokud se seznam 14 dní nezmění, aplikace se vás jednou zeptá.",
  "fridge.actions": "Akce lednice",
  "fridge.editItem": "Upravit {name}, {amount}",
  // 1 položka / 2-4 položky / 5+ položek
  "fridge.count_one": "{count} položka",
  "fridge.count_few": "{count} položky",
  "fridge.count_many": "{count} položky",
  "fridge.count_other": "{count} položek",
  "fridge.remove": "Odebrat",
  "fridge.removeAll": "Odebrat vše",
  "fridge.removing": "Odebírám…",
  "fridge.amounts": "Které množství ukázat",
  "fridge.amountsNow": "Doma teď",
  "fridge.amountsLeft": "Po jídlech z\u00a0plánu",
  "fridge.planned": "na plán {amount}",
  "fridge.atHome": "doma {amount}",
  "fridge.sort": "Řadit podle",
  "fridge.sortName": "Název",
  "fridge.sortQty": "Množství",
  "fridge.sortExpires": "Datum",
  "fridge.useSoon": "spotřebovat brzy",
  "fridge.opened": "otevřené",
  "fridge.addToPlan": "Přidat {name} mezi suroviny ke spotřebování",
  "fridge.addToCook": "Přidat {name} mezi suroviny, které použít",
  "fridge.expires": "do {date}",
  "fridge.earliest": "nejdříve {date}",
  "fridge.removeGroupTitle": "Odebrat všechna balení?",
  "fridge.removeItemTitle": "Odebrat surovinu?",
  "fridge.removeItemBody": "Odebrat z lednice „{name}“ ({amount})?",
  // V dialogu odebrání se zobrazí jen při zapnutém sledování plýtvání.
  // "Snědli / Vyhodili" je 1. os. mn. č. minulého času — stejné oslovení jako
  // ve zbytku aplikace, a bez rodu, takže nefunguje jen pro jedno pohlaví.
  "fridge.wasteQuestion": "Kam to zmizelo?",
  "fridge.wasteEaten": "Snědli jsme to",
  "fridge.wasteThrownOut": "Vyhodili jsme to",
  "fridge.wasteOptionalHint": "Nepovinné, odebrat jde i bez odpovědi.",
  "fridge.saveFailed": "Uložení se nezdařilo: {message}",
  "fridge.unknownError": "Neznámá chyba",
  "fridge.dismissNotice": "Zavřít",
  // "balení" is neuter and INVARIANT across number — 1 balení / 3 balení /
  // 5 balení — so these four forms coincide. That is a property of the noun,
  // not an untranslated copy-paste: "dávka" would inflect to dávky / dávek.
  "fridge.batchN": "Balení {n}",
  "fridge.batches_one": "{count} balení",
  "fridge.batches_few": "{count} balení",
  "fridge.batches_many": "{count} balení",
  "fridge.batches_other": "{count} balení",
  // The NUMERAL's agreement does change, even though the noun does not:
  // "všechno 1 balení" / "všechna 3 balení" / "všech 5 balení".
  "fridge.removeGroupBody_one":
    "Odebrat z lednice všechno {count} balení „{name}“?",
  "fridge.removeGroupBody_few":
    "Odebrat z lednice všechna {count} balení „{name}“?",
  "fridge.removeGroupBody_many":
    "Odebrat z lednice všechna {count} balení „{name}“?",
  "fridge.removeGroupBody_other":
    "Odebrat z lednice všech {count} balení „{name}“?",

  // ─── What is left of cooked meals (Rests) ─────────────────────────────────
  "rests.title": "Zbylo z\u00a0vaření",
  "rests.titleFreezer": "Uvařené v\u00a0mrazáku",
  "rests.portions_one": "{count} porce",
  "rests.portions_few": "{count} porce",
  "rests.portions_many": "{count} porce",
  "rests.portions_other": "{count} porcí",
  "rests.frozen": "v\u00a0mrazáku",
  "rests.today": "snězte dnes, nebo zamrazte",
  "rests.tomorrow": "snězte do zítřka",
  "rests.twoDays": "snězte do pozítří",
  "rests.late": "už je to dlouho, raději vyhoďte",
  "rests.eaten": "Snědeno",
  "rests.eatenOne": "Snědena 1 porce",
  "rests.eatenAll": "Snědeno všechno",
  "rests.freeze": "Dát do mrazáku",
  "rests.thrown": "Vyhozeno",
  "rests.more": "{name}: další možnosti",
  "rests.open": "Něco zbylo",
  "rests.left_one": "Zbyla {count} porce",
  "rests.left_few": "Zbyly {count} porce",
  "rests.left_many": "Zbylo {count} porce",
  "rests.left_other": "Zbylo {count} porcí",
  "rests.ask": "Kolik zbylo?",
  "rests.count": "Porce",
  "rests.fewer": "Ubrat porci",
  "rests.moreOf": "Přidat porci",
  "rests.cookedToday": "Uvařeno až dnes",
  "rests.toFreezer": "Dám to do mrazáku",
  "rests.save": "Uložit",
  "rests.saving": "Ukládám…",
  "rests.failed": "Uložení se nepodařilo. Zkontrolujte připojení a zkuste to znovu.",

  // ─── Meals of past days not marked as cooked (PastMeals) ──────────────────
  // Genitive after "u": 1 jídla / 2+ jídel / a fraction (_many) jídla.
  "pastMeals.notice_one": "U {count} jídla z\u00a0minulých dnů nevíme, jestli jste ho uvařili. Jeho suroviny tu proto pořád jsou.",
  "pastMeals.notice_few": "U {count} jídel z\u00a0minulých dnů nevíme, jestli jste je uvařili. Jejich suroviny tu proto pořád jsou.",
  "pastMeals.notice_many": "U {count} jídla z\u00a0minulých dnů nevíme, jestli jste ho uvařili. Jeho suroviny tu proto pořád jsou.",
  "pastMeals.notice_other": "U {count} jídel z\u00a0minulých dnů nevíme, jestli jste je uvařili. Jejich suroviny tu proto pořád jsou.",
  "pastMeals.open": "Projít",
  "pastMeals.title": "Co z\u00a0toho jste uvařili?",
  "pastMeals.message": "Suroviny na zaškrtnutá jídla se z\u00a0lednice odečtou. Na ostatní se tu už ptát nebudeme.",
  "pastMeals.notInHealth": "Do zdravotních údajů v\u00a0telefonu se zpětně nezapíšou.",
  "pastMeals.save": "Uložit",
  "pastMeals.saving": "Ukládám…",
  "pastMeals.failed": "Uložení se nepodařilo. Zkuste to znovu.",

  // ─── Finish screen (B7) ───────────────────────────────────────────────────
  "finish.whatHappens": "Co se stane",
  // Accusative after "na": 1 neuvařené jídlo / 2–4 neuvařená jídla / 5+ neuvařených jídel.
  "finish.food_one": "Suroviny na {count} neuvařené jídlo zůstanou v\u00a0lednici. Jestli jste ho uvařili, nejdřív ho označte jako uvařené.",
  "finish.food_few": "Suroviny na {count} neuvařená jídla zůstanou v\u00a0lednici. Co jste z\u00a0nich uvařili, nejdřív označte jako uvařené.",
  "finish.food_many": "Suroviny na {count} neuvařeného jídla zůstanou v\u00a0lednici. Co jste z\u00a0nich uvařili, nejdřív označte jako uvařené.",
  "finish.food_other": "Suroviny na {count} neuvařených jídel zůstanou v\u00a0lednici. Co jste z\u00a0nich uvařili, nejdřív označte jako uvařené.",
  "finish.foodAllCooked": "Suroviny na tahle jídla se už z\u00a0lednice odečetly.",
  "finish.foodUnknown": "Suroviny na neuvařená jídla zůstanou v\u00a0lednici.",
  "finish.locks": "Jídla pak už nepůjde upravit ani označit jako uvařená.",
  "finish.reopen": "Později ho můžete znovu otevřít.",
  "finish.back": "Zpět bez dokončení",
  "finish.previewFailed": "Nepodařilo se zjistit, jestli je v lednici něco po datu. Dokončit jde i bez toho.",
  "finish.failed": "Jídelníček se nepodařilo dokončit. Nic se nezměnilo. Zkuste to znovu.",

  // ─── Food past its date, on the finish screen ─────────────────────────────
  // "po uvedeném datu": past the STATED date, deliberately not naming which
  // kind. Only the per-row notes name the kind the user picked from the pack.
  // Nothing here claims the food is safe; the user is telling us, not the other
  // way round.
  "expired.title": "Něco po datu?",
  // "položka" declines after the numeral: 1 položka / 2–4 položky / 5+ položek,
  // and the verb agrees with it: "je" for singular, "jsou" for the 2–4 form.
  "expired.body_one": "V lednici je 1 položka po uvedeném datu.",
  "expired.body_few": "V lednici jsou {count} položky po uvedeném datu.",
  "expired.body_many": "V lednici je {count} položky po uvedeném datu.",
  "expired.body_other": "V lednici je {count} položek po uvedeném datu.",
  "expired.whyAsked": "Ptáme se, protože máte v Nastavení zapnuté „Ptát se, kam potravina zmizela“.",
  "expired.dated": "Datum {date}",
  "expired.stillFine": "Nechat · +1 týden",
  "expired.thrownOut": "Vyhodili jsme",
  "expired.skip": "Přeskočit",
  "expired.bestBeforeHint":
    "„Nechat“ posune datum na {date}. Datum minimální trvanlivosti se týká kvality (EFSA), potravinu ověřte zrakem, čichem nebo chutí.",
  "expired.useByNote": "„Nechat“ jde jen u data minimální trvanlivosti. Datum „spotřebujte do“ se neposouvá.",
  "expired.notFromPackNote":
    "„Nechat“ jde jen u data minimální trvanlivosti z obalu. To nastavíte při úpravě položky v Lednici.",
  "expired.skipNote": "Nepovinné. „Přeskočit“ jídelníček dokončí a položky nechá v lednici, jak jsou.",
  // Accusative after "vynechali jsme": 1 položku / 2–4 položky / 5+ položek.
  "expired.leftOut_one": "Vynechali jsme 1 položku po uvedeném datu. Zkontrolujte ji v sekci Lednice.",
  "expired.leftOut_few": "Vynechali jsme {count} položky po uvedeném datu. Zkontrolujte je v sekci Lednice.",
  "expired.leftOut_many": "Vynechali jsme {count} položky po uvedeném datu. Zkontrolujte je v sekci Lednice.",
  "expired.leftOut_other": "Vynechali jsme {count} položek po uvedeném datu. Zkontrolujte je v sekci Lednice.",

  // ─── Fridge item modal ────────────────────────────────────────────────────
  "fridgeItem.addTitle": "Přidat surovinu",
  "fridgeItem.editTitle": "Upravit surovinu",
  "fridgeItem.packOf": "{name} · balení {n} z {total}",
  "fridgeItem.back": "Zpět do lednice",
  "fridgeItem.nameRequired": "Název je povinný",
  "fridgeItem.quantityPositive": "Zadejte množství větší než 0",
  "fridgeItem.namePlaceholder": "např. kuřecí prsa",
  "fridgeItem.quantity": "Množství",
  "fridgeItem.unit": "Jednotka",
  "fridgeItem.pieceWeight": "1 ks ≈ {weight} g",
  "fridgeItem.pieceWeightLabel": "Hmotnost jednoho kusu v gramech",
  "fridgeItem.pieceWeightRequired": "Zadejte, kolik váží jeden kus, nejvýš 5000 g",
  "fridgeItem.drained": "Počítá se bez nálevu: z běžné plechovky o hmotnosti {total} g zbude {grams} g.",
  "fridgeItem.expiration": "Datum",
  "fridgeItem.dateKind": "Datum z obalu?",
  "fridgeItem.dateKindNone": "Ne",
  "fridgeItem.dateKindUseBy": "Ano, Spotřebujte do",
  "fridgeItem.dateKindBestBefore": "Ano, Minimální trvanlivost do",
  "fridgeItem.typePackDate": "Zadejte datum vytištěné na obalu.",
  "fridgeItem.opened": "Otevřené balení",
  "fridgeItem.openedNote": "Když víme, jak dlouho potravina po otevření vydrží, zkrátíme jí datum. Z více balení se otevře jedno.",
  "fridgeItem.closedNote": "Datum zůstane, jak je. Opravte ho podle obalu.",
  "fridgeItem.needToUse": "Spotřebovat brzy",
  "fridgeItem.needToUseNote": "Nové jídlo ji předvyplní mezi suroviny k použití.",
  "fridgeItem.save": "Uložit",
  "fridgeItem.name": "Název",
  "unit.g": "g",
  "unit.ml": "ml",
  "unit.ks": "ks",
  "unit.pieces_one": "{count} ks",
  "unit.pieces_few": "{count} ks",
  "unit.pieces_many": "{count} ks",
  "unit.pieces_other": "{count} ks",
  "tin.drained_one": "{count} plechovka ({grams} g po slití)",
  "tin.drained_few": "{count} plechovky ({grams} g po slití)",
  "tin.drained_many": "{count} plechovky ({grams} g po slití)",
  "tin.drained_other": "{count} plechovek ({grams} g po slití)",
  "tin.whole_one": "{count} plechovka ({grams} g)",
  "tin.whole_few": "{count} plechovky ({grams} g)",
  "tin.whole_many": "{count} plechovky ({grams} g)",
  "tin.whole_other": "{count} plechovek ({grams} g)",
  "tin.part": "{grams} g po slití",
  "spoon.table_one": "{count} lžíce ({grams} g)",
  "spoon.table_few": "{count} lžíce ({grams} g)",
  "spoon.table_many": "{count} lžíce ({grams} g)",
  "spoon.table_other": "{count} lžic ({grams} g)",
  "spoon.tea_one": "{count} lžička ({grams} g)",
  "spoon.tea_few": "{count} lžičky ({grams} g)",
  "spoon.tea_many": "{count} lžičky ({grams} g)",
  "spoon.tea_other": "{count} lžiček ({grams} g)",
  "spoon.halfTea": "půl lžičky ({grams} g)",
  "spoon.cloves_one": "{count} stroužek ({grams} g)",
  "spoon.cloves_few": "{count} stroužky ({grams} g)",
  "spoon.cloves_many": "{count} stroužku ({grams} g)",
  "spoon.cloves_other": "{count} stroužků ({grams} g)",

  // ─── Receipt scanner ──────────────────────────────────────────────────────
  "receipt.selectFile": "Vyberte obrázek účtenky nebo PDF",
  "receipt.fromClipboard": "Ze schránky",
  "receipt.clipboardReading": "Čtu schránku…",
  "receipt.clipboardEmpty": "Ve schránce není obrázek ani text. Nejdřív zkopírujte snímek obrazovky nebo text objednávky. PDF na počítači vložte klávesami Ctrl+V, jinak ho vyberte jako soubor.",
  "receipt.clipboardFailed": "Schránku se nepodařilo přečíst. Povolte vložení, nebo vyberte soubor.",
  "receipt.openingCamera": "Otevírám fotoaparát…",
  "receipt.cameraPreview": "Náhled fotoaparátu",
  "receipt.waitingForCamera": "Čekání na fotoaparát…",
  "receipt.capture": "Vyfotit",
  "receipt.startingCamera": "Spouštím fotoaparát…",
  "receipt.reviewIntro": "Než položky přidáte do lednice, zkontrolujte je.",
  "receipt.expiresHintLabel": "O datu",
  "receipt.expiresHint":
    "Data jsou odhad, nečtou se z obalu. Když Mealbot přiřadí potravinu k americké tabulce USDA FoodKeeper a ta uvádí dobu v lednici ve dnech nebo týdnech, datum vychází ze spodní hranice této doby. U ostatních potravin, nebo když AI usoudí, že balení vydrží mnohem déle (třeba mražené), datum odhadne AI. Obojí se počítá od data na účtence, nebo od dneška. Otevřené balení se označí jako „spotřebovat brzy“ a datum dostane, jen když tabulka uvádí dobu po otevření. Pokud je na obalu jiné datum, opravte ho.",
  "receipt.noItems": "Na účtence nebyly nalezeny žádné potraviny.",
  "receipt.qty": "Množství",
  "receipt.expires": "Datum",
  "receipt.useSoon": "spotřebovat brzy",
  "receipt.add": "Přidat do lednice",
  "receipt.adding": "Přidávám...",
  "receipt.added": "Položky byly přidány do lednice!",
  "receipt.resultNew": "Nová položka",
  "receipt.resultTotal": "V lednici celkem: {amount}",
  "receipt.itemRemove": "Odebrat položku {n}",
  "receipt.groupReceipt_one": "Účtenka · {count} položka",
  "receipt.groupReceipt_few": "Účtenka · {count} položky",
  "receipt.groupReceipt_many": "Účtenka · {count} položky",
  "receipt.groupReceipt_other": "Účtenka · {count} položek",
  "receipt.groupFoodPhoto_one": "Fotka jídla · {count} položka",
  "receipt.groupFoodPhoto_few": "Fotka jídla · {count} položky",
  "receipt.groupFoodPhoto_many": "Fotka jídla · {count} položky",
  "receipt.groupFoodPhoto_other": "Fotka jídla · {count} položek",
  "receipt.itemName": "Název položky {n}",
  "receipt.itemQty": "Množství položky {n}",
  "receipt.itemExpiration": "Datum položky {n}",
  "receipt.itemNeedToUse": "Položku {n} spotřebovat brzy",
  "receipt.cameraDenied": "Přístup k fotoaparátu byl odepřen. Můžete místo toho nahrát fotku.",
  "receipt.cameraNotFound": "Fotoaparát nebyl nalezen. Můžete místo toho nahrát fotku.",
  "receipt.cameraFailed": "Fotoaparát se nepodařilo otevřít. Můžete místo toho nahrát fotku.",
  "receipt.captureFailed": "Fotku se nepodařilo pořídit. Zkuste nějakou nahrát.",
  "receipt.scanFailed": "Účtenku se nepodařilo naskenovat.",
  "receipt.mergeFailed": "Položky se nepodařilo sloučit.",
  "receipt.cancel": "Zrušit",
  "receipt.scanning": "Skenuji účtenku... Může to pár sekund trvat.",
  "receipt.colIngredient": "Surovina",
  "receipt.colNeedToUse": "Spotřebovat brzy?",
  "receipt.takePhoto": "Vyfotit",
  "receipt.heading": "Naskenovat do lednice",
  "receipt.openedAsk": "Otevřené balení ({amount}). Kolik zbývá?",
  "receipt.nameNew": "„{name}“ zatím neznáme. Je to správný název?",
  "receipt.nameChanged": "Přečetli jsme „{read}“ a říkáme tomu „{name}“. Je to správně?",
  "receipt.nameYes": "Ano",
  "receipt.nameNo": "Ne",
  "receipt.nameThanks": "Děkujeme.",
  "receipt.nameThanksNo": "Děkujeme. Správný název můžete napsat přímo do řádku.",
  "receipt.leftAlmostEmpty": "skoro nic",
  "receipt.itemLeft": "Položka {n}: zbývá {amount}",
  "receipt.rowNeedsQty": "Řádek {n} ({name}) potřebuje množství větší než 0.",
  "receipt.unnamed": "bez názvu",
  "receipt.sourceLabel": "Co skenujete?",
  "receipt.sourceReceipt": "Účtenku",
  "receipt.sourceFoodPhoto": "Fotku jídla",
  "receipt.foodPhotoHintLabel": "O fotkách jídla",
  "receipt.foodPhotoHint": "Vyfoťte přímo jídlo: polici, tašku s nákupem nebo jedno balení. Množství jsou odhady, proto je zkontrolujte. U otevřeného balení se zeptáme, kolik zbývá, a označíme ho jako „spotřebovat brzy“.",
  "receipt.selectFoodPhoto": "Vyberte fotku jídla",
  "receipt.scanningFoodPhoto": "Prohlížím fotku... Může to pár sekund trvat.",
  "receipt.noItemsFoodPhoto": "Na fotce nebylo nalezeno žádné jídlo.",
  "receipt.addAnother": "Přidat další fotku nebo účtenku",
  "receipt.alsoInOtherScan": "Je i v jiném skenu. Pokud jde o stejnou potravinu, jednu odeberte.",
  "receipt.pastDate": "Po datu",
  "receipt.rateLimited": "Příliš mnoho skenů najednou. Chvíli počkejte a zkuste to znovu.",
  "receipt.mergeConnectionLost":
    "Spojení se přerušilo, takže nevíme, jestli se položky přidaly. Než je přidáte znovu, zkontrolujte seznam v lednici.",

  // ─── Start fresh (RestockDialog) ──────────────────────────────────────────
  "restock.title": "Začít nanovo",
  // "položka": 1 položka / 2–4 položky / 5+ položek; _many is a fraction, never hit.
  "restock.replaces_one": "Uložením nahradíte seznam v lednici ({count} položka) tím, co teď naskenujete.",
  "restock.replaces_few": "Uložením nahradíte seznam v lednici ({count} položky) tím, co teď naskenujete.",
  "restock.replaces_many": "Uložením nahradíte seznam v lednici ({count} položky) tím, co teď naskenujete.",
  "restock.replaces_other": "Uložením nahradíte seznam v lednici ({count} položek) tím, co teď naskenujete.",
  "restock.shared": "Lednici sdílíte. Nový seznam uvidí místo starého všichni v domácnosti.",
  // Instrumental: touto 1 položkou / těmito 2, 5 položkami.
  "restock.save_one": "Nahradit lednici touto {count} položkou",
  "restock.save_few": "Nahradit lednici těmito {count} položkami",
  "restock.save_many": "Nahradit lednici těmito {count} položkami",
  "restock.save_other": "Nahradit lednici těmito {count} položkami",
  "restock.changedMeanwhile": "Seznam v lednici mezitím někdo změnil. Uložením teď nahradíte i tuto změnu.",
  "restock.saving": "Ukládám…",
  "restock.saveFailed": "Uložení se nepodařilo. Naskenované položky tu zůstaly, takže to můžete zkusit znovu.",
  "restock.emptyNow": "Vyprázdnit lednici",
  "restock.done_one": "V lednici je teď {count} položka",
  "restock.done_few": "V lednici jsou teď {count} položky",
  "restock.done_many": "V lednici je teď {count} položky",
  "restock.done_other": "V lednici je teď {count} položek",
  "restock.undo": "Vrátit zpět",
  "restock.undoFailed": "Vrácení se nepodařilo. Zkuste to znovu.",
  "restock.undoRefused": "Od uložení se lednice změnila, takže změnu už nejde vrátit. Zkontrolujte seznam v sekci Lednice.",
  "restock.close": "Zavřít",
  // "den": 1 den / 2-4 dny / 5+ dní; _many is a fraction (1,5 dne), never hit.
  "restock.promptTitle": "Začít nanovo?",
  "restock.promptMessage_one":
    "Seznam v lednici se nezměnil už {count} den. Chcete ho sestavit znovu z fotek jídla a posledních účtenek?",
  "restock.promptMessage_few":
    "Seznam v lednici se nezměnil už {count} dny. Chcete ho sestavit znovu z fotek jídla a posledních účtenek?",
  "restock.promptMessage_many":
    "Seznam v lednici se nezměnil už {count} dne. Chcete ho sestavit znovu z fotek jídla a posledních účtenek?",
  "restock.promptMessage_other":
    "Seznam v lednici se nezměnil už {count} dní. Chcete ho sestavit znovu z fotek jídla a posledních účtenek?",
  "restock.notNow": "Teď ne",

  // ─── Plan catalog ─────────────────────────────────────────────────────────
  "plans.title": "Moje jídelníčky",
  "planStatus.draft": "návrh",
  "planStatus.planned": "naplánováno",
  "planStatus.active": "probíhá",
  "planStatus.cooked": "uvařeno",
  "planStatus.finished": "dokončeno",
  "plans.loading": "Načítání jídelníčků...",
  "plans.empty": "Zatím žádné jídelníčky. První si vytvořte v sekci Nové.",
  "plans.opening": "Načítání...",
  "plans.delete": "Smazat",
  "plans.deleting": "Mažu…",
  "plans.repeat": "Zopakovat",
  "plans.finish": "Dokončit",
  "plans.repeating": "Kopíruji…",
  "plans.repeatFailed": "Jídelníček se nepodařilo zopakovat. Zkuste to prosím znovu.",
  "plans.deleteTitle": "Smazat tento jídelníček?",
  "plans.deleteBody": "Tímto trvale smažete jídelníček na {range} ({size}). Akci nelze vrátit zpět.",
  "plans.deleteBodyUndated": "Tímto trvale smažete jídelníček vytvořený {date} ({size}). Akci nelze vrátit zpět.",
  "plans.deleteShared": "Jídelníček zmizí všem ve vaší domácnosti.",
  "plans.deleteSharedDraft": "Pokud tento návrh vidí ještě někdo z vaší domácnosti, zmizí i jemu.",
  "plans.openFailed": "Jídelníček se nepodařilo otevřít. Zkuste to prosím znovu.",
  "plans.deleteFailed": "Jídelníček se nepodařilo smazat.",
  "plans.dateFailed": "Datum jídelníčku se nepodařilo změnit. Zkuste to prosím znovu.",
  "plans.move": "Přesunout na toto datum",
  "plans.clearDate": "Odebrat datum",
  "plans.loadFailed": "Jídelníčky se nepodařilo načíst.",
  "plans.retry": "Zkusit znovu",
  "plans.inProgress": "Probíhá",
  "plans.upcoming": "Naplánováno",
  "plans.ended": "Skončilo",
  "plans.drafts": "Návrh",
  "plans.finished": "Dokončené",
  "plans.draft": "Návrh",
  "plans.cardFrom": "Od {date}",
  "plans.cardMade": "Vytvořeno {date}",
  "plans.range": "{from} až {to}",
  "plans.days_one": "{count} den",
  "plans.days_few": "{count} dny",
  "plans.days_many": "{count} dne",
  "plans.days_other": "{count} dní",
  "plans.meals_one": "{count} jídlo",
  "plans.meals_few": "{count} jídla",
  "plans.meals_many": "{count} jídla",
  "plans.meals_other": "{count} jídel",
  "plans.people_one": "{count} člověk",
  "plans.people_few": "{count} lidé",
  "plans.people_many": "{count} člověka",
  "plans.people_other": "{count} lidí",
  "plans.cooked": "{cooked} z {total} uvařeno",
  "plans.menu": "Možnosti jídelníčku {title}",

  // ─── Plan calendar ────────────────────────────────────────────────────────
  "calendar.previousMonth": "Předchozí měsíc",
  "calendar.nextMonth": "Další měsíc",
  "calendar.today": "Dnes",
  "calendar.legend": "Stav jídla",
  "calendar.start": "Začátek",
  "calendar.reschedulePlan": "Začátek jídelníčku {id}",
  "calendar.plan": "Jídelníček",
  "calendar.mealCooked": "Uvařeno",
  "calendar.mealPlanned": "Naplánováno",
  "calendar.mealDraft": "Návrh ke schválení",
  "calendar.mealDraftShort": "Návrh",
  "calendar.mealNotCooked": "Neuvařeno",
  "calendar.fromLeftovers": "Ze zbytků",
  "calendar.mealLabel": "{date}, {type}, {status}: {name}",
  // {month} arrives in the LOCATIVE from monthLabelIn ("srpnu 2026"), so this
  // reads "V srpnu 2026 …". It used to say "V měsíci {month}", which dodges the
  // declension by apposition — grammatical, but it reads like a form letter.
  "calendar.emptyMonth": "V {month} nejsou naplánované žádné jídelníčky. Přiřaďte jídelníčku datum začátku a objeví se tady.",
  "calendar.loading": "Načítání…",
  "calendar.scheduled": "Naplánované jídelníčky",
  "calendar.openPlan": "Otevřít",
  "calendar.openingPlan": "Otevírám…",
  "calendar.rescheduleFailed": "Jídelníček se nepodařilo přeplánovat. Zkuste to prosím znovu.",

  // ─── Navigation (screens) ─────────────────────────────────────────────────
  "nav.main": "Hlavní navigace",
  "nav.today": "Dnes",
  "nav.plans": "Plány",
  "nav.new": "Nové",
  "nav.newMeal": "Nové jídlo",
  "nav.fridge": "Lednice",
  "nav.shopping": "Nákup",
  "nav.shoppingCount": "Nákup · {count}",
  "nav.panel": "Lednice a nákup",
  "nav.skipToScreen": "Přeskočit na hlavní obsah",
  "nav.skipToPanel": "Přeskočit na lednici a nákup",
  "nav.planSections": "Části plánů",
  "nav.mealPlans": "Jídelníčky",
  "nav.allPlans": "Všechny jídelníčky",
  "nav.planInProgress": "Probíhá · {cooked} z {total} uvařeno",
  "nav.planEnded": "Skončil · {cooked} z {total} uvařeno",
  "nav.planFinished": "Dokončeno",
  "nav.calendar": "Kalendář",
  "nav.cookbook": "Kuchařka",
  "nav.account": "Účet a nastavení",
  "nav.todayEmpty": "Žádný jídelníček není otevřený. Otevřete některý ze svých plánů, nebo vytvořte nový.",
  "nav.todayFirst": "Zatím nemáte žádný jídelníček. Vytvořte si první a\u00a0dnešní jídla uvidíte tady.",
  "install.text": "Přidejte si Mealbot na plochu telefonu a\u00a0jídelníček otevřete jedním klepnutím.",
  "install.add": "Přidat na plochu",
  "install.later": "Teď ne",
  "today.ended": "Jídelníček na {range} skončil. Uvařeno {cooked}\u00a0z\u00a0{total}.",
  "today.endedFood": "Suroviny se z\u00a0lednice odečítají, až když jídlo označíte jako uvařené. Co jste uvařili, to nejdřív označte, ať s\u00a0jejich surovinami další jídelníček nepočítá.",
  "today.notStarted": "Jídelníček na {range} ještě nezačal.",
  "today.planNext": "Naplánovat další",
  "today.openPlan": "Otevřít jídelníček",
  "today.planFrom": "Jídelníček od {date}",
  "today.dayOf": "{n}. den z {total}",
  "today.prevDay": "Předchozí den",
  "today.nextDay": "Následující den",
  "today.menu": "Akce jídelníčku",
  "today.back": "Zpět na den",
  "today.mealsLabel": "Jídla dne",
  "draft.toApprove": "Návrh ke schválení",
  "draft.days_one": "{count} den",
  "draft.days_few": "{count} dny",
  "draft.days_many": "{count} dne",
  "draft.days_other": "{count} dní",
  "draft.meals_one": "{count} jídlo",
  "draft.meals_few": "{count} jídla",
  "draft.meals_many": "{count} jídla",
  "draft.meals_other": "{count} jídel",
  "draft.from": "Od {date}",
  "draft.title": "Návrh jídelníčku",
  "draft.nothingLocked": "Zatím nic není zamčené.",
  "draft.lock": "Zamknout: {meal}",
  "draft.gridLabel": "Návrh po dnech",
  "draft.dayColumn": "Den",
  "draft.mealN": "{n}. jídlo",
  "draft.back": "Zpět na návrh",
  "draft.editing": "Upravuje se",
  "draft.openEditing": "Otevřít recept {meal}",

  // ─── Cookbook ─────────────────────────────────────────────────────────────
  "cookbook.title": "Kuchařka",
  "cookbook.loading": "Načítání…",
  "cookbook.search": "Hledat recepty",
  "cookbook.back": "Zpět do kuchařky",
  "cookbook.loadFailed": "Kuchařku se nepodařilo načíst.",
  "cookbook.showMore": "Zobrazit další recepty",
  "cookbook.moreFailed": "Další recepty se nepodařilo načíst. Zkuste to znovu.",
  "cookbook.noMatches": "Vašemu hledání neodpovídá žádný recept.",
  "cookbook.empty": "Vaše kuchařka je prázdná.",
  "cookbook.inPlans": "Když jste některé z\u00a0těchto jídel dlouho neměli, Mealbot ho občas zařadí do jídelníčku.",
  "cookbook.emptyHint": "Klepněte na srdíčko u receptu v plánovači nebo v Uvařit hned a recept zůstane tady.",
  "cookbook.allergens": "Pozor, někdo z\u00a0vaší domácnosti se tomuhle vyhýbá: {allergens}.",
  "cookbook.ingredients": "Suroviny",
  "cookbook.servings": "Porce",
  "cookbook.fewerServings": "Méně porcí",
  "cookbook.moreServings": "Více porcí",
  "cookbook.steps": "Postup",
  "cookbook.removeTitle": "Odebrat z kuchařky?",
  "confirm.cancel": "Zrušit",
  "confirm.delete": "Smazat",
  "confirm.deleting": "Mažu…",
  "cookbook.removeBody":
    "Odebrat „{name}“ z kuchařky? Recept z jídelníčku můžete později znovu přidat přímo z něj. Recept z režimu Uvařit hned už vrátit nepůjde.",
  "cookbook.remove": "Odebrat",
  "cookbook.removing": "Odebírám…",
  "cookbook.removeFromCookbook": "Odebrat z kuchařky",
  "cookbook.removeFailed": "Recept se nepodařilo odebrat. Zkuste to znovu.",
  "cookbook.copy": "Kopírovat",
  "cookbook.copied": "Zkopírováno ✓",
  "cookbook.copyFailed": "Nešlo zkopírovat",
  "cookbook.copyLabel": "Kopírovat recept jako text",
  "cookbook.removeNamed": "Odebrat {name} z kuchařky",
  "cookbook.removeLabel": "Odebrat z kuchařky",
  "cookbook.addLabel": "Přidat do kuchařky",

  // ─── Planner heading ──────────────────────────────────────────────────────
  "planner.heading": "Nové jídlo",

  // ─── Planner: an edit that brought a declared allergen back ───────────────
  "planner.editAllergenHeadline": "Pozor, v\u00a0receptu je: {allergens}.",
  "planner.editAllergenPlan": "Tomu se má tento jídelníček vyhnout.",
  "planner.editAllergenSaved": "Změnu jsme uložili, je to váš recept. Jen chceme, abyste o tom věděli.",
  "planner.editAllergenInStep": "V postupu: {text}",
  "planner.notForTheChild": "Není pro nejmladší dítě, které to bude jíst:",
  "planner.editAllergenDismiss": "Zavřít upozornění",

  // ─── Planner: an edit the allergen check could not run on ─────────────────
  "planner.editUncheckedHeadline": "Tato úprava nebyla zkontrolována na alergie.",
  "planner.editUncheckedBody":
    "Někdo, pro koho jídelníček je, má diety nebo alergie, které teď nemůžeme použít, nebo byly smazány. Úpravu jsme možná neporovnali se vším, čemu se má vyhnout. Změnu jsme uložili.",
  "planner.editUncheckedAlso":
    "U\u00a0někoho jsme ji možná nezkontrolovali celou: některé diety nebo alergie teď nemůžeme použít, nebo byly smazány.",

  // ─── The crash screen (ErrorBoundary) ─────────────────────────────────────
  "crash.title": "Něco se pokazilo",
  "crash.body":
    "Aplikace se na téhle obrazovce zastavila. Co jste si uložili, zůstalo. Načtěte prosím stránku znovu, a když se to bude opakovat, napište nám na info@trymealbot.com.",
  "crash.reload": "Načíst znovu",

  // ─── The same two notices on an edited Cook Now recipe ────────────────────
  "cookNow.editAllergenRecipe": "Tomu se měl tento recept vyhnout.",
  "cookNow.editUncheckedBody":
    "Kontrola se nepovedla, projděte si proto suroviny a postup sami. Vaše změna v receptu zůstala.",

  // ─── Feedback modal ───────────────────────────────────────────────────────
  "feedback.title": "Poslat zpětnou vazbu",
  "feedback.intro": "Našli jste chybu nebo máte nápad? Napište nám. Opravdu nám to pomáhá Mealbota zlepšovat.",
  "feedback.type": "Typ",
  "feedback.details": "Podrobnosti",
  "feedback.detailsPlaceholder":
    "Co se stalo, nebo co byste si přáli? Čím víc podrobností, tím lépe.",
  "feedback.cancel": "Zrušit",
  "feedback.send": "Odeslat",
  // Věcně totéž co cs/privacy.html o zpětné vazbě: co jde do evidence chyb a kdo to tam čte.
  "feedback.aiConsent":
    "Souhlasím, aby hlášení, která odsud pošlu, četl a\u00a0pomáhal řešit Claude, asistent s\u00a0umělou inteligencí od společnosti Anthropic, a\u00a0aby je Anthropic mohl použít k\u00a0trénování své umělé inteligence. Platí to i\u00a0pro to, co v\u00a0nich napíšu o\u00a0svém zdraví, třeba o\u00a0alergii.",
  "feedback.aiConsentNote":
    "Je to na vás a\u00a0kdykoli to tady můžete změnit. Hlášení nám přijde i\u00a0bez souhlasu, jen ho nedostane Claude. Obrázek nedostane nikdy. Více v\u00a0{privacy}.",
  "feedback.aiConsentNote.privacyLink": "Zásadách ochrany osobních údajů",
  "feedback.sending": "Odesílám…",
  "feedback.tooShort": "Napište prosím trochu více podrobností.",
  "feedback.failed": "Zpětnou vazbu se nepodařilo odeslat.",
  "feedback.attachScreenshot": "📎 Přiložit screenshot",
  "feedback.pasteHint": "Obrázek můžete do tohoto pole i vložit (Ctrl/Cmd+V).",
  "feedback.removeScreenshot": "Odebrat",
  "feedback.screenshotAlt": "Náhled přiloženého screenshotu",
  "feedback.screenshotUnsupportedType": "Prosím, přiložte obrázek ve formátu PNG nebo JPEG.",
  "feedback.screenshotTooLarge": "Tento obrázek je příliš velký (max. 3 MB). Zkuste menší screenshot.",
  "feedback.screenshotEmpty": "Tento obrázkový soubor je prázdný. Zkuste ho přiložit znovu.",
  "feedback.screenshotReadFailed": "Obrázek se nepodařilo načíst. Zkuste ho přiložit znovu.",
  "feedback.thanksTitle": "Díky, máme to. 🙏",
  "feedback.thanksBody": "Vaše hlášení míří k týmu. Čteme každé.",
  "feedback.done": "Hotovo",
  "feedback.bubbleLabel": "Nahlásit problém nebo nápad",
  "feedback.pickHint": "Klikněte na to, co chcete nahlásit, nebo táhnutím označte oblast.",
  "feedback.pickHintTouch": "Ťukněte na to, co chcete nahlásit.",
  "feedback.pickSkip": "Nahlásit bez ukázání",
  "feedback.pickCancel": "Zrušit",
  "feedback.aboutElement": "Týká se: „{label}“",
  "feedback.aboutArea": "Týká se: označené oblasti",
  "feedback.aboutSomething": "Týká se: místa, na které jste ukázali",
  "feedback.repick": "Ukázat znovu",
  "feedback.addPicture": "📷 Přidat obrázek této obrazovky",
  "feedback.pictureBusy": "Pořizuji obrázek",
  "feedback.pictureLarger": "Zobrazit obrázek větší",
  "feedback.pictureSmaller": "Zobrazit obrázek menší",
  "feedback.pictureFailed": "Obrázek se nepodařilo pořídit. Můžete ho vložit nebo přiložit sami.",
  "feedback.pictureNotice": "Před odesláním si obrázek prohlédněte: je na něm vaše obrazovka tak, jak byla, třeba i nastavení stravy a alergenů.",
  "feedbackKind.bug": "🐞 Něco nefunguje",
  "feedbackKind.feature": "💡 Nápad / návrh funkce",
  "feedbackKind.other": "💬 Něco jiného",

  // ─── Plurals ──────────────────────────────────────────────────────────────
  // 1 minuta · 2–4 minuty · 1,5 minuty · 0 a 5+ minut.

  "billing.paywall.title": "Je potřeba předplatné",
  "billing.paywall.titleTrial": "Prvních 10 dní zdarma",
  // "10denní" is written as one word — Czech fuses a numeral with the
  // adjective it forms, where English hyphenates ("10-day").
  "billing.paywall.body":
    "Generování jídelníčků a receptů vyžaduje aktivní předplatné. Začněte " +
    "10denní zkušební verzí zdarma: než skončí, nic vám nenaúčtujeme a " +
    "zrušit ji můžete kdykoli.",
  "billing.paywall.bodyUnpaid":
    "Nové jídelníčky a recepty jsou pozastavené, protože poslední platba neproběhla. Na zabezpečené stránce Stripe můžete aktualizovat kartu a\u00a0uhradit nezaplacenou fakturu. Všechno, co máte uložené, vám zůstává.",
  "billing.paywall.titleSubscribed": "Předplatné už máte",
  "billing.paywall.titleCovered": "Přístup už máte",
  "billing.paywall.bodySubscribed":
    "Další jsme nezačali. Předplatné, faktury a\u00a0platební kartu spravujete na zabezpečené stránce Stripe.",
  "billing.paywall.bodyApple":
    "Další jsme nezačali. To vaše je z\u00a0App Storu a\u00a0spravujete ho ve svém účtu Apple.",
  "billing.paywall.bodyAppleFailed":
    "Nové jídelníčky a\u00a0recepty jsou pozastavené, protože platba za předplatné z\u00a0App Storu neprošla. Způsob platby upravíte ve svém účtu Apple. Všechno, co máte uložené, vám zůstává.",
  "billing.paywall.bodyGoogle":
    "Další jsme nezačali. To vaše je z\u00a0Google Play a\u00a0spravujete ho tam.",
  "billing.paywall.bodyGoogleFailed":
    "Nové jídelníčky a\u00a0recepty jsou pozastavené, protože platba za předplatné z\u00a0Google Play neprošla. Opravíte ji v\u00a0Google Play. Všechno, co máte uložené, vám zůstává.",
  "billing.paywall.bodyNoTrial":
    "Generování jídelníčků a receptů vyžaduje aktivní předplatné. Zkušební verze zdarma už pro tento účet není, takže na platební stránce uvidíte plnou cenu dřív, než zaplatíte.",
  // "zkušební verze" as in the body right above, so the dialog uses one term.
  "billing.paywall.allowanceHintLabel": "O limitu využití AI",
  "billing.paywall.allowanceHint":
    "Na celou zkušební verzi má vaše domácnost jeden společný limit využití AI, potom jeden na každý kalendářní měsíc. Když ho vyčerpáte, nebudete moci vytvářet nové jídelníčky a recepty ani skenovat až do začátku dalšího období.",
  "billing.paywall.perks": "S\u00a0předplatným máte:",
  "billing.paywall.perk.plan": "Jídelníčky na více dní i\u00a0s\u00a0nákupním seznamem",
  "billing.paywall.perk.recipe": "Recept na teď z\u00a0toho, co máte doma",
  "billing.paywall.perk.scan": "Skenování účtenek a\u00a0fotek nákupu do lednice",
  "billing.paywall.perk.repeat": "Opakování hotových jídelníčků",
  "billing.paywall.perk.household": "Přístup pro celou domácnost, až 6\u00a0účtů",
  "billing.paywall.planGroup": "Varianta předplatného",
  "billing.paywall.monthly": "Měsíčně",
  // Decimal comma, symbol after the number with a non-breaking space.
  "billing.paywall.monthlyPrice": "4,99 €",
  "billing.paywall.monthlySub": "za měsíc",
  "billing.paywall.annual": "Ročně",
  "billing.paywall.annualPrice": "2,99 €",
  "billing.paywall.annualSub": "za měsíc, účtováno 35,88\u00a0€ ročně",
  // Czech puts a space before the percent sign.
  "billing.paywall.annualBadge": "Ušetříte 40 %",
  "billing.paywall.later": "Teď ne",
  "billing.paywall.start": "Vyzkoušet zdarma",
  "billing.paywall.subscribe": "Aktivovat předplatné",
  "billing.paywall.starting": "Spouštím…",
  "billing.paywall.trialHintLabel": "O zkušební verzi zdarma",
  "billing.paywall.trialHint":
    "Zkušební verze zdarma je jen jedna na účet, na domácnost a na platební kartu. Pokud ji už měl váš účet nebo někdo z vaší domácnosti, platební stránka vám před zaplacením ukáže plnou cenu. Pokud byla vaše karta použita pro zkušební verzi na jiném účtu, žádná nezačne a nic vám nenaúčtujeme.",
  // "souhlasit s" + instrumental, the same government as `auth.acceptTerms`,
  // which is why both share the two link labels.
  "billing.paywall.legal": "Předplatným souhlasíte s {terms} a {privacy}.",

  // Aplikace v telefonu (AppStorePaywall); viz en.ts. Nic tu nesmí posílat
  // platit na web.
  "billing.app.title": "Předplatné Mealbotu",
  "billing.app.body":
    "Mealbot vám sestaví jídelníček, napíše recepty z\u00a0toho, co máte doma, a\u00a0z\u00a0fotek načte lednici i\u00a0účtenky. Lednice, nákupní seznam a\u00a0uložené jídelníčky i\u00a0recepty fungují i\u00a0bez předplatného. Předplatné platí v\u00a0aplikaci i\u00a0na webu.",
  "billing.app.perYear": "za rok",
  "billing.app.apple.renewal":
    "Platíte přes svůj účet Apple. Předplatné se samo obnovuje na další měsíc nebo rok, dokud ho tam nezrušíte.",
  "billing.app.google.renewal":
    "Platíte přes svůj účet Google. Předplatné se samo obnovuje na další měsíc nebo rok, dokud ho v\u00a0Google Play nezrušíte.",
  "billing.app.allowance":
    "Na každý kalendářní měsíc má vaše domácnost jeden společný limit využití AI. Když ho vyčerpáte, nové jídelníčky, recepty a\u00a0skenování budou zase dostupné od dalšího měsíce.",
  "billing.app.restore": "Obnovit nákupy",
  "billing.app.unavailable": "Předplatné teď v\u00a0aplikaci nejde koupit.",
  "billing.app.google.nothingFound": "Na vašem účtu Google jsme nenašli žádné aktivní předplatné Mealbotu.",
  "billing.app.apple.nothingFound": "Na vašem účtu Apple jsme nenašli žádné aktivní předplatné Mealbotu.",
  "billing.app.google.purchaseFailed": "Google Play nákup nedokončil. Zkuste to prosím znovu.",
  "billing.app.apple.purchaseFailed": "Apple nákup nedokončil. Zkuste to prosím znovu.",
  "billing.app.google.storeUnreachable": "Nepodařilo se spojit s\u00a0Google Play. Zkuste to prosím znovu.",
  "billing.app.apple.storeUnreachable": "Nepodařilo se spojit s\u00a0App Storem. Zkuste to prosím znovu.",
  "billing.app.notSettled": "Nákup se teď nepodařilo připsat k\u00a0vašemu účtu. Zkuste to prosím za chvíli znovu.",
  "billing.app.google.unsettledBody":
    "Google o\u00a0vašem nákupu ví, ale na účtu Mealbotu ho zatím nemáte. Když se to do tří dnů nepovede napravit, Google vám peníze vrátí.",
  "billing.app.apple.unsettledBody": "Apple o\u00a0vašem nákupu ví, ale na účtu Mealbotu ho zatím nemáte. Nepřijdete o\u00a0něj.",
  "billing.app.waitingTitle": "Čeká se na schválení",
  "billing.app.waitingBody":
    "Nákup musí ještě někdo schválit, nebo ho chce potvrdit vaše banka. Předplatné se pak spustí samo, takže okno můžete zavřít.",
  "billing.app.moveTitle": "Převést předplatné na tento účet?",
  "billing.app.move": "Převést sem",
  "billing.app.activeTitle": "Předplatné máte aktivní",
  "billing.app.webManaged":
    "Předplatné jste si pořídili na webu Mealbotu. Tam ho také spravujete, i\u00a0s\u00a0fakturami a\u00a0platební kartou.",
  "billing.app.webFailed": "⚠️ Platba za předplatné z\u00a0webu Mealbotu neprošla.",
  "billing.app.compedBilled":
    "⚠️ Přístup máte zdarma, ale předplatné z\u00a0webu Mealbotu pořád běží a\u00a0budeme vám ho účtovat. Tam ho také můžete zrušit.",

  // A comma, not a dash, joins the state to its date. "obnovuje se" (renews)
  // and "končí" (ends) govern the clause differently, so these could never
  // have been one message plus a shared suffix.
  "billing.banner.trial": "🎉 Zkušební období zdarma.",
  "billing.banner.trialRenews":
    "🎉 Zkušební období zdarma, {date} přejde na placené předplatné.",
  "billing.banner.trialHintLabel": "O první platbě",
  "billing.banner.trialHint":
    "Po skončení zkušebního období vám naúčtujeme zvolené předplatné, u ročního celý rok najednou. Pokud ho předtím zrušíte přes tlačítko „Spravovat“, nezaplatíte nic.",
  "billing.banner.trialCanceled": "🚫 Zkušební období zrušeno.",
  "billing.banner.trialCanceledEnds": "🚫 Zkušební období zrušeno, končí {date}.",
  "billing.banner.active": "✓ Předplatné aktivní.",
  "billing.banner.activeRenews": "✓ Předplatné aktivní, obnovuje se {date}.",
  "billing.household.both":
    "Jedno předplatné platí pro celou domácnost a\u00a0přístup má i\u00a0{email}. Pokud platíte oba, jeden z\u00a0vás může svoje zrušit.",
  "billing.banner.failedCovered":
    "⚠️ Platba neproběhla. Přístup vám zůstává díky {email}, takže můžete aktualizovat kartu, nebo předplatné zrušit.",
  "billing.banner.canceled": "🚫 Předplatné zrušeno.",
  "billing.banner.canceledEnds": "🚫 Předplatné zrušeno, končí {date}.",
  "billing.banner.pastDue":
    "⚠️ Platba neproběhla. Aktualizujte prosím kartu, ať o přístup nepřijdete.",
  "billing.banner.unpaid":
    "⚠️ Platba neproběhla, proto teď nemůžete generovat jídelníčky ani recepty. Aktualizujte prosím kartu a\u00a0uhraďte nezaplacenou fakturu.",
  "billing.banner.subscribe":
    "Chcete-li dál generovat jídelníčky a recepty, aktivujte si předplatné.",
  "billing.banner.tryFree": "Prvních 10 dní máte zdarma a zrušit to můžete kdykoli.",
  "billing.banner.trialRefused":
    "Tato karta už byla použita pro zkušební období zdarma, proto nové nezačalo a nic jsme vám neúčtovali. Předplatné si můžete aktivovat hned, jen bez zkušebního období.",
  "billing.banner.compedBilled":
    "⚠️ Přístup máte zdarma, ale předplatné pořád běží a\u00a0budeme vám ho účtovat. Zrušit ho můžete na stránce Stripe.",
  "billing.banner.manage": "Spravovat",
  "billing.banner.updatePayment": "Aktualizovat kartu",
  "billing.banner.subscribeAction": "Aktivovat",

  "time.minutes_one": "{count} minuta",
  "time.minutes_few": "{count} minuty",
  "time.minutes_many": "{count} minuty",
  "time.minutes_other": "{count} minut",
  "cookbook.count_one": "{count} uložený recept",
  "cookbook.count_few": "{count} uložené recepty",
  "cookbook.count_many": "{count} uloženého receptu",
  "cookbook.count_other": "{count} uložených receptů",

  // Nominative forms — see the note in en.ts. Identical to the strings in
  // `frontend/cs/index.html`'s footer, so the two surfaces name the same
  // documents the same way.
  "footer.privacy": "Zásady ochrany osobních údajů",
  "footer.terms": "Obchodní podmínky",
};
