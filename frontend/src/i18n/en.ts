/**
 * The English dictionary — the SOURCE OF TRUTH for every UI string key.
 *
 * `keyof typeof en` is the `TranslationKey` type, so this file defines what
 * `t()` will accept anywhere in the app. Every other locale is typed as a
 * COMPLETE map of these keys (see ./cs.ts), which makes the compiler the
 * coverage tool: adding an English string here fails `tsc -b` until the Czech
 * one exists. No lint rule, no extraction script, no untranslated-key report —
 * the build simply will not pass.
 *
 * ─── Conventions ────────────────────────────────────────────────────────────
 * • Keys are flat and dotted, grouped by screen: `auth.signIn`, not nested
 *   objects. Flat keys are what makes `keyof typeof` produce a usable union.
 * • `{name}` placeholders interpolate values. The same placeholders must appear
 *   in every locale — i18n.test.ts asserts that, because a translator dropping
 *   `{email}` silently ships a sentence with a hole in it.
 * • Plurals use `_one` / `_other` SUFFIXES on a shared base key and are read
 *   with `tn()`. English needs two forms; Czech needs four. Never assemble a
 *   plural by concatenating a number and a noun.
 * • Sentences containing a link or bold run stay ONE key with placeholders for
 *   the marked-up parts (see `auth.acceptTerms`), rendered with <Trans>. They
 *   are never split into prefix/suffix fragments: word order differs between
 *   languages, and a Czech noun after a preposition changes case, so a fragment
 *   translated in isolation cannot be made correct.
 */
export const en = {
  // ─── Language switcher ────────────────────────────────────────────────────
  // The one language choice: the app, what the model writes and the emails
  // (store/useLocaleStore.ts).
  "lang.label": "Language",
  // Info hints (ROADMAP U-9) for the user-facing controls whose effect is not
  // visible from the control: each one below is checked against the code it
  // describes. Labels never repeat the control's own name, so a hint and its
  // control never share an accessible name (see planner.mealsPerDayHintLabel).
  // The App language section's text. A stored plan keeps the language it was
  // made in, regenerated and edited meals included (backend api/plan.py).
  "lang.hint":
    "The app, new meal plans and recipes, and our emails are in this language. What you already have saved stays in the language it was written in.",

  // ─── Auth panel ───────────────────────────────────────────────────────────
  "auth.login": "Login",
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.signIn": "Sign In",
  "auth.register": "Register",
  // The phone app's first screen. The title is the subtitle in the App Store
  // (docs/app-store-page.md).
  "intro.title": "Dinner from your own fridge",
  "intro.stepFridge": "Take a photo of your fridge or a receipt, or type in what you have.",
  "intro.stepPlan": "Get a plan for a day or a week. It starts with what will not keep.",
  "intro.stepShopping": "Buy only what is missing, from one shopping list.",
  "intro.haveAccount": "I already have an account",
  "auth.logout": "Log out",
  "auth.busy": "...",
  "auth.forgotPassword": "Forgot your password?",
  "auth.householdInvite":
    "You're invited to share a household. Sign in, or create an account with the email address the invite is for.",

  "auth.error.login": "Login failed. Check your credentials.",
  // The 403 branch. Separate from the line above because that advice is
  // actively wrong here — the credentials ARE correct, and a disabled user
  // following it retries the same password indefinitely.
  "auth.error.accountDisabled":
    "This account has been disabled. Contact {supportEmail} if you think " +
    "that's a mistake.",
  // The 429 branch. Same reasoning as above: the generic message would send
  // someone straight back into the rate limit they just hit.
  "auth.error.tooManyAttempts":
    "Too many sign-in attempts. Please wait a minute and try again.",
  "auth.error.passwordTooShort": "Password must be at least 8 characters.",
  "auth.error.acceptTerms":
    "To create an account, please confirm that you are at least 18 and accept the Terms of Service and Privacy Policy.",
  "auth.error.accountCreated": "Account created. Please sign in to continue.",
  "auth.error.register":
    "Registration failed. If you already have an account, sign in. Otherwise please try again or contact {supportEmail}.",
  // Register's 429. "Later", not "a minute": the limits are 5 a minute and 20
  // a day per network, and the panel cannot tell which one refused.
  "auth.error.tooManyRegisterAttempts":
    "Too many sign-up attempts from your network. Please try again later.",

  // Shared by every modal in the account flow.
  "auth.emailPlaceholder": "you@example.com",
  // Requests (api.ts), whichever screen shows them. A failed one adds its
  // status after the sentence, as in "(504)".
  "error.subscriptionRequired": "A subscription is required to use this feature.",
  "error.server": "Something went wrong on our side. Please try again in a moment.",
  "error.connection": "We couldn't reach Mealbot. Check your connection and try again.",
  "error.checkout": "Could not start checkout.",
  "error.trial": "Could not start the free trial.",
  "error.billingPortal": "Could not open the billing portal.",
  "auth.genericError": "Something went wrong.",

  // ─── Forgot password ──────────────────────────────────────────────────────
  "auth.forgot.title": "Reset your password",
  "auth.forgot.body":
    "Enter your email and we'll send you a link to set a new password.",
  "auth.forgot.send": "Send reset link",
  "auth.forgot.sending": "Sending…",
  // The address is bolded mid-sentence, so this is one key read by <Trans>.
  "auth.forgot.sent":
    "If an account exists for {email}, we've sent it a link to reset the " +
    "password. Check your inbox, and your spam folder just in case. The " +
    "link expires in 30 minutes.",
  "auth.forgot.done": "Done",
  "auth.forgot.failed": "Could not send the reset email.",
  "auth.forgot.cancel": "Cancel",

  // ─── Reset password (the emailed link's landing) ──────────────────────────
  "auth.reset.title": "Choose a new password",
  "auth.reset.newPassword": "New password",
  "auth.reset.confirmPassword": "Confirm new password",
  "auth.reset.submit": "Set new password",
  "auth.reset.saving": "Saving…",
  "auth.reset.done":
    "Your password has been updated, and you've been signed out everywhere " +
    "for security. Enter your email and we'll sign you in with the new password.",
  "auth.reset.wrongEmail":
    "That didn't work. Check that this is the address the link was sent to.",
  "auth.reset.close": "Close",
  "auth.reset.newLink": "Send a new link",
  "auth.reset.signIn": "Sign in",
  "auth.reset.failed": "Could not change your password.",
  "auth.reset.cancel": "Cancel",

  // Complete sentences, NOT fragments spliced after "Password needs ".
  // The English original composed one — `passwordProblem()` returned "a digit"
  // and the caller wrote `Password needs {problem}.` — which cannot survive
  // translation: Czech puts the noun in the accusative after "obsahovat"
  // ("obsahovat číslici"), and the required form differs per fragment, so no
  // single translation of the carrier sentence is correct for all of them.
  // `auth.error.passwordTooShort` above already covers the < 8 case.
  // As under the field of the landing page's sign-up form.
  "auth.password.rules": "At least 8 characters, with an upper-case letter, a lower-case letter and a digit.",
  "auth.password.tooLong": "Password must be 128 characters or fewer.",
  "auth.password.needsUpper": "Password must contain an upper-case letter.",
  "auth.password.needsLower": "Password must contain a lower-case letter.",
  "auth.password.needsDigit": "Password must contain a digit.",
  "auth.password.mismatch": "Passwords don't match.",

  // ─── Invite registration (today's only way in — registration is closed) ───
  "auth.invite.title": "Create your account",
  "auth.invite.body": "You've been invited to Mealbot. Choose your login details below.",
  "auth.invite.email": "Email",
  "auth.invite.password": "Password",
  "auth.invite.confirmPassword": "Confirm password",
  "auth.invite.submit": "Create account",
  "auth.invite.creating": "Creating…",
  "auth.invite.cancel": "Cancel",
  "auth.invite.needsSignIn":
    "Your account was created, but we couldn't sign you in automatically. " +
    "Please sign in with the email and password you just chose.",
  "auth.invite.signIn": "Sign in",

  // ─── Change email address ─────────────────────────────────────────────────
  "auth.changeEmail.title": "Change email address",
  "auth.changeEmail.body":
    "Mistyped it at sign-up, or moved address? Enter the correct one and " +
    "we'll send the confirmation link there instead.",
  "auth.changeEmail.newEmail": "New email address",
  "auth.changeEmail.currentPassword": "Current password",
  "auth.changeEmail.why":
    "We ask for your password because whoever can read your email can reset it.",
  "auth.changeEmail.submit": "Change address",
  "auth.changeEmail.changing": "Changing…",
  "auth.changeEmail.unchanged": "That's already your address.",
  "auth.changeEmail.cancel": "Cancel",
  "auth.changeEmail.doneTitle": "Check your new inbox",
  // Bolded address mid-sentence → <Trans>.
  "auth.changeEmail.doneBody":
    "Your account now uses {email}. We've sent a confirmation link there: " +
    "open it to finish. You'll sign in with the new address from now on, and " +
    "any other devices have been signed out.",
  "auth.changeEmail.done": "Done",
  "auth.changeEmail.failed": "Could not change your email address.",
  "auth.changeEmail.invalidEmail": "Please enter a valid email address.",
  "auth.changeEmail.rateLimited": "Too many attempts. Please try again later.",

  // ─── Change password ──────────────────────────────────────────────────────
  // The server keeps THIS device signed in (a fresh session) and revokes the
  // rest, so the copy says exactly that, before and after.
  "auth.changePassword.title": "Change password",
  "auth.changePassword.body":
    "Changing your password signs you out on your other devices, but not on this one.",
  "auth.changePassword.currentPassword": "Current password",
  "auth.changePassword.newPassword": "New password",
  "auth.changePassword.confirmPassword": "Confirm new password",
  "auth.changePassword.submit": "Change password",
  "auth.changePassword.changing": "Changing…",
  "auth.changePassword.cancel": "Cancel",
  "auth.changePassword.doneTitle": "Password changed",
  "auth.changePassword.doneBody":
    "You are still signed in here, and your other devices have been signed out.",
  "auth.changePassword.done": "Done",
  "auth.changePassword.failed": "Could not change your password.",
  "auth.changePassword.rateLimited": "Too many attempts, please wait a minute and try again.",

  // ─── Delete account ───────────────────────────────────────────────────────
  // The bullets stay specific rather than reassuring: the two things people are
  // surprised by afterwards are that the subscription stops with no refund for
  // the rest of the paid period, and that invoices survive because tax law says
  // they must. Saying so here is cheaper than saying it in a support reply.
  "auth.deleteAccount.title": "Delete your account",
  "auth.deleteAccount.body":
    "This is permanent and takes effect immediately. There is no undo and no grace period.",
  "auth.deleteAccount.pointData":
    "Your plans, recipes, cookbook, fridge, pantry staples and preferences are deleted.",
  "auth.deleteAccount.pointHousehold":
    "Your preferences are deleted. Your household keeps the confirmed plans, recipes, cookbook, fridge and pantry staples you share. Your unconfirmed drafts are deleted. Plans made with your diets or allergies keep their meals but lose all their diet and allergy details.",
  "auth.deleteAccount.pointPeople":
    "What you filled in about the children and guests you cook for is deleted too. Their names and ages stay in your household.",
  "auth.deleteAccount.pointCovering":
    "The others in your household use Mealbot through your access, and they lose it with your account.",
  "auth.deleteAccount.pointSubscription":
    "Your subscription is cancelled right away. The rest of the period you've paid for is not refunded.",
  // {cancel} is the link below, to the customer's Apple account.
  "auth.deleteAccount.pointApple":
    "Your App Store subscription keeps running, and we can't cancel it for you. Apple will go on charging you until you {cancel}.",
  "auth.deleteAccount.pointAppleCancel": "cancel it in your Apple account",
  "auth.deleteAccount.pointInvoices":
    "Your invoice records are kept without your account attached, because tax law requires it.",
  "auth.deleteAccount.pointBackups":
    "You stay in our database backups for up to 14 days, after which they age out.",
  "auth.deleteAccount.exportFirst":
    "If you want a copy of anything, download your data first. You can't afterwards.",
  "auth.deleteAccount.currentPassword": "Current password",
  "auth.deleteAccount.submit": "Delete my account",
  "auth.deleteAccount.deleting": "Deleting…",
  "auth.deleteAccount.done": "Your account has been deleted.",
  "auth.deleteAccount.cancel": "Cancel",
  "auth.deleteAccount.failed": "Could not delete your account",
  "auth.deleteAccount.rateLimited":
    "Too many attempts. Please wait a minute and try again.",

  // One key, two placeholders: Czech puts both documents in the instrumental
  // case after "Souhlasím s", which a prefix/suffix split cannot express.
  //
  // The two link labels are namespaced UNDER this sentence on purpose. Their
  // Czech values are inflected to fit it ("Podmínkami služby"), so they are not
  // reusable as a page heading — a key named `auth.termsOfService` would invite
  // exactly that, and read as a grammatical error wherever it landed. A heading
  // needs its own key with the nominative form.
  "auth.acceptTerms": "I am at least 18 and I accept the {terms} and {privacy}.",
  "auth.acceptTerms.termsLink": "Terms of Service",
  "auth.acceptTerms.privacyLink": "Privacy Policy",

  // ─── Diet/allergy consent (HealthConsentCheckbox, GDPR Art. 9) ────────────
  // The label IS the consent text: changing what it says about recipients or
  // purpose means bumping HEALTH_CONSENT_VERSION (src/legal.ts + backend).
  "healthConsent.why":
    "Mealbot needs your consent to leave out what you can't eat. What you enter goes to the AI as one list; we add no names or email addresses.",
  "healthConsent.label":
    "I consent to Mealbot using the diets, allergies and ingredients to avoid that I enter to generate and check meal plans and recipes for me and for the people I cook for, to sending them to Google and OpenAI for that purpose (both may process them outside the EU, including in the US), and to showing them to the members of my household. This information can reveal my health or religion, or theirs. I can withdraw this consent at any time in Settings. More in the {privacy}.",
  "healthConsent.privacyLink": "Privacy Policy",
  "healthConsent.note":
    "Only enter other people's needs if they agree, or if you are their parent or guardian or have a parent's agreement. Without this consent you can make plans too, but they won't take diets, allergies or foods to avoid into account, and people you saved any of these for can't be added to them.",
  "healthConsent.failed": "Couldn't save your consent. Please try again.",
  "healthConsent.stale": "The consent text changed in the meantime. Please reload the page.",

  // ─── The app asks before any AI (AskBeforeAi, App Review Guideline 5.1.2(i)) ──
  // Only in the phone apps. Each line repeats privacy.html, "Your dietary data
  // goes to Google, and sometimes to OpenAI". Changing who gets what means
  // bumping AI_ASK_VERSION (src/legal.ts), so everybody is asked again.
  "aiAsk.title": "Mealbot uses AI from Google and OpenAI",
  "aiAsk.does":
    "The AI writes your meal plans and recipes, reads the receipts and food photos you scan, and sorts your feedback.",
  "aiAsk.sent": "So we send this to Google, and sometimes to OpenAI:",
  "aiAsk.sentPlan":
    "what you enter for a plan or a recipe, such as your tastes, how many people you cook for, the age group of the youngest child and what is in your fridge, the names of the dishes in your recent plans, and when something in a recipe is missing, that recipe and your pantry staples",
  "aiAsk.sentScan": "the receipts, photos and copied text you scan",
  "aiAsk.sentFeedback": "the text of your feedback",
  "aiAsk.anthropic": "AI from Anthropic reads the text of your feedback too, but only if you allow it in the feedback form.",
  "aiAsk.identity": "We never add your name or email address.",
  "aiAsk.health": "Diets, allergies and ingredients to avoid are sent only with a separate consent: yours, or that of the member of your household who saved them.",
  "aiAsk.healthWhen": "We ask for it the first time you add any.",
  "aiAsk.more": "More in the {privacy}.",
  "aiAsk.more.privacyLink": "Privacy Policy",
  "aiAsk.needed":
    "Without your agreement Mealbot cannot write plans or recipes, read your photos or take feedback here. The rest works, and we ask again when you want one of these.",
  "aiAsk.withdraw": "You can take your agreement back later by logging out.",
  "aiAsk.agree": "Agree and continue",
  "aiAsk.later": "Not now",
  "aiAsk.declined": "We sent nothing. This needs your agreement to the use of AI.",

  "auth.closedAlpha": "This is a closed alpha. For access, contact {supportEmail}.",

  // ─── Email verification banner ────────────────────────────────────────────
  "verify.title": "Confirm your email address",
  "verify.body":
    "{title} to start generating plans. We've sent a link to {email}. Check your inbox (and spam).",
  "verify.sent": "Sent ✓",
  "verify.sending": "Sending…",
  "verify.resend": "Resend link",
  "verify.resendHintLabel": "About older links",
  "verify.resendHint": "Each resend cancels the earlier links, so only the newest email works.",
  "verify.wrongAddress": "Wrong address?",
  "verify.resendFailed": "Couldn't resend just now. Please try again in a minute.",
  // The same prompt as a card on the first-run Welcome screen (board P-Welcome).
  "verify.cardTitle": "Confirm your email before you create your first meal plan",
  "verify.cardSentTo": "We sent the link to {email}.",
  "verify.cardSpam": "Check your spam folder too.",
  "verify.cardMeanwhile": "You can carry on in the meantime.",
  "verify.cardResend": "Send again",

  // ─── Policy-change banner (TermsUpdateBanner) ─────────────────────────────
  // The summary itself comes from the server (app.core.legal.CHANGE_SUMMARY),
  // which the notice email shares. The link labels are namespaced under the
  // sentence that holds them, so Czech can inflect them for it.
  "termsUpdate.title": "We've changed our Privacy Policy and Terms",
  "termsUpdate.readFull": "Read the full {privacy} and {terms}.",
  "termsUpdate.readFull.privacy": "Privacy Policy",
  "termsUpdate.readFull.terms": "Terms of Service",
  "termsUpdate.continuing": "If you keep using Mealbot, the updated terms apply to you.",
  "termsUpdate.disagree":
    "If you don't agree with them, you can cancel your subscription or delete your account at any time.",
  "termsUpdate.agree": "I agree",
  "termsUpdate.saving": "Saving…",
  "termsUpdate.failed": "Couldn't save that. Please try again.",
  "termsUpdate.stale":
    "The documents changed again while this page was open. Please read the updated summary.",

  // ─── Confirmation-link toast (VerifyEmailHandler) ─────────────────────────
  // Missed entirely by the sweep that translated the rest of auth: the
  // component had no `t()` at all, so `untranslatedEnglishIn` had nothing to
  // compare against and reported it clean. See test/i18nAssertions.ts, SCOPE 2.
  //
  // These stay CLIENT-side copy rather than rendering the server's
  // `auth_confirm_link_invalid`, which is deliberate: the sentences below name
  // the control the user should reach for next and branch on whether they are
  // signed in, and the server knows neither of those things.
  "verifyToast.confirmed": "✅ Email confirmed, you're all set.",
  // Opened in another browser (a mail app's own, mostly), where nobody is signed in.
  "verifyToast.confirmedLoggedOut": "✅ Email confirmed. Sign in here, or go back to where you signed up.",
  "verifyToast.alreadyUsed": "✅ That link was already used. Your email is confirmed.",
  "verifyToast.invalid":
    "That confirmation link is invalid or has expired. Have a new one sent from the notice at the top of the page.",
  "verifyToast.invalidLoggedOut":
    "That confirmation link is invalid or has expired. Sign in and have a new one sent.",
  "toast.dismiss": "Dismiss",

  // ─── Settings modal ───────────────────────────────────────────────────────
  "settings.loading": "Loading...",
  "settings.saveFailed": "Failed to save preferences. Please try again.",
  "settings.emailAddress": "Email address",
  "settings.changeEmail": "Change",
  "settings.changeEmailHintLabel": "What changing your email does",
  "settings.changeEmailHint":
    "Until you confirm the new address, new plans, recipes and scans are paused. Your other devices are also signed out.",
  "settings.changePassword": "Change password",
  "settings.yourData": "Your data",
  // Settings screen (boards P-Settings, D-Settings).
  "settings.saved": "Saved",
  "settings.back": "Back",
  "settings.backToIndex": "Back to settings",
  "settings.sections": "Settings sections",
  "settings.group.cooking": "Cooking and household",
  "settings.group.account": "Account and subscription",
  "settings.group.app": "App",
  "settings.section.preferences": "Preferences",
  "settings.section.health": "Diet and allergy data",
  "settings.section.account": "Account",
  "settings.section.feedback": "Feedback",
  "settings.section.language": "App language",
  // The nav and the phone row; the pane itself is headed staples.title.
  "settings.section.pantry": "Pantry",
  "settings.section.nutrition": "Nutrition",
  "settings.summary.on": "{name}: on",
  "settings.summary.off": "{name}: off",
  "settings.summary.onScreen": "On screen",
  "settings.preferencesText": "Mealbot uses these to make your meals and to show the fridge and the shopping list.",
  // True at generation: staples are left off every new shopping list.
  "settings.summary.pantry_one": "{count} item, never on the shopping list",
  "settings.summary.pantry_other": "{count} items, never on the shopping list",
  "settings.summary.household_one": "{count} member",
  "settings.summary.household_other": "{count} members",
  "settings.summary.healthOn": "Consent given {date}",
  "settings.summary.healthGiven": "Consent given",
  "settings.summary.healthNone": "No consent given",
  "settings.summary.healthRenew": "Consent needs renewing",
  "settings.summary.data": "Download your data, delete your account",
  "settings.summary.feedbackNoReward": "Report a bug or suggest an improvement",
  "settings.summary.feedback": "€1 off for each accepted report, up to €3 a month",
  "settings.summary.account": "{email}, password",
  // Preferences in one line: "Germany, metric units".
  "settings.summary.unitsMetric": "metric units",
  "settings.summary.unitsImperial": "imperial units",
  "settings.summary.unitsNone": "units to match the language",
  // Subscription (subscriptionView.ts): the banner's states. The index row says
  // each in short; the section shows the banner's own sentence and button.
  "settings.section.subscription": "Subscription",
  "settings.subscription.summary.trial": "Free trial",
  "settings.subscription.summary.trialDaysLeft_one": "Free trial, {count} day left",
  "settings.subscription.summary.trialDaysLeft_other": "Free trial, {count} days left",
  "settings.subscription.summary.monthlyRenews": "Monthly, renews {date}",
  "settings.subscription.summary.annualRenews": "Annual, renews {date}",
  "settings.subscription.summary.activeRenews": "Active, renews {date}",
  "settings.subscription.summary.active": "Active",
  "settings.subscription.summary.endsOn": "Canceled, ends {date}",
  "settings.subscription.summary.canceled": "Canceled",
  "settings.subscription.summary.pastDue": "Payment failed, update your card",
  "settings.subscription.summary.trialRefused": "This card already had a free trial",
  "settings.subscription.summary.none": "No subscription",
  "settings.subscription.summary.comped": "Free access",
  "settings.subscription.summary.compedBilled": "Free, subscription still running",
  "settings.subscription.summary.household": "Covered by your household",
  "settings.subscription.summary.notNeeded": "No subscription needed",
  // Bought in the iPhone app: Apple charges for it and manages it.
  "settings.subscription.summary.appleRenews": "App Store, renews {date}",
  "settings.subscription.summary.appleEnds": "App Store, ends {date}",
  "settings.subscription.summary.appleFailed": "App Store payment failed",
  "settings.subscription.apple.renews": "Your App Store subscription renews {date}.",
  "settings.subscription.apple.ends": "Your App Store subscription is canceled and ends {date}.",
  "settings.subscription.apple.failed": "Apple could not take the payment for your subscription.",
  "settings.subscription.apple.comped":
    "Your access is free, but your App Store subscription is still running and Apple will charge you again {date}.",
  "settings.subscription.apple.note": "Apple charges you for this subscription. You change or cancel it in your Apple account.",
  "settings.subscription.apple.manage": "Open my Apple account",
  "settings.subscription.apple.fixPayment": "Update payment at Apple",
  // The same for one bought in the Android app.
  "settings.subscription.summary.googleRenews": "Google Play, renews {date}",
  "settings.subscription.summary.googleEnds": "Google Play, ends {date}",
  "settings.subscription.summary.googleFailed": "Google Play payment failed",
  "settings.subscription.google.renews": "Your Google Play subscription renews {date}.",
  "settings.subscription.google.ends": "Your Google Play subscription is canceled and ends {date}.",
  "settings.subscription.google.failed": "Google could not take the payment for your subscription.",
  "settings.subscription.google.comped":
    "Your access is free, but your Google Play subscription is still running and Google will charge you again {date}.",
  "settings.subscription.google.note": "Google charges you for this subscription. You change or cancel it in Google Play.",
  "settings.subscription.google.manage": "Open Google Play",
  "settings.subscription.google.fixPayment": "Fix the payment in Google Play",
  "settings.subscription.comped": "Your access is free, so there is nothing to pay.",
  // Another member of the household pays, or has free access: it covers everyone.
  "settings.subscription.household": "{email} has access for your whole household, so there is nothing for you to pay.",
  // Billing off, or an admin: entitled without a subscription.
  "settings.subscription.notNeeded": "Your account has full access without a subscription.",
  "settings.subscription.confirmFirst": "Confirm your email address first.",
  "settings.subscription.invoices": "Show my invoices",
  "settings.subscription.portalNote":
    "You manage your subscription, invoices and payment card on Stripe's secure page.",
  "staples.remove": "Remove {name}",
  "staples.loadFailed": "Couldn't load your staples: {message}",
  "prefs.groupRecipes": "Recipes",
  "prefs.groupFridge": "Fridge and shopping",
  "eaters.title": "Who's eating",
  "eaters.titleRepeat": "Who to repeat a plan for",
  "eaters.hintLabel": "How meals for several people are cooked",
  "eaters.hint":
    "The meals are cooked for everyone ticked here, with their saved diets, allergies and ingredients to avoid, plus anything you pick below. You find those in Settings, under Household. At least one person always stays ticked, and this device remembers whom you untick.",
  "eaters.hintRepeat":
    "A repeated plan is copied for everyone ticked here. Its meals are checked against their saved allergies and baby food, and the copy is refused if one does not fit. You find those in Settings, under Household. At least one person always stays ticked, and this device remembers whom you untick.",
  "eaters.childrenInPart": "A small child eats only part of a portion, so this is fewer people than you ticked.",
  "eaters.you": "{email} (you)",
  "eaters.summaryTitle": "Their saved diets and allergies, added to what you pick below:",
  "eaters.summaryTitleRepeat": "Their saved diets and allergies, which the copy is made for:",
  "eaters.summaryDiets": "Diets: {list}",
  "eaters.summaryAllergies": "Allergies: {list}",
  "eaters.summaryTraces": "Traces too: {list}",
  "eaters.summaryAvoid": "Avoid: {list}",
  "eaters.summaryNone": "The people ticked have no diets or allergies saved.",
  "eaters.babyFood": "Baby food applies to every meal for everyone eating, not just one person.",
  "eaters.smallChild": "The food is also checked for what a child under 5 should not get, such as whole nuts.",
  "eaters.baby": "{name}: tick a baby and everything is cooked as baby food, for everyone.",
  "eaters.babyRepeat": "{name}: tick a baby and only plans of baby food can be copied.",
  "eaters.tooYoung": "{name}: we don't plan meals for a baby under six months. You can tick them from {date}.",
  "eaters.unknown": "{name}: nobody has filled in what to avoid yet. Fill it in in Settings, under Household, or untick them.",
  "eaters.needsYourConsentFor":
    "{name}: what you saved is used only with your consent. Tick the consent box below, or untick them.",
  "eaters.needsConsentFor":
    "{name}: the member who filled in what to avoid hasn't confirmed consent to use it. Untick this person, or ask that member to confirm it in Settings.",
  "eaters.people": "Children and guests you cook for",
  "eaters.notCookedFor": "Not cooking for: {list}.",
  "eaters.needsYourConsent":
    "Your saved diets and allergies are used only with your consent: tick the consent box below, or untick yourself to cook without them.",
  "eaters.needsConsent":
    "{email} hasn't confirmed consent to use their diets and allergies. Untick them to cook without them, or ask them to confirm it in Settings.",
  "notChecked.yours": "The diets and allergies you saved are not used right now, because the consent text has changed.",
  "notChecked.confirm": "Confirm it again",
  "notChecked.others": "We don't know what these people must avoid, or can't use it right now: {list}.",
  "notChecked.settings": "Show in Settings",
  "household.memberNeedsConsent":
    "Their diets and allergies are not used until they confirm their consent, in their own Settings under Diet and allergy data.",
  "household.title": "Household",
  "household.hint":
    "Everyone in a household shares one fridge, pantry staples, confirmed plans and cookbook, and sees each other's saved diets and allergies. Plans made before someone joined don't take theirs into account. Each of you keeps your own account, and one subscription covers everyone.",
  "household.members": "Members",
  "household.you": "{email} (you)",
  "household.inviteEmail": "Their email address",
  "household.inviteButton": "Create invite link",
  "household.inviting": "Creating…",
  "household.full": "This household is full ({maximum} members).",
  "household.codeFor": "Invite for {email}",
  "household.codeLabel": "Invite link",
  "household.codeNote":
    "Send them this link yourself. It opens Mealbot, where they sign in or create an account with that address and join. They don't need a subscription of their own: one covers the whole household. The link works once, until {date}. You won't see it again.",
  "household.copy": "Copy",
  "household.share": "Share",
  "household.shareText": "Join my household in Mealbot:",
  "household.copied": "Copied",
  "household.openInvites": "Open invites",
  "household.inviteUntil": "{email}, until {date}",
  "household.revoke": "Revoke",
  "household.joinTitle": "Join a household",
  "household.joinHint":
    "Open the invite someone in that household sent you, or paste it here. One subscription covers the whole household, so you don't need your own if one of them has it. Your confirmed plans, cookbook, fridge, staples and the people you cook for come with you, and stay there if you leave later. Your unconfirmed drafts are deleted.",
  "household.joinInvited":
    "Someone invited you to share their kitchen. One subscription covers the whole household, so you don't need your own if one of them has it. Your confirmed plans, cookbook, fridge, staples and the people you cook for come with you, and stay there if you leave later. Your unconfirmed drafts are deleted.",
  "household.joinCode": "Invite link",
  "household.joinButton": "Join",
  "household.joining": "Joining…",
  "household.leave": "Leave household",
  "household.leaveConfirm":
    "You'll get a household of your own with an empty fridge. The confirmed plans, cookbook, fridge and staples stay here. Your unconfirmed drafts are deleted, and your diets and allergies are taken off the plans you leave behind. You keep your saved profile.",
  "household.leaveCovered": "{email}'s access stops covering you.",
  "household.leaveCovering": "You keep your access, but it stops covering the others.",
  "household.leaveButton": "Leave",
  "household.leaving": "Leaving…",
  "household.cancel": "Cancel",
  "household.failed": "Something went wrong. Please try again.",
  "household.rateLimited": "Too many attempts. Please wait a minute and try again.",
  "household.loadFailed": "Couldn't load your household.",
  "household.profileTitle": "Your saved diets and allergies",
  "household.profileHintLabel": "How your saved diets and allergies are used",
  "household.profileHint":
    "Plans for a shared household are cooked for everyone eating, with each person's saved diets, allergies and ingredients to avoid. The others in your household see what you save here. While you cook only for yourself, only what you type before Generate counts.",
  "household.profileAutosave": "Changes save by themselves.",
  "household.profileSaving": "Saving…",
  "household.profileSaved": "Saved.",
  "household.profileSavedOn": "Last saved {date}.",
  "household.profileRemove": "Remove saved diets and allergies",
  "household.profileRemoveConfirm":
    "Your saved diets and allergies are deleted. Plans already made keep what they were made with; to take it off them too, withdraw your consent in Settings, under Diet and allergy data.",
  "household.profileRemoveButton": "Remove",
  "household.profileRemoving": "Removing…",
  "household.profileFailed": "Couldn't save your diets and allergies. Please try again.",
  "household.profileLoadFailed": "Couldn't load your saved diets and allergies.",

  // People without an account (docs/who-we-cook-for.md)
  "people.title": "People you cook for",
  "people.hintLabel": "Who belongs here",
  "people.hint":
    "Children, grandparents or guests: anybody you cook for who has no account of their own. Everyone in your household sees them.",
  "people.add": "Add somebody",
  "people.full": "You have the most people you can save here ({maximum}).",
  "people.adult": "adult",
  "people.newborn": "under 1 month",
  "people.months_one": "{count} month",
  "people.months_other": "{count} months",
  "people.years_one": "{count} year",
  "people.years_other": "{count} years",
  "people.nothing": "No diets or allergies.",
  "people.gone": "Somebody else has removed this person meanwhile.",
  "people.unknown": "Fill in what they must avoid.",
  "people.hidden":
    "Another member filled in what they must avoid. You see it once that member confirms their consent again.",
  "people.startAgain": "Delete it and fill it in again",
  "people.startAgainConfirm":
    "What they filled in is deleted for good and you can't see it here first. Until somebody fills it in again, nothing is known about what this person must avoid.",
  "people.edit": "Edit",
  "people.editNamed": "Edit {name}",
  "people.remove": "Remove",
  "people.removeNamed": "Remove {name}",
  "people.removeConfirm": "Plans you already have keep what they were made with.",
  "people.name": "Name",
  "people.nameNote": "A nickname is enough. Only your household sees it.",
  "people.kind": "Adult or child",
  "people.adultChoice": "Adult",
  "people.adultHint": "We don't ask for an age.",
  "people.child": "Child",
  "people.childHint": "What a child may eat depends on the age.",
  "people.month": "Month of birth",
  "people.year": "Year of birth",
  "people.mustAvoid": "Diet and what to avoid",
  "people.nothingNote": "If you choose nothing and tick the box below, we take it that they have no diet and no allergy.",
  "people.vouchChild": "I am this child's parent or guardian, or a parent agreed that I save this.",
  "people.vouchAdult": "This person knows that I save this about them, and agreed.",
  "people.save": "Save",
  "people.along": "Who comes with you?",
  "people.alongNote":
    "What you filled in about them goes with those you take along and is deleted for the others. What others filled in stays here. Names and ages stay here too.",
  // Apple Health and Health Connect, only in the phone apps.
  "phoneHealth.apple.title": "Apple Health",
  "phoneHealth.google.title": "Health Connect",
  "phoneHealth.alone": "Each switch works on its own.",
  "phoneHealth.apple.switch": "Add cooked meals to Apple Health",
  "phoneHealth.google.switch": "Add cooked meals to Health Connect",
  "phoneHealth.off": "Nothing new is added. Meals added before stay there until you unmark them.",
  "phoneHealth.apple.text":
    "When you mark a meal as cooked, Mealbot adds one serving of it to Apple Health: energy, protein, fat and carbohydrate. If you unmark it on the same iPhone, the entry is removed. Meals with incomplete figures are not added. Mealbot reads nothing from Apple Health.",
  "phoneHealth.google.text":
    "When you mark a meal as cooked, Mealbot adds one serving of it to Health Connect: energy, protein, fat and carbohydrate. If you unmark it on the same phone, the entry is removed. Meals with incomplete figures are not added. Mealbot reads nothing from Health Connect.",
  "phoneHealth.apple.change":
    "Your iPhone asks the first time. If you refused and changed your mind, open the Health app, tap your profile, then Apps, then Mealbot.",
  "phoneHealth.google.change":
    "Your phone asks the first time. If you refused and changed your mind, search for Health Connect in the phone's settings, then open App permissions and Mealbot.",
  "phoneHealth.import.button": "Add meals cooked before",
  "phoneHealth.import.looking": "Looking for them...",
  "phoneHealth.import.note": "For meals you marked as cooked in a browser or on another device.",
  "phoneHealth.import.title_one": "Add {count} meal?",
  "phoneHealth.import.title_other": "Add {count} meals?",
  "phoneHealth.import.text":
    "One serving of each, on its own day, from {from} to {to}. A meal that is there already is not added twice.",
  "phoneHealth.import.textOneDay": "One serving per meal, on {day}. A meal that is there already is not added twice.",
  "phoneHealth.import.incomplete_one": "{count} more cooked meal has incomplete figures and stays out.",
  "phoneHealth.import.incomplete_other": "{count} more cooked meals have incomplete figures and stay out.",
  "phoneHealth.import.confirm": "Add",
  "phoneHealth.import.adding": "Adding...",
  "phoneHealth.import.done_one": "{count} meal added.",
  "phoneHealth.import.done_other": "{count} meals added.",
  "phoneHealth.import.none": "No cooked meal with complete figures yet.",
  "phoneHealth.import.failed": "That did not work. Please try again, no meal is added twice.",
  "phoneHealth.apple.refused":
    "Mealbot is not allowed to write there. Open the Health app, tap your profile, then Apps, then Mealbot, and allow it.",
  "phoneHealth.google.refused":
    "Mealbot is not allowed to write there. Search for Health Connect in the phone's settings, then open App permissions and Mealbot, and allow it.",
  "phoneHealth.apple.added":
    "One serving of this meal is now in Apple Health. Mealbot does this when you mark a meal as cooked. You can switch it off in Settings, under Nutrition.",
  "phoneHealth.google.added":
    "One serving of this meal is now in Health Connect. Mealbot does this when you mark a meal as cooked. You can switch it off in Settings, under Nutrition.",
  "settings.healthConsent.givenOn":
    "On {date} you consented to Mealbot processing the diets, allergies and ingredients to avoid that you enter.",
  "settings.healthConsent.given":
    "You consented to Mealbot processing the diets, allergies and ingredients to avoid that you enter.",
  "settings.healthConsent.none":
    "You haven't consented to Mealbot processing diets, allergies or ingredients to avoid. Mealbot asks when you add them, or you can consent here.",
  "settings.healthConsent.changed":
    "The consent text has changed since then. Until you confirm it again, your saved diets and allergies are not used.",
  "settings.healthConsent.where":
    "You set the diets and allergies themselves when you make a plan.",
  "settings.healthConsent.wherePeople":
    "Those of the people you cook for can be saved in Household.",
  "settings.healthConsent.withdraw": "Withdraw consent",
  "settings.healthConsent.confirmPeople":
    "What you filled in about the children and guests you cook for is deleted too. Until somebody fills it in again, you can't cook for them.",
  "settings.healthConsent.confirm":
    "Withdrawing deletes your saved diets, allergies and ingredients to avoid. Plans that used them lose all their diet and allergy details, other people's too. They keep their meals, but can no longer be checked for allergies, regenerated or repeated. Withdraw your consent?",
  "settings.healthConsent.confirmButton": "Withdraw",
  "settings.healthConsent.withdrawing": "Withdrawing…",
  "settings.healthConsent.cancel": "Cancel",
  "settings.healthConsent.failed": "Couldn't withdraw your consent. Please try again.",
  "settings.exportData": "⬇️ Download my data",
  "settings.exporting": "Preparing…",
  "settings.exportFailed": "Could not prepare your data export",
  "settings.exportRateLimited":
    "You've requested this a few times already. Please try again later.",
  "settings.deleteAccount": "Delete my account",
  "settings.sendFeedback": "💬 Send feedback",
  "settings.feedbackHintText":
    "Earn €1 off for every accepted bug report or feature request, up to €3 a month. It shows up as a “Feedback reward” credit on the next invoice, so you or someone in your household has to be on the monthly plan (subscribed or on a free trial). Annual plans are already discounted.",

  // ─── First run: Welcome (board P-Welcome) ─────────────────────────────────
  // What a person likes to eat: asked after sign-up, the same lists in
  // Settings. The examples are one list each, separated by ", ", and need not
  // match between the languages: each names what its readers really eat. Taps
  // are saved as these words and go to the model.
  "tastes.newTitle": "Your taste",
  "tastes.close": "Close",
  "tastes.newLead": "We didn't ask you this when you signed up. You don't have to answer, and you can change it any time in Preferences.",
  "tastes.step": "Your taste, {n} of {total}",
  "tastes.lead":
    "Pick what you like or add your own. Mealbot will include these now and then, along with similar dishes.",
  "tastes.breakfasts.title": "What do you like for breakfast?",
  "tastes.breakfasts.examples":
    "scrambled eggs, porridge, yogurt with muesli, toast with cheese and ham, avocado toast, pancakes, boiled eggs, fruit with cottage cheese, sweet pastries, smoothies",
  "tastes.lunches.title": "What do you like for lunch?",
  "tastes.lunches.examples":
    "chicken with rice, pasta, soup, big salads, risotto, fish with potatoes, wraps, schnitzel, lentils, stir-fries",
  "tastes.dinners.title": "What do you like for dinner?",
  "tastes.dinners.examples":
    "pizza, roasted vegetables, curry, burgers, omelettes, soup, salads, pasta bake, tacos, baked potatoes",
  "tastes.likes.title": "Which cuisines do you like?",
  "tastes.likes.examples":
    "home classics, Italian, Asian, Indian, Mexican, Mediterranean, French, Greek, restaurant-style dishes, hearty home-style food, lighter meals, spicy food, plenty of vegetables, plenty of meat, meals without meat, quick meals, meals kids like",
  "tastes.quick.title": "When should a meal be quick?",
  "tastes.quick.lead": "On the days you mark, Mealbot plans a breakfast of up to 15 minutes and a lunch or dinner of up to 30. On the other days breakfast can take more work, pancakes for example.",
  "tastes.quick.breakfasts": "Breakfast in 15 minutes",
  "tastes.quick.lunches": "Lunch in 30 minutes",
  "tastes.quick.dinners": "Dinner in 30 minutes",
  "tastes.dietsElsewhere":
    "You set diets and allergies when you make a plan, not here. They apply to every meal.",
  "tastes.none": "Nothing picked yet",
  "tastes.own": "Something else",
  "tastes.add": "Add",
  "tastes.full": "You have picked {max}, that is the most one list holds.",
  "tastes.next": "Next",
  "tastes.done": "Done",
  "tastes.back": "Back",
  "tastes.skip": "Skip the questions",
  "tastes.failed": "We couldn't save your answers. Try it again.",
  "tastes.link": "Set your favourite foods in Preferences",
  "prefs.tastes": "What you like to eat",
  "prefs.tastesHint": "Mealbot keeps these in mind in every plan you make. Nobody else in your household sees them.",

  "welcome.eyebrow": "Welcome to Mealbot",
  "welcome.title": "Where shall we start?",
  "welcome.lead": "Plan meals for several days, or start with what you have at home.",
  "welcome.planTitle": "Plan meals for several days",
  "welcome.planWhat": "Recipes and a shopping list in one go.",
  "welcome.planNext": "In the next step you set the number of people, diets and allergies.",
  "welcome.recommended": "Recommended",
  "welcome.scanTitle": "Scan your shopping",
  "welcome.scanPhoto": "Take a photo of a receipt or of your food.",
  "welcome.scanReview": "You check the items and add them to the fridge.",
  "welcome.cookTitle": "Get a meal idea for now",
  "welcome.cookOne": "One recipe, for whatever you fancy.",
  "welcome.cookLater": "You can add what's in your fridge later.",
  "welcome.prefsWhat": "Country, cuisine style, units",
  "welcome.prefsAction": "Set preferences",

  // ─── Preferences form ─────────────────────────────────────────────────────
  "prefs.country": "Country",
  "prefs.countryHint": "Used for local ingredient availability and regional recipes",
  // The empty option of the country picker: the field may stay blank.
  "prefs.countryNone": "Not set",
  "prefs.countryInvalid": "Pick a country from the list.",

  "prefs.cuisineStyle": "Cuisine Style",
  "prefs.traditional": "Traditional",
  "prefs.experimental": "Experimental",
  "prefs.traditionalHint": "Well-known dishes of your country and of the cuisines you like",
  "prefs.experimentalHint": "Creative combinations, fusion cuisine, and novel techniques",

  "prefs.units": "Units in recipe steps",
  "prefs.unitsMetric": "Metric",
  "prefs.unitsImperial": "Imperial",
  "prefs.unitsNone": "Match my language",
  "prefs.unitsMetricHint": "Grams, millilitres, °C in the cooking steps, small amounts by the spoon",
  "prefs.unitsImperialHint": "Cups, ounces, °F in the cooking steps",
  "prefs.unitsNoneHint": "Whatever units are normal for your language and country",

  "prefs.includeSpices": "Include spices in shopping list",
  "prefs.includeSpicesHint":
    "Seasonings only (salt, pepper, herbs). If off, new plans leave them off the shopping list and don't take them from your fridge (they stay in the recipe steps). For groceries you always keep (oil, flour, rice), use the Pantry section.",
  "prefs.showPieces": "Show pieces instead of grams",
  "prefs.showPiecesHint":
    "For things you buy whole: \"2 onions\" rather than \"220 g\". Only where the amount matches whole pieces; everything else stays in grams. Eggs are always in pieces.",
  "prefs.showNutrition": "Show approximate nutrition",
  "prefs.showNutritionHint":
    "Energy, protein, fat and carbohydrate per serving on plan meals, calculated from the Ciqual 2025 food table, for some foods it does not have from the American table of the USDA or the Norwegian Matvaretabellen and, for a few packaged Czech foods, from product labels in Open Food Facts. Meals planned on or before 12 November 2026, and copies of them made with Repeat, may show none.",
  "prefs.trackSnacks": "Track snacks from receipts",
  "prefs.trackSnacksHint":
    "If off, ready-to-eat items (desserts, snacks, drinks) are left out when you scan receipts or food photos",
  "prefs.needToUseEnabled": "Mark food to \"use soon\"",
  "prefs.needToUseEnabledHint":
    "Marked food goes into your meal plans first. If this is off, you won't see the marks and plans don't follow them. Nothing is lost, you can turn it back on any time.",

  "prefs.wasteTracking": "Ask where food went",
  // Names BOTH surfaces. The preference gates the finish-plan review entirely,
  // not just its logging, so a hint describing only the fridge dialog would
  // understate what turning this off actually switches off.
  "prefs.wasteTrackingHint":
    "Mealbot asks where food went: when you remove something from the fridge, and when you finish a plan and food in the fridge is past its date. Answering is always optional. It is off by default. While it is off, you are never asked and nothing is recorded.",

  "prefs.dayLayout": "Default day layout",
  "prefs.dayLayoutHint":
    "The meals you usually want on a planned day, in order. Individual days in a plan can override this.",
  "prefs.saving": "Saving...",

  // ─── Pantry staples ───────────────────────────────────────────────────────
  "staples.title": "Pantry staples",
  "staples.hint":
    "Groceries you always keep in (oil, flour, rice, sugar) are left off your generated shopping lists, so you don't buy them again. Seasonings (salt, pepper, herbs) are handled by the {includeSpices} setting in Preferences.",
  // The setting is referred to by its short name here, not its full label —
  // a quoted control name inside a sentence, scoped to this sentence.
  "staples.hintIncludeSpices": "Include spices",
  "staples.matchHintLabel": "How staples are matched",
  "staples.matchHint":
    "Also hides the same food written another way: \"black pepper\" covers \"ground black pepper\". A different kind stays on the list, such as red onion when your staple is onion.",
  "staples.loading": "Loading staples…",
  "staples.connecting": "Connecting to server…",
  "staples.placeholder": "Add a staple (e.g. olive oil)",
  "staples.newStapleLabel": "New staple name",
  "staples.add": "Add",
  "staples.saving": "Saving…",
  "staples.saved": "Saved",
  "staples.saveFailed": "Save failed",
  "staples.empty": "No staples yet. Add the things you never need to buy.",
  "staples.max_one": "You can have at most {count} staple.",
  "staples.max_other": "You can have at most {count} staples.",

  // ─── Day layout editor ────────────────────────────────────────────────────
  "layout.empty": "No default set. Plans will use the \"Meals per day\" count instead.",
  "layout.addSlot": "+ Add a meal",
  "layout.addSlotMax": "+ Add a meal (max {max})",
  "layout.slot": "Slot {n}",
  "layout.moveUp": "Move slot {n} up",
  "layout.moveDown": "Move slot {n} down",
  "layout.remove": "Remove slot {n}",
  "layout.ariaLabel": "Day layout",

  // Meal types. These mirror MEAL_TYPES in constants/mealTypes.ts, and
  // i18n.test.ts asserts the two lists stay in step — a missing key here would
  // render a raw enum value into a dropdown.
  "mealType.breakfast": "Breakfast",
  "mealType.sweet_breakfast": "Sweet breakfast",
  "mealType.savory_breakfast": "Savory breakfast",
  "mealType.brunch": "Brunch",
  "mealType.snack": "Snack",
  "mealType.soup": "Soup",
  "mealType.lunch": "Lunch",
  "mealType.light_lunch": "Light lunch",
  "mealType.main_course": "Main course",
  "mealType.side_dish": "Side dish",
  "mealType.dinner": "Dinner",
  "mealType.hot_dinner": "Hot dinner",
  "mealType.cold_dinner": "Cold dinner",
  "mealType.dessert": "Dessert",

  // ─── Dietary selector ─────────────────────────────────────────────────────
  // ⚠️ LIABILITY COPY. The disclaimer below is the frontend half of the
  // transparency-not-endorsement rule (docs/dietary-reference.md Part 4).
  // A translation must NEVER promise safety — no "safe", "allergen-free",
  // "guaranteed". "Helper, not a guarantee" is the claim, in every language.
  // Under the diets, some of which doctors prescribe. The terms say the same in section 8.
  "diet.askDoctor":
    "If you eat this way because of a health condition, or cook for a baby, follow your doctor's advice. Mealbot gives no medical advice.",
  "diet.screeningDisclaimer":
    "Recipes are screened against your selected allergens and their common derivatives — this is a helper, not a guarantee. Always check product labels yourself.",
  "diet.sectionDiets": "Diets (combine any)",
  "diet.sectionAllergies": "Allergies to avoid",
  // One tick for all of somebody's allergies. Nothing here can see a trace.
  "diet.traces": "Avoid traces too",
  "diet.tracesNote":
    "Mealbot cannot see traces. With this on, the recipe and the shopping list remind you to check the label of everything packaged.",
  "diet.tracesToo": "traces too",
  "diet.tracesLine": "Even traces must be avoided: {list}. Check the label of everything packaged.",
  "diet.sulphiteHintLabel": "About sulphite screening",
  "diet.sulphiteHintText":
    "Sulphites are handled differently. We tell the AI to avoid them, but unlike the other 13 allergens there is no automatic check afterwards. Whether sulphites must be declared depends on how much is left in the finished product, which can't be worked out from a recipe. Check labels on wine, vinegar and dried fruit yourself.",

  // Diets and allergens mirror constants/dietary.ts, which mirrors the backend
  // enums. i18n.test.ts asserts all four lists stay in step.
  "diet.vegetarian": "Vegetarian",
  "diet.vegan": "Vegan",
  "diet.pescatarian": "Pescatarian",
  "diet.gluten_free": "Gluten-free",
  "diet.dairy_free": "Dairy-free",
  "diet.keto": "Keto",
  "diet.paleo": "Paleo",
  "diet.mediterranean": "Mediterranean",
  "diet.dash": "DASH",
  "diet.low_fodmap": "Low-FODMAP",
  "diet.diabetic": "Diabetic / low-GI",
  "diet.high_protein": "High protein",
  "diet.low_carb": "Low carb",
  "diet.halal": "Halal",
  "diet.kosher": "Kosher",
  "diet.balanced": "Balanced",
  "diet.baby_food": "Baby food (6–12 mo)",

  // EU-14 (Reg. 1169/2011 Annex II). Names are REGULATORY, so the Czech is the
  // wording used in Czech food labelling, not a literal translation.
  "allergen.cereals_with_gluten": "Gluten (cereals)",
  "allergen.crustaceans": "Crustaceans",
  "allergen.eggs": "Eggs",
  "allergen.fish": "Fish",
  "allergen.peanuts": "Peanuts",
  "allergen.soybeans": "Soy",
  "allergen.milk": "Milk / dairy",
  "allergen.tree_nuts": "Tree nuts",
  "allergen.celery": "Celery",
  "allergen.mustard": "Mustard",
  "allergen.sesame": "Sesame",
  "allergen.sulphites": "Sulphites",
  "allergen.lupin": "Lupin",
  "allergen.molluscs": "Molluscs",

  // ─── Meal planner ─────────────────────────────────────────────────────────
  "planner.cookNow": "Cook Now",
  "planner.intro": "Meals for several days and the shopping list for them.",
  // The New forms (boards P-New-*, D-New): the mode switch, steppers and
  // the diet summary.
  "form.modes": "What would you like to do",
  "form.fewerDays": "Fewer days",
  "form.moreDays": "More days",
  "form.fewerMeals": "Fewer meals a day",
  "form.moreMeals": "More meals a day",
  "form.fewerPeople": "Fewer people",
  "form.morePeople": "More people",
  "form.dietTitle": "Diets and allergies",
  "form.dietNone": "None chosen",
  "form.dietEdit": "Edit",
  "form.dietEditLabel": "Edit diets and allergies",
  // Someone alone in their household, with a profile saved in Settings. True
  // before and after the saved ones are added.
  "form.savedUnused":
    "While you are alone in your household, only the diets and allergies chosen here count, not your saved ones.",
  "form.savedAdd": "Add the saved ones",
  "form.more": "Anything else?",
  "form.moreCook": "tastes, foods to avoid, note",
  // Under the use-up chips, only where the right panel stands beside the form (B6).
  "form.useUpPanelHint": "Add “use soon” items from the fridge on the right with the + button.",
  "form.morePlan": "tastes, foods to avoid",
  // "Only from what I have": the line under the switch and the question before
  // generating more than that (EnoughAtHome). A rough count, hence "about".
  "atHome.meals_one": "For this many people, the food you have is enough for about {count} meal.",
  "atHome.meals_other": "For this many people, the food you have is enough for about {count} meals.",
  "atHome.none": "The food you have is not enough for a whole meal right now.",
  "atHome.shortTitle": "Not enough food at home",
  "atHome.shortNone":
    "What you have at home does not realistically make a whole meal. Turn off “only what you have” and the missing food goes on your shopping list.",
  "atHome.shortNonePlan":
    "What you have at home does not realistically make a whole meal. You can still have the plan made: the missing food goes on your shopping list.",
  "atHome.shortSome":
    "What you have at home is enough for about {meals} of the {asked} meals. The first ones are made only from it. For the others, the missing food goes on your shopping list.",
  "atHome.back": "Go back",
  "atHome.goOn": "Generate anyway",
  // The wait while a plan or a recipe is generated (boards P-Generating,
  // D-Generating). Only marking a meal or a Cook now recipe cooked takes food
  // from the fridge.
  "generating.eyebrow": "Generating",
  "generating.inProgress": "In progress",
  "generating.asked": "Your request",
  "generating.planTitle": "Making your meal plan",
  "generating.recipeTitle": "Making your recipe",
  "generating.planExplainer": "It is usually ready within half a minute, sometimes it takes longer. When the plan is ready, it shows here for you to confirm.",
  "generating.recipeExplainer": "It is usually ready in a few seconds, sometimes it takes longer. When the recipe is ready, it shows here.",
  "generating.planNote": "Nothing is taken from the fridge until you mark a meal as cooked.",
  "generating.recipeNote": "Nothing is taken from the fridge until you mark the recipe as cooked.",
  "generating.start": "Start",
  "generating.length": "Length",
  "generating.days_one": "{count} day",
  "generating.days_other": "{count} days",
  "generating.mealsEachDay": "Meals each day",
  "generating.perDay": "Set for each day",
  "generating.useUp": "Use up first",
  "generating.stockOnly": "Only what you have",
  "generating.fridgeOnly": "Only from the fridge",
  "generating.yes": "Yes",
  "generating.no": "No",
  "generating.someMeals": "For the meals you chose",
  "planner.planAhead": "Plan Ahead",
  "planner.days": "Days to plan",
  "planner.mealsPerDay": "Meals per day",
  "planner.people": "People",
  "planner.stockOnly": "Cook only from what you have",
  "planner.tastes": "Taste preferences (comma separated)",
  "planner.tastesPlaceholder": "e.g. spicy, savory, Asian",
  "planner.avoid": "Ingredients to avoid",
  "planner.avoidPlaceholder": "Type an ingredient to avoid and press Enter",
  "planner.useUp": "Ingredients to use up (this plan only)",
  "planner.useUpPlaceholder": "Type an ingredient and press Enter",
  "planner.customizeDays": "Choose the meals for each day",
  // Info hints (ROADMAP U-9). Only for controls whose BEHAVIOUR is not derivable
  // from the label — "Days to plan" and "People count" get none, because a hint
  // that restates its label teaches the user that hints are noise.
  // Each sentence below is checked against the code it describes: the override
  // priority in plan_service (day_layouts beats meals_per_day), the stock-only
  // and taste-filter rules in meal_plan.jinja, and FIELD_LIMITS.tastePreferences.
  // Each hint needs its OWN accessible name. Reusing the field's label gives two
  // controls one name — ambiguous to a screen reader, and it made getByLabelText
  // resolve to the hint button instead of the input. Not interpolated from the
  // label either: those end in a colon ("Meals per day:") and Czech would have to
  // decline the interpolated noun.
  "planner.mealsPerDayHintLabel": "About meals per day",
  "planner.mealsPerDayHint":
    "Ignored whenever a per-day layout applies: either because \"Choose the meals for each day\" is on, or because you saved a default day layout in Settings.",
  "planner.homeMeals": "Only for some meals",
  "planner.homeMealsHint": "For example today's breakfast and lunch, before the shopping comes. The rest is cooked with shopping.",
  "planner.homeMealsNone": "Tap the meals to cook from what you have. Until you do, the whole plan is cooked with shopping.",
  "planner.stockOnlyHintLabel": "About stock-only mode",
  "planner.stockOnlyHint":
    "As many meals as your food is enough for are made only from it, the soonest ones first. If you plan more, the others are cooked with shopping and the missing food goes on your shopping list. Salt, pepper and dried spices count as things you have. With this off, dishes are picked more freely: from your fridge they use what has to be eaten soon and what you pick to use up, and the rest is bought. Food you already have is not put on the shopping list.",
  "planner.tastesHintLabel": "About taste preferences",
  "planner.tastesHint":
    "These decide which dishes you get and how they are seasoned. In a plan for several days they are spread over the days, and a wish like “fish twice a week” is counted over the whole plan. “No mushrooms” counts like an ingredient to avoid. Only the first 20 are used.",

  // "Off" is NOT simply "uses the count": with a saved default layout in
  // Settings the count is ignored either way (plan_service._resolve_layout).
  // Kept in step with planner.mealsPerDayHint — the two describe one behaviour
  // and contradicted each other before #451.
  "planner.customizeDaysHint": "Only lunch on Sunday, for example.",
  "planner.customizeDaysSaved": "Only lunch on Sunday, for example. When this is off, the layout saved in Settings applies.",
  "planner.day": "Day {n}",
  "planner.dayEmpty": "Nothing is planned for this day.",
  "planner.dayLayoutLabel": "Day {n} layout",
  "planner.startDate": "Start date",
  "planner.replacesDraft": "A new plan replaces your unconfirmed draft.",
  "planner.generate": "Generate Plan",
  "planner.generating": "Generating Plan (This takes a moment)...",
  "planner.errorPrefix": "Error:",
  "planner.generateFailed": "Plan generation failed. Please try again.",
  // Over a draft just made on New: back to the form, as it was left.
  "planner.newPlan": "Back to the form",
  "planner.badgeFinished": "Finished",

  "planner.confirm": "Confirm Plan",
  "planner.confirming": "Confirming...",
  "planner.unconfirm": "Un-confirm",
  "planner.unconfirming": "Un-confirming...",
  "planner.unconfirmTitle": "Go back to a draft you can edit",
  "planner.finish": "Finish Plan",
  "planner.finishing": "Finishing...",
  "planner.reopen": "Reopen",
  "planner.reopening": "Reopening...",
  "planner.reopenTitle": "Return to the active plan",
  "planner.confirmHintLabel": "About confirming",
  "planner.finishEditFirst": "Save or cancel the recipe you are editing first.",
  "planner.confirmHint":
    "Saves the plan and adds it to the shared shopping list. The food in your fridge is only set aside for its meals. It is taken out when you mark a meal as cooked.",
  "planner.saveFailed": "Save failed",

  "planner.shoppingList": "Shopping List",
  "planner.copy": "Copy",
  "planner.copied": "Copied ✓",
  "planner.copyFailed": "Could not copy",
  "planner.copyLabel": "Copy shopping list",
  "planner.share": "Share",
  "planner.shareLabel": "Share shopping list",
  "shopping.inBasket": "{done} of {total} in the basket",
  "shopping.tickFailed": "Couldn't save that tick. Please try again.",
  "app.waitingToRead": "You're without a signal. This loads by itself once you're back online.",
  "app.waitingToSend":
    "You're without a signal. This is sent by itself once you're back online. Keep the app open until then.",
  "shopping.noSignal":
    "You're without a signal. What you tick is saved by itself once you're back online. If you close the app before that, just open it again later today.",
  // An open draft's own list (B9), on Shopping and in the right panel.
  "shopping.forDraftFrom": "For the draft from {date}",
  "shopping.forDraft": "For this draft",
  "shopping.draftHint":
    "What confirming this draft would add to the shared shopping list: what its meals need that your fridge and pantry staples don't cover. Fridge food your confirmed plans count on stays theirs. Nothing can be ticked here, since nothing is bought yet. Once you confirm, these items move to the shared list, where you can tick them.",
  "shopping.draftNothingToBuy": "This draft needs nothing from the shop.",
  // The household's one list (Q86), on Shopping and in the right panel.
  "shopping.forAllPlanned": "For all planned meals",
  "shopping.sharedHint":
    "Adds up what the uncooked meals of all your confirmed plans still need from today on, minus what your fridge holds for them and your pantry staples. A cooked meal drops off. Everyone in your household sees the same ticks. When a new plan needs more of an item, its tick is cleared.",
  "shopping.staplesLeftOff": "Your pantry staples are left off.",
  "shopping.nothingToBuy": "Nothing to buy for your planned meals.",
  "shopping.noPlans": "Your shopping list will show here once you confirm a meal plan.",
  "shopping.loading": "Loading the shopping list...",
  "shopping.loadFailed": "Couldn't load the shopping list. Check your connection and try again.",
  "shopping.retry": "Try again",
  "shopping.boughtAll": "Bought everything",
  "shopping.boughtAllDone": "Everything is ticked off.",
  "shopping.undo": "Undo",
  "shopping.ticksFailed": "Couldn't save those ticks. Please try again.",
  // Bought food to the fridge, through the scan's review.
  "shopping.toFridgeAsk": "Add them to the fridge too?",
  "shopping.toFridgeYes": "Yes",
  "shopping.toFridgeNo": "No",
  "shopping.toFridgeTicked": "Add ticked to the fridge",
  "shopping.toFridgeIntro":
    "The dates are our estimate of how long things keep. Correct what the pack says otherwise, then add it all to the fridge.",
  "shopping.toFridgeHintLabel": "About these amounts",
  "shopping.toFridgeHint":
    "The amounts start as the shopping list has them. Change each to what you bought, say 500 g when the list asked for 100 g and the pack was bigger.",
  "shopping.toFridgeGone":
    "These are no longer ticked on the list: {names}. If someone in your household has put them in the fridge meanwhile, remove them here. Otherwise tap Add to Fridge again.",
  "shopping.toFridgeAdded": "Added to the fridge.",
  "planner.shoppingListHintLabel": "About the shopping list",

  "chips.remove": "Remove {chip}",
  "chips.count": "{count} of {max}",
  "chips.limitReached": "Limit of {max} reached. Remove one to add another.",
  "fields.tastesOverLimit": "Only the first {max} will be used. You entered {count}.",
  // Shared by Cook Now and Plan Ahead: the same field, never both on screen.
  "fields.avoidHintLabel": "About the avoid list",
  "fields.avoidHint":
    "The AI is asked to leave these out, but nothing checks the recipe afterwards. For allergies, use the allergy chips above instead.",

  // ─── Meal card ────────────────────────────────────────────────────────────
  "meal.again": "Another meal",
  "meal.people_one": "{count} person",
  "meal.people_other": "{count} people",
  "meal.cooked": "Cooked",
  "meal.notCooked": "Not cooked",
  "meal.cookedNote": "The food is out of your fridge. Tap Cooked again to put it back.",
  "meal.markCooked": "Mark as cooked",
  "meal.markNotCooked": "Mark as not cooked",
  "meal.eaten": "Eaten",
  "meal.notEaten": "Not eaten",
  "meal.markEaten": "Mark as eaten",
  "meal.markNotEaten": "Mark as not eaten",
  "meal.eatenFailed": "Couldn't save that. Check your connection and try again.",
  "meal.cookFailed": "Couldn't mark as cooked. Check your connection and try again.",
  "meal.uncookFailed": "Couldn't mark as not cooked. Check your connection and try again.",
  "meal.edit": "Edit",
  "move.today": "Not cooking today",
  "move.other": "Move to a later day",
  "move.title": "Move this meal?",
  "move.rests": "Eating something that's left instead? How many portions?",
  "move.loading": "Working out what moves where…",
  "move.first": "{name} moves to {day}. The food you have for it stays planned.",
  "move.others": "More meals move, to these days. The rest stay where they are.",
  "move.empty": "The plan will then be missing a {meal} ({day}). Fill it with \"{button}\".",
  "addMeal.open": "Add a meal",
  "addMeal.title": "Add a meal to the plan?",
  "addMeal.message":
    "Mealbot suggests one meal for {day}, for the same people and with the same wishes as the rest of the plan. It is added only when you say yes, and what you don't have for it goes on the shopping list.",
  "addMeal.confirm": "Suggest a meal",
  "addMeal.making": "Writing the meal…",
  "addMeal.failed": "The meal could not be added. Check your connection and try again.",
  "addMeal.notWritten": "Mealbot could not suggest a meal. Check your connection and try again.",
  "addMeal.done": "The meal is in your plan.",
  "addMeal.another": "Not in the mood for this",
  "addMeal.anotherTitle": "Something else instead?",
  "addMeal.anotherMessage": "Mealbot suggests another meal in place of \"{name}\". It goes into the plan only when you say yes.",
  "addMeal.wish": "What do you feel like? (optional)",
  "addMeal.wishPlaceholder": "For example fried eggs with some asparagus",
  "addMeal.wishNote":
    "You can dictate it too, with the microphone on your phone's keyboard. Leave it empty and Mealbot picks. Don't write allergies here: we only check those you set when you made the plan.",
  "addMeal.anotherRest": "To leave some for {days}, the new recipe makes more portions.",
  "addMeal.offerTitle": "Does this suit you?",
  "addMeal.offerMessage": "Nothing in your plan has changed yet.",
  "addMeal.yes": "Yes, put it in the plan",
  "addMeal.saving": "Putting it in…",
  "addMeal.no": "No, something else",
  "addMeal.againTitle": "What should be different?",
  "addMeal.againMessage": "Mealbot suggests another meal in place of \"{name}\".",
  "addMeal.wrong": "What's wrong with it? (optional)",
  "addMeal.wrongPlaceholder": "For example no mushrooms, or something quicker",
  "addMeal.stillCounts": "What you wrote before still counts.",
  "addMeal.again": "Try again",
  "addMeal.back": "Back to the suggestion",
  "addMeal.leave": "Leave the plan as it is",
  "addMeal.anotherDone": "Now in your plan: {name}",
  "remember.title": "Remember this?",
  "remember.message": "In your plan now: {name}. Mealbot can add it to what you like. It will plan it again now and then, and add dishes in the same spirit.",
  "remember.breakfasts": "What you like for breakfast",
  "remember.lunches": "What you like for lunch",
  "remember.dinners": "What you like for dinner",
  "remember.note": "You can change the words, to \"something lighter\" for example. Edit or delete it any time in Preferences.",
  "remember.save": "Remember",
  "remember.saving": "Saving…",
  "remember.no": "Not now",
  "remember.failed": "It could not be saved. Please try again.",
  "move.longer": "Your plan then ends on {day}.",
  "move.taken": "You have another plan for {day}. The calendar shows both.",
  "move.expired": "Past its date already: {foods}. Check it before you cook, or buy it again.",
  "move.pastDate":
    "By the time you cook the meals that move, this is past its date: {foods}. Freeze what can be frozen, or cook them sooner.",
  "move.confirm": "Move",
  "move.moving": "Moving…",
  "move.failed": "Couldn't move the meal. Check your connection and try again.",
  "move.done": "Moved. {name} is now on {day}.",
  "move.doneNotRests": "Moved. {name} is now on {day}. The portions you're eating couldn't be saved, so take them off the list \"Left from cooking\".",
  "meal.editTitle": "Edit this recipe",
  // Plan view only. In Cook Now the edited recipe IS what gets debited.
  "meal.editIngredientsHintLabel": "About editing ingredients",
  "meal.editIngredientsHint":
    "Changes here update the draft's shopping list. Items marked as spice are never taken from the fridge.",
  // A confirmed plan's meals feed the household's live list (Q86).
  "meal.editIngredientsHintConfirmed":
    "Changes here update the shopping list. The food is taken from the fridge when you mark the meal as cooked. Items marked as spice are never taken.",
  // "Something's missing" on a recipe (MissingIngredients.tsx).
  "missing.button": "Something's missing",
  "missing.title": "What don't you have?",
  "missing.message":
    "Tick what you don't have or don't have enough of. We'll look at what's in your fridge and say what you can do.",
  "missing.have": "How much you have (optional)",
  "missing.enough": "That's enough for the recipe, so it isn't missing.",
  "missing.ask": "What can I do?",
  "missing.asking": "Looking…",
  "missing.failed": "We couldn't find out what to do without it. Please try again.",
  "missing.answerTitle": "What to do about it",
  "missing.willChange": "If you agree, the recipe is rewritten to match.",
  "missing.cookbookToo": "The same recipe is in your cookbook, so it changes there too.",
  "missing.leftoversToo": "The leftovers planned from this meal change with it.",
  "missing.neededTitle": "It won't work without it",
  "missing.shortTitle": "That won't be enough",
  "missing.haveSome": "{food}, you have {amount}",
  "missing.instead": "Instead: {use}",
  "missing.makeUp": "For the rest: {use}",
  "missing.isEnough": "What you have will do",
  "missing.needsMore": "The dish needs more of it",
  "missing.leaveOut": "Just leave it out",
  "missing.needed": "The dish needs it",
  "missing.atHome": "You have it",
  "missing.notAtHome": "Your lists don't show enough of it, so check that you have it.",
  "missing.stillListed": "Your fridge list still has it. Delete it there, or other meals will count on it.",
  "missing.listsMore": "Your fridge list still has more of it. Correct it there, or other meals will count on it.",
  "missing.makesLess": "The recipe takes less of the other foods too, so it makes less.",
  "missing.alsoAdded": "The recipe also needs: {foods}.",
  "missing.take": "Change the recipe",
  "missing.taking": "Changing…",
  "missing.keep": "Leave it as it is",
  "missing.again": "Choose again",
  "missing.close": "Close",
  "missing.changed": "This meal or its plan has changed in the meantime, so the recipe stayed as it was. Close this and have a look.",
  "meal.startCooking": "Start cooking",
  "meal.startCookingTitle": "Cook this recipe step by step",
  "meal.leftovers": "Leftovers",
  "meal.leftoverFavoriteTitle":
    "Leftovers can't be saved to the cookbook. Save the original meal instead.",
  // The source is an LLM-written meal NAME, so it cannot be inflected. Czech
  // quotes it as an appositive after "z jídla" rather than trying to decline
  // it — "z Guláš" would be wrong and "z Guláše" is unknowable from here.
  "meal.leftoverFrom": "Uses leftovers from {source}. Nothing extra to buy.",
  "meal.leftoverFromUnknown": "Uses leftovers from an earlier meal. Nothing extra to buy.",
  // Keep-and-reheat lines (docs/food-storage-design.md, slice 3): the
  // strictest figure of the UK FSA, SZÚ and the Czech Ministry of
  // Agriculture, sources on the same line. Every storage.* key passes the
  // wording lint in i18n.test.ts.
  "storage.leftoversFridge":
    "Keep in the fridge and eat within 2 days (cooked rice within 24 hours), or put it in the freezer. Reheat only once, until it is steaming hot in the middle (at least 75 °C). Bring soups and sauces to the boil. Sources: UK FSA, Czech National Institute of Public Health (SZÚ), Czech Ministry of Agriculture.",
  "storage.leftoversFreezer":
    "Let the extra portions cool in small containers, then put them in the freezer within 2 hours of cooking (cooked rice within 1 hour). Thaw them in the fridge, serve within 24 hours and reheat only once. Throw away anything left in the bowl. Sources: UK FSA, Czech Ministry of Agriculture, NHS.",
  // Cook-mode temperature lines (slice 7). The numbers and the sources come
  // from the server's table, so these keys hold no digit (i18n.test.ts).
  "storage.cookHold": "{food}: cook until the middle reaches at least {core}\u00a0°C, or {hold}\u00a0°C for {minutes} minutes.",
  "storage.cookCore": "{food}: cook until the middle reaches at least {core}\u00a0°C.",
  "storage.cookSources": "Sources: {sources}.",
  "storage.cookSourceUs": "US guidance. Source: {sources}.",
  "storage.foodPoultry": "Poultry",
  "storage.foodMinced": "Minced meat and sausages",
  "storage.foodPork": "Pork",
  "storage.foodEgg": "Eggs",
  "storage.foodFish": "Fish and shellfish",
  "storage.sourceSzu": "Czech National Institute of Public Health (SZÚ)",
  "storage.sourceFsa": "UK FSA",
  "storage.sourceEfsa": "EFSA (EU)",
  "storage.sourceUsda": "US Department of Agriculture (USDA)",
  // {nhs} and {szu} are links named as the bodies call themselves; the NHS
  // page is about pregnancy, SZÚ's covers every group.
  "storage.atRisk":
    "Pregnant, over 65, cooking for a baby or with a weakened immune system? Stricter advice applies, for example from {szu} or, in pregnancy, from the {nhs}.",
  "storage.cookLookupFailed": "Cooking temperatures could not be loaded for this dish.",
  // A fridge date by its kind (docs/food-storage-design.md, slice 6b). The
  // pack's own words for a pack date; an estimate says so, and its hint says
  // whose. No figure is written here: the keep lines take the server's.
  "storage.rowUseBy": "Use by {date}",
  "storage.rowBestBefore": "Best before {date}",
  "storage.rowEstimate": "Estimate: {date}",
  "storage.kindEstimate": "Estimate",
  "storage.kindHintLabel": "About this date",
  "storage.kindHintTable":
    "An estimate from USDA FoodKeeper (US): the short end of how long this food usually keeps in a fridge. The date on the pack always wins.",
  "storage.kindHintOpened":
    "This pack is open. The date is an estimate from USDA FoodKeeper (US): the short end of how long this food usually keeps in a fridge, once opened if the table says so. What the pack says always wins.",
  "storage.kindHintAi": "Estimated by AI, not read from the pack. The date on the pack always wins.",
  // The manual-add prefill. Read with tn(key, high, { low }); a range always
  // has high of 2 or more, so its _one forms exist only for the type.
  "storage.keepsDays_one": "Usually keeps {count} day in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsDays_other": "Usually keeps {count} days in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsDaysRange_one": "Usually keeps {low} to {count} day in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsDaysRange_other": "Usually keeps {low} to {count} days in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsWeeks_one": "Usually keeps {count} week in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsWeeks_other": "Usually keeps {count} weeks in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsWeeksRange_one": "Usually keeps {low} to {count} week in a fridge, based on USDA FoodKeeper (US).",
  "storage.keepsWeeksRange_other": "Usually keeps {low} to {count} weeks in a fridge, based on USDA FoodKeeper (US).",
  // The ↻ glyph carries the meaning on narrow screens; the word is the label.
  "meal.leftoversShort": "↻ Leftovers",
  "meal.fromHome": "From what you have",
  "meal.homeShort": "Needs shopping",
  "meal.fromCookbook": "From your cookbook",
  "meal.leftoversFromTitle": "Leftovers from {source}",
  "meal.leftoversFromBadge": "↻ Leftovers from {source}",

  // The calendar chip's provenance line. Four shapes rather than one sentence
  // glued from "Leftovers" + "from {date}" + "— {name}": the server can fail to
  // resolve either half independently, and Czech needs "z" + a genitive date,
  // which no shared prefix can carry. The bare case reuses `meal.leftovers`.
  "calendar.leftoverFromDateAndName": "Leftovers from {date}: {name}",
  "calendar.leftoverFromDate": "Leftovers from {date}",
  "calendar.leftoverFromName": "Leftovers: {name}",

  // ─── Nutrition (MealNutrition.tsx; docs/nutrition-design.md) ─────────────
  // Words the design allows: "≈", approximate, calculated from, at least, not
  // counted, per serving. Never accurate, exact, healthy, balanced, recommended
  // or any claim of suitability; i18n.test.ts scans every key below. Every
  // figure is Mealbot's calculation from Ciqual data, never an Anses figure.
  "nutrition.chip": "≈ {kcal} kcal per serving",
  "nutrition.chipShort": "≈ {kcal} kcal",
  "nutrition.chipAtLeast": "At least {kcal} kcal per serving",
  "nutrition.chipAtLeastShort": "At least {kcal} kcal",
  "nutrition.chipNoData": "Not enough data for nutrition",
  // The day header: one serving of each meal that day, added up. A no-break space keeps
  // a number with its unit when the line wraps at the " · " separators.
  "nutrition.dayTotal": "≈\u00a0{kcal}\u00a0kcal · {protein}\u00a0g protein · {fat}\u00a0g fat · {carbohydrate}\u00a0g carbohydrate per person",
  "nutrition.dayTotalAtLeast": "At least\u00a0{kcal}\u00a0kcal · {protein}\u00a0g protein · {fat}\u00a0g fat · {carbohydrate}\u00a0g carbohydrate per person",
  "nutrition.dayTotalShort": "≈\u00a0{kcal}\u00a0kcal per person",
  "nutrition.dayTotalAtLeastShort": "At least\u00a0{kcal}\u00a0kcal per person",
  "nutrition.perServing": "Per serving, approximately",
  "nutrition.perServingAtLeast": "Per serving, at least",
  "nutrition.energy": "Energy",
  "nutrition.protein": "Protein",
  "nutrition.fat": "Fat",
  "nutrition.carbohydrate": "Carbohydrate",
  "nutrition.kcalUnit": "kcal",
  "nutrition.kjUnit": "kJ",
  "nutrition.servings_one": "The dish is one serving.",
  "nutrition.servings_other": "The dish is split into {count} equal servings.",
  "nutrition.servingNote": "A serving is an equal share of the dish, not what any one person eats.",
  "nutrition.servingByAge":
    "These figures are for an adult's serving. Children eat with you, so they get a smaller share of the dish, by how much energy they need at their age.",
  "nutrition.notEnoughData":
    "Too few of this meal's ingredients could be counted to give a figure.",
  "nutrition.leftoverNote":
    "Leftovers of an earlier meal: the figures and their sources are the ones shown there.",
  "nutrition.notCounted": "Not counted: {names}",
  "nutritionReason.not_recognised": "not recognised",
  "nutritionReason.not_in_table": "not in the food table",
  "nutritionReason.amount_not_given": "amount not given",
  "nutritionReason.frying_fat": "frying fat, amount eaten unknown",
  // The accessible name of the provenance table's scroll box, which takes
  // keyboard focus so its clipped columns can be scrolled into view.
  "nutrition.provenanceLabel": "Where each value comes from",
  "nutrition.colIngredient": "Ingredient",
  "nutrition.colGrams": "Weight",
  "nutrition.colFood": "Matched food",
  "nutrition.colPer100": "kcal per 100 g",
  "nutrition.colDish": "kcal in the dish",
  "nutrition.colConfidence": "Confidence",
  "nutrition.toTaste": "to taste",
  // After a weight, for meat on the bone: "800 g (624 g without the bone)".
  "nutrition.withoutBone": "({grams} g without the bone)",
  "nutrition.confidenceHint":
    "Confidence: the lowest reliability rating Ciqual gives the protein, fat and carbohydrate values of that food, from A (most reliable) to D (least reliable).",
  "nutrition.matchedByAiHint":
    "* AI chose this row for the ingredient, and nobody has checked it. The values themselves come from the table.",
  "nutrition.captionCalculated":
    "Calculated from the Ciqual 2025 food composition table for the ingredient weights in this recipe, split between the servings.",
  // An Open Food Facts row (docs/nutrition-design.md, "Open Food Facts label
  // rows"): its confidence cell names how many products the median is of.
  "nutrition.labelMedian_one": "label median, {count} product",
  "nutrition.labelMedian_other": "label median, {count} products",
  "nutrition.labelMedianHint":
    "Label median: each value is the middle one of the nutrition labels of that many packaged products sold in Czechia or Slovakia (with an even number, the average of the two middle ones), and a recipe sold under several brands counts once.",
  // Follows captionCalculated when a meal uses an Open Food Facts row.
  "nutrition.captionLabels":
    "Rows marked \"label median\" use the median of the nutrition labels of packaged products instead.",
  "nutrition.captionRealValues": "Real values depend on the product, the cut and how you cook it.",
  "nutrition.captionNotAdvice":
    "Not dietary or medical advice. Do not use these figures to dose insulin or any other medicine.",
  // {source} is the link to the dataset's DOI, its text "Ciqual 2025 (Anses)"
  // from the API; Etalab 2.0 asks for the grantor and the date of the update.
  "nutrition.source": "Source: {source}, updated {date}",
  // The ODbL 4.3 notice and the 4.6 offer, shown wherever an Open Food Facts
  // value is. {off} and {odbl} are links whose text is a proper name ("Open
  // Food Facts", "Open Database License (ODbL)"), set in the component;
  // {folder} links to the published rows, its text the key below.
  "nutrition.offNotice": "Contains information from {off}, which is made available here under the {odbl}.",
  "nutrition.offRows": "We publish the label values we use, under the same licence, {folder}.",
  "nutrition.offRows.folderLink": "in our public repository",
  // {usda} is the link "FoodData Central (USDA)". Shown wherever one of its rows is.
  "nutrition.usdaNotice": "Some foods that Ciqual does not have come from {usda}, the American food table. We recalculate its figures by the European rules.",
  // {mvt} is the link "Matvaretabellen 2026", {licence} the link "CC BY 4.0".
  "nutrition.mvtNotice": "A few foods, such as parsley root, come from {mvt}, the food table of the Norwegian Food Safety Authority ({licence}). Its figures are unchanged.",
  "nutrition.unavailable": "Nutrition figures are not shown for this plan.",
  "nutrition.unavailableHintLabel": "Why this plan has none",
  "nutrition.unavailableInfantHint":
    "This plan includes baby food. An equal split between adult and baby servings would mean nothing, so it shows no figures.",
  "nutrition.unavailableRemovedHint":
    "The diets and allergies this plan was made for were removed, so Mealbot cannot tell whether it included baby food, and it shows no figures.",

  // ─── Cook Now form ────────────────────────────────────────────────────────
  "cookNow.intro":
    "Get one recipe for right now. When you've cooked it, mark it cooked and we take the food out of your fridge.",
  "cookNow.markCookedHintLabel": "About marking as cooked",
  "cookNow.markCookedHint":
    "Subtracts these amounts from the same food in your fridge, even if it is written a little differently. Spices are subtracted too, unless “Include spices in shopping list” is off in Settings. Ingredients with no matching fridge item are skipped. There is no undo.",
  "cookNow.mealType": "Meal type",
  "cookNow.people": "People",
  "cookNow.stockOnly": "Only use what's in the fridge",
  "cookNow.tastes": "Taste preferences (comma separated)",
  "cookNow.tastesPlaceholder": "e.g. spicy, light, Mediterranean",
  "cookNow.avoid": "Ingredients to avoid",
  "cookNow.avoidPlaceholder": "Type an ingredient to avoid and press Enter",
  "cookNow.feature": "Ingredients to use",
  "cookNow.featurePlaceholder": "Type an ingredient and press Enter",
  "cookNow.note": "Note (optional)",
  "cookNow.notePlaceholder": "e.g. pasta-based, quick, use up cilantro",
  "cookNow.generate": "Generate recipe",
  "cookNow.generating": "Generating…",
  "cookNow.generateFailed": "Failed to generate recipe.",
  // Over a recipe just made: back to the form, as it was left.
  "cookNow.newRecipe": "Back to the form",
  "cookNow.saveFailed": "Failed to save recipe.",
  "cookNow.dismissError": "Dismiss",
  "cookNow.favoriteFailed": "Couldn't save to your cookbook. Check your connection and try again.",
  "cookNow.unfavoriteFailed": "Couldn't remove from your cookbook. Check your connection and try again.",
  "cookNow.saving": "Saving…",
  "cookNow.cookFailed": "Couldn't save. Check your connection and try again.",

  // ─── Cook mode ────────────────────────────────────────────────────────────
  "cook.done": "Done cooking",
  "cook.leftoversNote": "Some of this dish is planned as leftovers.",
  "cook.closeTitle": "Close cooking mode",
  "cook.ingredients": "Ingredients",
  "cook.hideIngredients": "Hide ingredients",
  "cook.startTimer": "Start a timer",
  "cook.cancel": "Cancel",
  "cook.dismiss": "Dismiss",
  "cook.pause": "Pause",
  "cook.resume": "Resume",
  "cook.addAnotherTimer": "Add another:",
  "cook.firstTimerHint": "Tap a time in the step, or set one:",
  "cook.ownTimerHint": "Set a timer:",
  "cook.minutesAbbrev": "min",
  "cook.customTimerLabel": "Custom timer minutes",
  "cook.setTimer": "Set timer",
  "cook.stepOf": "Step {n} of {total}",
  "cook.saving": "Saving…",
  "cook.timeUp": "⏰ Time's up!",
  "cook.timerRemaining": "Timer {clock} remaining",
  "cook.back": "Back",
  "cook.next": "Next",
  "cook.coreTemperature": "Core temperature",
  "cook.screenAwake": "The screen stays on while you cook.",
  "cook.progress": "Cooking progress",
  "cook.backToCooking": "Back to cooking {label}",
  "cook.timerFor": "Timer for {label}",
  "cook.dismissTimer": "Dismiss timer for {label}",
  "cook.cancelTimer": "Cancel the timer for {label}",
  // The notification of a timer that is done, the browser's and the iPhone
  // app's, and the line shown when the app may not send any.
  "cook.notificationTitle": "{duration} timer is done",
  // The two buttons of the iPhone's alarm.
  "cook.alarmStop": "Stop",
  "cook.alarmOpen": "Open",
  "cook.lockNote":
    "Timers will not ring on a locked phone until you allow notifications for Mealbot in the phone's Settings.",
  // Android only: the switch the button opens is called "Alarms & reminders".
  "cook.lockNoteLate":
    "On a locked phone a timer can ring up to an hour late until you allow alarms and reminders for Mealbot.",
  "cook.lockNoteAllow": "Allow",
  // iPhone only, from iOS 26: the person said no to alarms and yes to notifications.
  "cook.lockNoteQuiet":
    "On silent or in a Focus mode, timers may not ring on a locked phone until you allow alarms for Mealbot in the phone's Settings.",
  // The name of our notifications in Android's settings.
  "cook.timersChannel": "Cooking timers",

  // ─── Meal editor ──────────────────────────────────────────────────────────
  "editor.header": "Editing {mealType} (the meal type stays)",
  "editor.nameLabel": "Name",
  "editor.name": "Meal name",
  "editor.totalTime": "Total time (minutes, optional)",
  "editor.totalTimeLabel": "Total time in minutes",
  "editor.ingredients": "Ingredients",
  "editor.ingredient": "Ingredient",
  "editor.needsPositiveAmount": "Every ingredient needs a positive amount in grams.",
  "editor.saving": "Saving…",
  "editor.cancel": "Cancel",
  "editor.save": "Save",
  "editor.grams": "g",
  "editor.spice": "spice",
  "editor.addIngredient": "+ Add ingredient",
  "editor.steps": "Steps",
  "editor.addStep": "+ Add step",
  "editor.ingredientName": "Ingredient {n} name",
  "editor.ingredientGrams": "Ingredient {n} grams",
  "editor.ingredientSpice": "Ingredient {n} is a spice",
  "editor.removeIngredient": "Remove ingredient {n}",
  "editor.step": "Step {n}",
  "editor.removeStep": "Remove step {n}",

  // ─── Fridge ───────────────────────────────────────────────────────────────
  "fridge.title": "Fridge",
  "fridge.titleHintLabel": "How the fridge changes",
  "fridge.titleHint":
    "This is what you have at home. A confirmed plan only sets food aside. It is taken out when you mark the meal as cooked, soonest date first, and marking it as not cooked puts it back. “Left after cooking” shows what is left once everything planned is cooked, and that is all your next plan counts on. When you correct an amount here, the shopping list follows right away.",
  "fridge.loginPrompt": "Please log in to view and edit your fridge.",
  "fridge.loading": "Loading inventory...",
  "fridge.connecting": "Connecting to server…",
  "fridge.empty": "Fridge is empty.",
  "fridge.addIngredient": "Add ingredient",
  "fridge.scan": "Scan into fridge",
  // The two buttons at the top of the screen read these short labels; their
  // accessible names stay the full ones (they name their own screens).
  "fridge.addShort": "Add",
  "fridge.scanShort": "Scan",
  "fridge.startFresh": "Start fresh",
  "fridge.startFreshHintLabel": "About Start fresh",
  "fridge.startFreshHint":
    "Start fresh replaces the whole fridge list with what you scan now. You can undo it right after. Old items are not counted as waste. If the list hasn't changed for 14 days, the app asks you once.",
  "fridge.actions": "Fridge actions",
  "fridge.editItem": "Edit {name}, {amount}",
  "fridge.count_one": "{count} item",
  "fridge.count_other": "{count} items",
  "fridge.remove": "Remove",
  "fridge.removeAll": "Remove all",
  "fridge.removing": "Removing…",
  // Which amounts the list shows. "planned" and "atHome" are the note under a
  // food the plans will use: the amount the other view would show.
  "fridge.amounts": "Amounts to show",
  "fridge.amountsNow": "At home now",
  "fridge.amountsLeft": "Left after cooking",
  "fridge.planned": "{amount} planned",
  "fridge.atHome": "{amount} at home",
  "fridge.sort": "Sort by",
  "fridge.sortName": "Name",
  "fridge.sortQty": "Qty",
  "fridge.sortExpires": "Date",
  "fridge.useSoon": "use soon",
  "fridge.opened": "opened",
  // The right panel's + on a use-soon row while a New form is on screen (B6);
  // a toggle, so the label stays and aria-pressed says it is in.
  "fridge.addToPlan": "Add {name} to the ingredients to use up",
  "fridge.addToCook": "Add {name} to the ingredients to use",
  "fridge.expires": "until {date}",
  "fridge.earliest": "earliest {date}",
  "fridge.removeGroupTitle": "Remove all batches?",
  "fridge.removeItemTitle": "Remove ingredient?",
  "fridge.removeItemBody": "Remove \"{name}\" ({amount}) from your fridge?",
  // Shown in the remove dialog only when the food-waste preference is on.
  "fridge.wasteQuestion": "Where did it go?",
  "fridge.wasteEaten": "Ate it",
  "fridge.wasteThrownOut": "Threw it out",
  "fridge.wasteOptionalHint": "Optional. Removing works either way.",
  "fridge.saveFailed": "Failed to save: {message}",
  "fridge.unknownError": "Unknown error",
  "fridge.dismissNotice": "Dismiss",
  // A "batch" is a separate purchase of the same ingredient, with its own
  // expiry date.
  "fridge.batchN": "Batch {n}",
  "fridge.batches_one": "{count} batch",
  "fridge.batches_other": "{count} batches",
  "fridge.removeGroupBody_one":
    "Remove all {count} batch of \"{name}\" from your fridge?",
  "fridge.removeGroupBody_other":
    "Remove all {count} batches of \"{name}\" from your fridge?",

  // ─── What is left of cooked meals (Rests) ─────────────────────────────────
  "rests.title": "Left from cooking",
  "rests.titleFreezer": "Cooked and in the freezer",
  "rests.portions_one": "{count} portion",
  "rests.portions_other": "{count} portions",
  "rests.frozen": "in the freezer",
  "rests.today": "eat or freeze it today",
  "rests.tomorrow": "eat it by tomorrow",
  "rests.twoDays": "eat it within 2 days",
  "rests.late": "kept too long, better throw it away",
  "rests.eaten": "Eaten",
  "rests.eatenOne": "1 portion eaten",
  "rests.eatenAll": "All eaten",
  "rests.freeze": "Put in the freezer",
  "rests.thrown": "Thrown away",
  "rests.more": "{name}: more options",
  "rests.open": "Something's left",
  "rests.left_one": "{count} portion left",
  "rests.left_other": "{count} portions left",
  "rests.ask": "How much is left?",
  "rests.count": "Portions",
  "rests.fewer": "One portion less",
  "rests.moreOf": "One portion more",
  "rests.cookedToday": "Cooked only today",
  "rests.toFreezer": "It goes in the freezer",
  "rests.save": "Save",
  "rests.saving": "Saving…",
  "rests.failed": "Couldn't save that. Check your connection and try again.",

  // ─── Meals of past days not marked as cooked (PastMeals) ──────────────────
  "pastMeals.notice_one": "{count} meal from past days isn't marked as cooked, so its food is still listed here.",
  "pastMeals.notice_other": "{count} meals from past days aren't marked as cooked, so their food is still listed here.",
  "pastMeals.open": "Go through them",
  "pastMeals.title": "Which of these did you cook?",
  "pastMeals.message": "The food for the ticked meals is taken from the fridge. We won't ask about the others here again.",
  // Only in the phone apps, where marking one meal as cooked does write there.
  "pastMeals.notInHealth": "They are not added to your phone's health data afterwards.",
  "pastMeals.save": "Save",
  "pastMeals.saving": "Saving…",
  "pastMeals.failed": "Saving failed. Try again.",

  // ─── Finish screen (B7): what finishing does, said before it happens ──────
  // Each line states what POST /plan/{id}/finish really does
  // (plan_service.finish_plan_fridge): the fridge stays as it is, so food of a
  // meal eaten but not marked cooked is still listed, and cook marks and edits
  // stop. Nothing more.
  "finish.notOver": "This plan isn't over yet: its last day is {day}.",
  "finish.whatHappens": "What happens",
  "finish.food_one": "The food for {count} uncooked meal stays in the fridge. If you did cook it, mark it as cooked first.",
  "finish.food_other": "The food for {count} uncooked meals stays in the fridge. If you did cook any of them, mark those as cooked first.",
  "finish.foodAllCooked": "The food for these meals has already been taken out of the fridge.",
  // Until the preview arrives, or when it fails: the same line without a count.
  "finish.foodUnknown": "The food for uncooked meals stays in the fridge.",
  "finish.locks": "After that, meals can't be edited or marked cooked.",
  "finish.reopen": "You can reopen the plan later.",
  "finish.back": "Back without finishing",
  "finish.previewFailed": "Couldn't check the fridge for food past its date. You can finish without it.",
  "finish.failed": "Couldn't finish the plan. Nothing changed. Try again.",

  // ─── Food past its date, on the finish screen ─────────────────────────────
  // Deliberately never says "safe" or "still good to eat": the app is not
  // judging edibility and must not imply it has. The user is telling US.
  "expired.title": "Anything past its date?",
  "expired.body_one": "1 item in your fridge is past the date on it.",
  "expired.body_other": "{count} items in your fridge are past the date on them.",
  // Names the setting as Settings names it, so it can be found and turned off.
  "expired.whyAsked": "We ask because \"Ask where food went\" is on in Settings.",
  // A row's date when its kind is unknown (typed by hand, or legacy).
  "expired.dated": "Dated {date}",
  // Only for a best-before date. Says what the user decides, never that the
  // food is fine: the app cannot see it.
  "expired.stillFine": "Keep · +1\u00a0week",
  "expired.thrownOut": "Threw it out",
  "expired.eaten": "Ate it",
  "expired.skip": "Skip",
  // Under a best-before row. EFSA's Safe2Eat food date labelling page: the
  // date is about quality, so check by look, smell OR taste (EFSA gives
  // alternatives, never "taste it" as a step). Says what Keep DOES, because
  // moving the date is a real edit to their fridge.
  "expired.bestBeforeHint":
    "Keep moves its date to {date}. A best-before date is about quality (EFSA): check the food by look, smell or taste.",
  // Under a use-by row, whose Keep is drawn disabled.
  "expired.useByNote": "Only a best-before date can be kept. A use-by date does not move.",
  // Under a row whose date is an estimate or of unknown kind.
  "expired.notFromPackNote":
    "Only a best-before date from the pack can be kept. You can set one when you edit the item in the Fridge.",
  "expired.skipNote": "Optional. Skip finishes the plan and leaves these items in the fridge as they are.",
  // Under a generated plan or Cook Now recipe: food past its date never
  // reaches the model (backend planned_food.stock_for_generation).
  "expired.leftOut_one": "1 item past its date was left out. You'll find it in the Fridge.",
  "expired.leftOut_other": "{count} items past their date were left out. You'll find them in the Fridge.",

  // ─── Fridge item screen ────────────────────────────────────────────────────
  "fridgeItem.addTitle": "Add ingredient",
  "fridgeItem.editTitle": "Edit ingredient",
  // Over the form when the item is one pack of a group of the same food.
  "fridgeItem.packOf": "{name} · batch {n} of {total}",
  "fridgeItem.back": "Back to the fridge",
  "fridgeItem.nameRequired": "Name is required",
  "fridgeItem.quantityPositive": "Enter a quantity greater than 0",
  "fridgeItem.namePlaceholder": "e.g. Chicken breast",
  "fridgeItem.quantity": "Quantity",
  "fridgeItem.unit": "Unit",
  "fridgeItem.pieceWeight": "1 pc ≈ {weight} g",
  "fridgeItem.pieceWeightLabel": "Weight of one piece in grams",
  "fridgeItem.pieceWeightRequired": "Enter how much one piece weighs, up to 5000 g",
  "fridgeItem.drained": "Counted without the liquid: an ordinary can of {total} g leaves {grams} g.",
  "fridgeItem.expiration": "Date",
  // The kind picker (docs/food-storage-design.md, manual add). "No" keeps a
  // scan's estimate while its date is untouched; see FridgeItemEditor.
  "fridgeItem.dateKind": "Date from the pack?",
  "fridgeItem.dateKindNone": "No",
  "fridgeItem.dateKindUseBy": "Yes, \"use by\"",
  "fridgeItem.dateKindBestBefore": "Yes, \"best before\"",
  // Under the date of an add once Use by or Best before is picked and the
  // field is empty: a picked pack kind takes the table's suggestion away.
  "fridgeItem.typePackDate": "Type the date printed on the pack.",
  "fridgeItem.opened": "Open pack",
  "fridgeItem.openedNote":
    "Food keeps for less time once it's open. If we know how long, we bring the date forward. Of several packs, one counts as opened.",
  "fridgeItem.closedNote": "The date stays as it is. Set it from the pack.",
  "fridgeItem.needToUse": "Need to use",
  "fridgeItem.needToUseNote": "When you make your next meal, it joins the ingredients to use up.",
  "fridgeItem.save": "Save",
  "fridgeItem.name": "Name",
  // A fridge item's unit, after its amount ("250 g", "6 pcs").
  "unit.g": "g",
  "unit.ml": "ml",
  "unit.ks": "pcs",
  "unit.pieces_one": "{count} pc",
  "unit.pieces_other": "{count} pcs",
  // A tinned food, in tins, wherever its amount stands. A label gives two
  // weights, so it says which one this is. Read with tn(key, count, { grams });
  // the fridge can hold half a tin (Czech `_many`).
  "tin.drained_one": "{count} can ({grams} g drained)",
  "tin.drained_other": "{count} cans ({grams} g drained)",
  "tin.whole_one": "{count} can ({grams} g)",
  "tin.whole_other": "{count} cans ({grams} g)",
  // Small amounts in a recipe, as a cook measures them.
  "spoon.table_one": "{count} tbsp ({grams} g)",
  "spoon.table_other": "{count} tbsp ({grams} g)",
  "spoon.tea_one": "{count} tsp ({grams} g)",
  "spoon.tea_other": "{count} tsp ({grams} g)",
  "spoon.halfTea": "half a tsp ({grams} g)",
  "spoon.handful": "a handful ({grams} g)",
  "spoon.cloves_one": "{count} clove ({grams} g)",
  "spoon.cloves_other": "{count} cloves ({grams} g)",
  // Not a whole number of tins.
  "tin.part": "{grams} g drained",

  // ─── Receipt scanner ──────────────────────────────────────────────────────
  "receipt.selectFile": "Select receipt image or PDF",
  "receipt.fromClipboard": "From the clipboard",
  "receipt.clipboardReading": "Reading the clipboard…",
  "receipt.clipboardEmpty": "There is no picture or text in the clipboard. Copy a screenshot or the text of an order first. For a PDF press Ctrl+V on a computer, or choose it as a file.",
  "receipt.clipboardFailed": "Couldn't read the clipboard. Allow pasting, or choose a file instead.",
  "receipt.openingCamera": "Opening camera…",
  "receipt.cameraPreview": "Camera preview",
  "receipt.waitingForCamera": "Waiting for the camera…",
  "receipt.capture": "Capture",
  "receipt.startingCamera": "Starting camera…",
  "receipt.reviewIntro": "Review the extracted items before adding to your fridge.",
  // The server computes the date (fridge.py _scanned_item): purchase date or
  // today + the FoodKeeper low end when the table has the food in days or
  // weeks and the model's guess is not far longer (fridge_dates.scan_date),
  // else + the model's shelf-life guess; an opened pack gets none.
  // No prompt reads a printed date.
  "receipt.expiresHintLabel": "About these dates",
  "receipt.expiresHint":
    "Dates are estimates, not read from the package. When Mealbot matches a food to USDA FoodKeeper (US) and the table gives a fridge time in days or weeks, the date is the short end of that time. Any other food, or a pack AI judges to keep far longer, such as a frozen one, gets an AI estimate. Both count from the receipt's date, or from today. An opened package is marked use soon, and gets a date only if the table has a time for it once opened. Correct a date if the package says otherwise.",
  "receipt.noItems": "No food items found in receipt.",
  "receipt.qty": "Qty",
  "receipt.expires": "Date",
  "receipt.useSoon": "use soon",
  "receipt.add": "Add to Fridge",
  "receipt.adding": "Adding...",
  "receipt.added": "Items added to fridge!",
  "receipt.resultNew": "New item",
  "receipt.resultTotal": "Fridge will hold {amount}",
  "receipt.itemRemove": "Remove item {n}",
  "receipt.groupReceipt_one": "Receipt · {count} item",
  "receipt.groupReceipt_other": "Receipt · {count} items",
  "receipt.groupFoodPhoto_one": "Food photo · {count} item",
  "receipt.groupFoodPhoto_other": "Food photo · {count} items",
  "receipt.itemName": "Item {n} name",
  "receipt.itemQty": "Item {n} quantity",
  "receipt.itemExpiration": "Item {n} date",
  "receipt.itemNeedToUse": "Item {n} need to use soon",
  "receipt.cameraDenied": "Camera permission denied. You can upload a photo instead.",
  "receipt.cameraNotFound": "No camera found. You can upload a photo instead.",
  "receipt.cameraFailed": "Couldn't open the camera. You can upload a photo instead.",
  "receipt.captureFailed": "Couldn't take the photo. Try uploading one instead.",
  "receipt.scanFailed": "Failed to scan receipt.",
  "receipt.mergeFailed": "Failed to merge items.",
  "receipt.cancel": "Cancel",
  "receipt.scanning": "Scanning receipt... This may take a few seconds.",
  "receipt.colIngredient": "Ingredient",
  "receipt.colNeedToUse": "Need to use?",
  "receipt.takePhoto": "Take photo",
  "receipt.heading": "Scan into fridge",
  "receipt.openedAsk": "Opened package ({amount}). How much is left?",
  "receipt.nameNew": "\"{name}\" is new to us. Is that the right name for it?",
  "receipt.nameChanged": "We read \"{read}\" and call it \"{name}\". Is that right?",
  "receipt.nameYes": "Yes",
  "receipt.nameNo": "No",
  "receipt.nameThanks": "Thank you.",
  "receipt.nameThanksNo": "Thank you. You can write the right name in the row.",
  "receipt.leftAlmostEmpty": "almost nothing",
  "receipt.itemLeft": "Item {n}: {amount} left",
  "receipt.rowNeedsQty": "Row {n} ({name}) needs a quantity greater than 0.",
  "receipt.unnamed": "unnamed",
  "receipt.sourceLabel": "What are you scanning?",
  "receipt.sourceReceipt": "Receipt",
  "receipt.sourceFoodPhoto": "Food",
  "receipt.foodPhotoHintLabel": "About food photos",
  "receipt.foodPhotoHint": "Take a photo of the food itself: a shelf, a shopping bag, or a single package. Amounts are estimates, so check them. For an opened package you will be asked how much is left, and it is marked use soon.",
  "receipt.selectFoodPhoto": "Select a photo of your food",
  "receipt.scanningFoodPhoto": "Looking at your photo... This may take a few seconds.",
  "receipt.noItemsFoodPhoto": "No food found in the photo.",
  "receipt.addAnother": "Add another photo or receipt",
  "receipt.alsoInOtherScan": "Also in another scan. Remove one if it's the same food.",
  "receipt.pastDate": "Past its date",
  "receipt.rateLimited": "Too many scans at once. Wait a minute and try again.",
  "receipt.mergeConnectionLost":
    "The connection dropped, so we can't tell whether the items were added. Check your fridge list before adding them again.",

  // ─── Start fresh (RestockDialog) ──────────────────────────────────────────
  "restock.title": "Start fresh",
  "restock.replaces_one": "Saving replaces your fridge list ({count} item) with what you scan now.",
  "restock.replaces_other": "Saving replaces your fridge list ({count} items) with what you scan now.",
  "restock.shared": "You share this fridge. The new list replaces it for everyone in your household.",
  "restock.save_one": "Replace the fridge with this {count} item",
  "restock.save_other": "Replace the fridge with these {count} items",
  "restock.changedMeanwhile": "Someone changed the fridge list while you were scanning. Saving now replaces their change too.",
  "restock.saving": "Saving…",
  "restock.saveFailed": "Saving failed. Your scanned items are still here, so you can try again.",
  "restock.emptyNow": "Empty the fridge",
  "restock.done_one": "Your fridge now has {count} item",
  "restock.done_other": "Your fridge now has {count} items",
  "restock.undo": "Undo",
  "restock.undoFailed": "Undo failed. Try again.",
  "restock.undoRefused": "The fridge changed after your save, so it can't be undone. Check the list in the Fridge section.",
  "restock.close": "Close",
  // The ask-once prompt (RestockPrompt); its Start button reuses fridge.startFresh.
  "restock.promptTitle": "Start fresh?",
  "restock.promptMessage_one":
    "Your fridge list hasn't changed in {count} day. Start fresh from photos of your food and your recent receipts?",
  "restock.promptMessage_other":
    "Your fridge list hasn't changed in {count} days. Start fresh from photos of your food and your recent receipts?",
  "restock.notNow": "Not now",

  // ─── Plan catalog ─────────────────────────────────────────────────────────
  "plans.title": "My Plans",
  // The status enum, mirrored from the backend's PlanStatus. Same rule as
  // mealType/diet/allergen — a value with no key renders raw.
  "planStatus.draft": "draft",
  "planStatus.planned": "planned",
  "planStatus.active": "active",
  "planStatus.cooked": "cooked",
  "planStatus.finished": "finished",
  "plans.loading": "Loading plans...",
  "plans.empty": "No plans yet. Make your first one under New.",
  "plans.opening": "Loading...",
  "plans.delete": "Delete",
  "plans.deleting": "Deleting…",
  "plans.repeat": "Repeat",
  "plans.finish": "Finish",
  "plans.repeating": "Copying…",
  "plans.repeatFailed": "Couldn't repeat that plan. Please try again.",
  "plans.deleteTitle": "Delete this plan?",
  "plans.deleteBody": "This will permanently delete the plan for {range} ({size}). This cannot be undone.",
  "plans.deleteBodyUndated": "This will permanently delete the plan made {date} ({size}). This cannot be undone.",
  // Appended to deleteBody in a shared household (PlanCatalog).
  "plans.deleteShared": "The plan disappears for everyone in your household.",
  "plans.deleteSharedDraft": "If someone else in your household has this draft too, it disappears for them as well.",
  "plans.openFailed": "Couldn't open that plan. Please try again.",
  "plans.deleteFailed": "Failed to delete plan.",
  "plans.dateFailed": "Couldn't update that plan's date. Please try again.",
  "plans.move": "Move to this date",
  "plans.clearDate": "Remove the date",
  "plans.loadFailed": "Couldn't load your plans.",
  "plans.retry": "Try again",
  "plans.inProgress": "In progress",
  "plans.upcoming": "Planned",
  // Its last day has passed and nobody finished it. Also the calendar's tag.
  "plans.ended": "Ended",
  "plans.drafts": "Drafts",
  "plans.finished": "Finished",
  // A draft card's meta line, before its length: "Draft · 7 days".
  "plans.draft": "Draft",
  "plans.cardFrom": "From {date}",
  "plans.cardMade": "Made {date}",
  "plans.range": "{from} to {to}",
  "plans.days_one": "{count} day",
  "plans.days_other": "{count} days",
  "plans.meals_one": "{count} meal",
  "plans.meals_other": "{count} meals",
  "plans.people_one": "{count} person",
  "plans.people_other": "{count} people",
  "plans.cooked": "{cooked} of {total} cooked",
  "plans.menu": "Options for {title}",

  // ─── Plan calendar ────────────────────────────────────────────────────────
  "calendar.previousMonth": "Previous month",
  "calendar.nextMonth": "Next month",
  "calendar.today": "Today",
  "calendar.legend": "Meal status",
  "calendar.start": "Start",
  "calendar.reschedulePlan": "Start of plan {id}",
  "calendar.plan": "Plan",
  // A meal's status on its chip (desktop legend) and its row (phone). A
  // planned meal's row carries no word, so the exceptions stand out.
  "calendar.mealCooked": "Cooked",
  "calendar.mealPlanned": "Planned",
  "calendar.mealDraft": "Draft to approve",
  "calendar.mealDraftShort": "Draft",
  // A meal of a finished plan that was never cooked: it can't be any more.
  "calendar.mealNotCooked": "Not cooked",
  "calendar.fromLeftovers": "From leftovers",
  // A chip's or row's name, which says what its colour and dashes cannot.
  "calendar.mealLabel": "{date}, {type}, {status}: {name}",
  "calendar.emptyMonth": "No scheduled plans in {month}. Give a plan a start date to see it here.",
  "calendar.loading": "Loading…",
  "calendar.scheduled": "Scheduled plans",
  "calendar.openPlan": "Open",
  "calendar.openingPlan": "Opening…",
  "calendar.rescheduleFailed": "Couldn't reschedule that plan. Please try again.",

  // ─── Navigation (screens) ─────────────────────────────────────────────────
  "nav.main": "Main navigation",
  "nav.today": "Today",
  "nav.plans": "Plans",
  "nav.new": "New",
  "nav.newMeal": "New meal",
  "nav.fridge": "Fridge",
  "nav.shopping": "Shopping",
  "nav.shoppingCount": "Shopping · {count}",
  "nav.panel": "Fridge and shopping",
  "nav.skipToScreen": "Skip to main content",
  "nav.skipToPanel": "Skip to fridge and shopping",
  "nav.planSections": "Plan sections",
  "nav.mealPlans": "Meal plans",
  "nav.allPlans": "All plans",
  "nav.planInProgress": "In progress · {cooked} of {total} cooked",
  "nav.planEnded": "Ended · {cooked} of {total} cooked",
  "nav.planFinished": "Finished",
  "nav.calendar": "Calendar",
  "nav.cookbook": "Cookbook",
  "nav.account": "Account and settings",
  "nav.todayEmpty": "No plan is open. Open one of your plans, or make a new one.",
  "nav.todayFirst": "You have no meal plan yet. Make your first one and today's meals will show here.",
  "install.text": "Put Mealbot on your home screen and open your plan with one tap.",
  "install.add": "Add to home screen",
  "install.later": "Not now",
  "today.ended": "Your plan for {range} has ended. {cooked} of {total} cooked.",
  "today.endedFood": "Food leaves your fridge list only when you mark a meal as cooked. Mark the ones you did cook first, so your next plan doesn't count on their food.",
  "today.notStarted": "Your plan for {range} hasn't started yet.",
  "today.planNext": "Plan the next one",
  "today.openPlan": "Open the plan",
  "today.planFrom": "Plan from {date}",
  "today.dayOf": "Day {n} of {total}",
  "today.prevDay": "Previous day",
  "today.nextDay": "Next day",
  "today.menu": "Plan actions",
  "today.back": "Back to the day",
  "today.mealsLabel": "Meals of the day",
  "draft.madeFor": "Diets and allergies: {list}",
  "draft.madeForNone": "No diets or allergies are set.",
  "draft.toApprove": "Draft to approve",
  "draft.days_one": "{count} day",
  "draft.days_other": "{count} days",
  "draft.meals_one": "{count} meal",
  "draft.meals_other": "{count} meals",
  "draft.from": "From {date}",
  "draft.title": "Draft plan",
  "draft.againHint": "Don't like a meal? Tap the arrow beside it and get another one.",
  "draft.again": "Another meal instead of: {meal}",
  "draft.making": "Making another meal…",
  "draft.made": "\"{new}\" replaces \"{old}\".",
  "draft.againFailed": "Another meal could not be made. Check your connection and try again.",
  "draft.wishTitle": "We haven't got it right yet",
  "draft.wishMessage":
    "We'll make another meal in place of \"{name}\". It helps to know what you feel like, or what's wrong with this one.",
  "draft.wishConfirm": "Make another meal",
  "draft.gridLabel": "The draft by day",
  "draft.dayColumn": "Day",
  "draft.mealN": "Meal {n}",
  "draft.back": "Back to the draft",
  "draft.editing": "Editing",
  "draft.openEditing": "Open {meal}",
  // Only a draft open with nothing to buy: otherwise Shopping shows the
  // household's list, which has its own empty line.

  // ─── Cookbook ─────────────────────────────────────────────────────────────
  "cookbook.title": "Cookbook",
  "cookbook.loading": "Loading…",
  "cookbook.search": "Search recipes",
  // The phone's back bar over a saved recipe.
  "cookbook.back": "Back to the cookbook",
  "cookbook.loadFailed": "Failed to load cookbook.",
  "cookbook.showMore": "Show more recipes",
  "cookbook.moreFailed": "Couldn't load more recipes. Try again.",
  "cookbook.noMatches": "No recipes match your search.",
  "cookbook.empty": "Your cookbook is empty.",
  "cookbook.inPlans": "Mealbot puts these into your plans now and then, once you haven't had them for a while.",
  "cookbook.emptyHint": "Tap the heart on a recipe and you'll find it here.",
  // Over a saved recipe, with the foods it was found in listed under it.
  "cookbook.allergens": "Watch out, someone in your household avoids this: {allergens}.",
  "cookbook.ingredients": "Ingredients",
  "cookbook.servings": "Servings",
  "cookbook.fewerServings": "Fewer servings",
  "cookbook.moreServings": "More servings",
  "cookbook.steps": "Steps",
  "cookbook.removeTitle": "Remove from cookbook?",
  // Shared ConfirmDialog defaults. Every caller passes confirmLabel and
  // loadingLabel; NOBODY passes cancelLabel, so its default is what always
  // renders — which is how "Cancel" stayed English behind eight call sites.
  "confirm.cancel": "Cancel",
  "confirm.delete": "Delete",
  "confirm.deleting": "Deleting…",
  "cookbook.removeBody":
    "Remove \"{name}\" from your cookbook? A recipe from a meal plan can be added again from that plan. A Cook Now recipe can't be brought back.",
  "cookbook.remove": "Remove",
  "cookbook.removing": "Removing…",
  "cookbook.removeFromCookbook": "Remove from cookbook",
  "cookbook.removeFailed": "Couldn't remove the recipe. Try again.",
  "cookbook.copy": "Copy",
  "cookbook.copied": "Copied ✓",
  "cookbook.copyFailed": "Could not copy",
  "cookbook.copyLabel": "Copy recipe as text",
  "cookbook.removeNamed": "Remove {name} from cookbook",
  "cookbook.removeLabel": "Remove from cookbook",
  "cookbook.addLabel": "Add to cookbook",

  // ─── Planner heading ──────────────────────────────────────────────────────
  // Missed in the slice that translated the rest of this component: the
  // checker compares against `en`, so a literal with no key is invisible to
  // it. See test/i18nAssertions.ts.
  "planner.heading": "New meal plan",

  // ─── Planner: an edit that brought a declared allergen back ───────────────
  "planner.editAllergenHeadline": "Heads up: this recipe contains {allergens}.",
  "planner.editAllergenPlan": "This plan should avoid that.",
  "planner.editAllergenSaved": "It's your recipe, so we saved your change, but we wanted you to know.",
  "planner.editAllergenInStep": "In a step: {text}",
  "planner.notForTheChild": "Not for the youngest child who eats this:",
  "planner.editAllergenDismiss": "Dismiss warning",

  // ─── Planner: an edit the allergen check could not run on ─────────────────
  // AllergenEditWarning, `unchecked`. The body is for shared households only.
  "planner.editUncheckedHeadline": "This edit was not checked for allergies.",
  "planner.editUncheckedBody":
    "Somebody this plan is for has diets or allergies we can't use right now, or they were deleted. We may not have compared your edit with everything they must avoid. We saved your change.",
  "planner.editUncheckedAlso":
    "We may not have checked it for everybody: some diets or allergies can't be used right now, or were deleted.",

  // ─── The crash screen (ErrorBoundary) ─────────────────────────────────────
  "crash.title": "Something went wrong",
  "crash.body":
    "The app stopped on this screen. What you saved is still there. Please reload the page, and if it happens again, write to us at info@trymealbot.com.",
  "crash.reload": "Reload",

  // ─── The same two notices on an edited Cook Now recipe ────────────────────
  "cookNow.editAllergenRecipe": "This recipe was meant to avoid that.",
  "cookNow.editUncheckedBody":
    "The check didn't go through, so look over the ingredients and steps yourself. Your change is in the recipe.",

  // ─── Feedback modal ───────────────────────────────────────────────────────
  "feedback.title": "Send feedback",
  "feedback.intro": "Found a bug or have an idea? Tell us. It really helps us improve Mealbot.",
  "feedback.type": "Type",
  "feedback.details": "Details",
  "feedback.detailsPlaceholder":
    "What happened, or what would you like to see? The more detail, the better.",
  "feedback.cancel": "Cancel",
  "feedback.send": "Send",
  "feedback.sending": "Sending…",
  "feedback.tooShort": "Please add a bit more detail.",
  "feedback.failed": "Could not send your feedback.",
  "feedback.attachScreenshot": "📎 Attach screenshot",
  "feedback.pasteHint": "You can also paste an image (Ctrl/Cmd+V) into this box.",
  "feedback.removeScreenshot": "Remove",
  "feedback.screenshotAlt": "Attached screenshot preview",
  "feedback.screenshotUnsupportedType": "Please attach a PNG or JPEG image.",
  "feedback.screenshotTooLarge": "That image is too large (max 3 MB). Try a smaller screenshot.",
  "feedback.screenshotEmpty": "That image file is empty. Try attaching it again.",
  "feedback.screenshotReadFailed": "Could not read that image. Try attaching it again.",
  "feedback.thanksTitle": "Thanks, we got it. 🙏",
  "feedback.thanksBody": "Your report is on its way to the team. We read every one.",
  "feedback.done": "Done",
  // A consent (GDPR Art. 9(2)(a) for the allergy somebody mentions): the box starts empty, and a
  // report without it never reaches Claude (feedback_ticket.py). Same as privacy.html, "Support".
  "feedback.aiConsent":
    "Claude, an AI assistant from Anthropic, may read the reports I send here and help fix the problems, and Anthropic may train its AI on them. That includes anything I write about my health, such as an allergy.",
  "feedback.aiConsentNote":
    "Your choice, and you can change it here any time. We get your report without it too, only Claude does not. Claude never gets the picture. More in our {privacy}.",
  "feedback.aiConsentNote.privacyLink": "Privacy Policy",
  "feedback.bubbleLabel": "Report a problem or an idea",
  "feedback.pickHint": "Click the thing you want to report, or drag over an area.",
  "feedback.pickHintTouch": "Tap the thing you want to report.",
  "feedback.pickSkip": "Report without pointing",
  "feedback.pickCancel": "Cancel",
  "feedback.aboutElement": "About: \"{label}\"",
  "feedback.aboutArea": "About: the area you marked",
  "feedback.aboutSomething": "About: the spot you pointed at",
  "feedback.repick": "Point again",
  "feedback.addPicture": "📷 Add a picture of this screen",
  "feedback.pictureBusy": "Taking the picture",
  "feedback.pictureLarger": "Show the picture larger",
  "feedback.pictureSmaller": "Show the picture smaller",
  "feedback.pictureFailed": "Could not take the picture. You can paste or attach one instead.",
  "feedback.pictureNotice": "Check the picture before you send: it shows your screen as it was, which can include your diet and allergy settings.",
  // Mirrors the FeedbackKind union; kindParity in i18n.test.ts pins the two.
  "feedbackKind.bug": "🐞 Something's broken",
  "feedbackKind.feature": "💡 Idea / feature request",
  "feedbackKind.other": "💬 Something else",

  // ─── Plurals ──────────────────────────────────────────────────────────────
  // ─── Paywall modal ────────────────────────────────────────────────────────
  "billing.paywall.title": "Subscription required",
  // While the trial is still ahead.
  "billing.paywall.titleTrial": "Your first 10 days are free",
  "billing.paywall.body":
    "Generating meal plans and recipes needs an active subscription. Start a " +
    "10-day free trial: no charge until it ends, cancel anytime.",
  // Without a card (the server's trial_without_card): starts here and ends by itself.
  "billing.paywall.titleFreeTrial": "10 days free, no card needed",
  "billing.paywall.bodyFreeTrial":
    "You pay nothing now, and we don't ask for a card. After 10 days the trial ends by itself. If you want to go on, a subscription is €4.99 a month or €35.88 a year.",
  "billing.paywall.titleStarted": "Your free trial has started",
  "billing.paywall.bodyStarted":
    "It lasts 10 days and then ends by itself, and nothing is charged. We send you one email about it before it ends.",
  "billing.paywall.go": "Continue",
  "billing.paywall.titleFollow": "Keep Mealbot after the trial",
  "billing.paywall.bodyFollow":
    "Your free trial runs until {date}. You can subscribe now and lose none of it: the checkout page shows the day of the first payment.",
  // For an account that has had its one trial (Gate A): its Checkout has none.
  "billing.paywall.bodyNoTrial":
    "Generating meal plans and recipes needs an active subscription. There is no free trial left for this account, so the checkout page shows the full price before you pay.",
  // Stripe has stopped retrying the card; the title is the Settings row's line.
  "billing.paywall.bodyUnpaid":
    "New plans and recipes are paused because your last payment did not go through. On Stripe's secure page you can update your card and pay the open invoice. Everything you have saved stays.",
  // Checkout found a running subscription this page did not know of.
  "billing.paywall.titleSubscribed": "You already have a subscription",
  "billing.paywall.titleCovered": "You already have access",
  "billing.paywall.bodySubscribed":
    "We did not start another one. You manage your subscription, invoices and payment card on Stripe's secure page.",
  "billing.paywall.bodyApple":
    "We did not start another one. Yours is from the App Store, so you manage it in your Apple account.",
  "billing.paywall.bodyAppleFailed":
    "New plans and recipes are paused because Apple could not take the payment for your subscription. Update your payment method in your Apple account. Everything you have saved stays.",
  "billing.paywall.bodyGoogle":
    "We did not start another one. Yours is from Google Play, and you manage it there.",
  "billing.paywall.bodyGoogleFailed":
    "New plans and recipes are paused because Google could not take the payment for your subscription. You can fix the payment in Google Play. Everything you have saved stays.",
  // No amounts on purpose: the cap is a server setting (usage_budget.py).
  "billing.paywall.allowanceHintLabel": "About the AI allowance",
  "billing.paywall.allowanceHint":
    "Your household shares one AI allowance for the whole trial, then one per calendar month. If it runs out, new plans, recipes and scans pause until the next one.",
  // What the server asks a subscription for (require_active_subscription), and
  // nothing else: the fridge, cooking and the shopping list work without one.
  "billing.paywall.perks": "Your subscription covers:",
  "billing.paywall.perksTrial": "The trial covers everything:",
  "billing.paywall.perk.plan": "Meal plans for several days, with a shopping list",
  "billing.paywall.perk.recipe": "A recipe for right now from what you have at home",
  "billing.paywall.perk.scan": "Scanning receipts and photos of your groceries into the fridge",
  "billing.paywall.perk.repeat": "Repeating finished meal plans",
  // The number is MAX_MEMBERS (backend services/household.py).
  "billing.paywall.perk.household": "Everyone in your household, up to 6 accounts",
  "billing.paywall.planGroup": "Billing plan",
  "billing.paywall.monthly": "Monthly",
  // The prices are keys, not literals, because the DECIMAL SEPARATOR is part
  // of the translation: Czech writes 4,99 € (comma, symbol after the number
  // with a space), and a hardcoded "€4.99" reads as broken to a Czech eye.
  // These are sticker figures for the toggle — Stripe's hosted checkout shows
  // the authoritative amount — so they are copy, not arithmetic.
  "billing.paywall.monthlyPrice": "€4.99",
  "billing.paywall.monthlySub": "per month",
  "billing.paywall.annual": "Annual",
  "billing.paywall.annualPrice": "€2.99",
  "billing.paywall.annualSub": "per month, billed €35.88/yr",
  "billing.paywall.annualBadge": "Save 40%",
  "billing.paywall.later": "Maybe later",
  "billing.paywall.start": "Start free trial",
  "billing.paywall.subscribe": "Subscribe",
  "billing.paywall.starting": "Starting…",
  "billing.paywall.trialHintLabel": "About the free trial",
  "billing.paywall.trialHint":
    "One free trial per account, household and payment card. If you or someone in your household has had one, the checkout page shows the full price before you pay. If your card was used for a trial on another account, no trial starts and nothing is charged.",
  "billing.paywall.freeTrialHint":
    "One free trial per account and household. If you or someone in your household has had one, you can subscribe right away.",
  // Its own sentence, but it REUSES `auth.acceptTerms.{terms,privacy}Link` for
  // the two labels. The warning recorded on those keys — that their Czech
  // values are inflected to fit their carrier and so are not general-purpose —
  // still stands; they are safe here specifically because this carrier governs
  // the SAME case. Both are "souhlasit s" + instrumental ("Souhlasím s
  // Podmínkami služby" / "Předplatným souhlasíte s Podmínkami služby"), so one
  // pair of labels is correct in both. A carrier taking a different case (e.g.
  // "přečtěte si Podmínky služby", accusative) would need its own labels.
  "billing.paywall.legal": "By subscribing you agree to our {terms} and {privacy}.",
  "billing.paywall.legalTrial": "The trial is covered by our {terms} and {privacy}.",

  // ─── The subscription in our phone apps (AppStorePaywall) ─────────────────
  // Sold by the store at the store's prices. No word here may send anybody to pay on the
  // web (App Review Guidelines 3.1.1 and 3.1.3): where a web subscription is
  // managed is said, and nothing more.
  "billing.app.title": "Mealbot subscription",
  // What works without paying has to be said here: Google Play's rule on subscriptions.
  "billing.app.body":
    "Mealbot plans your meals, writes recipes from what you have at home, and reads your fridge and receipts from photos. The fridge, the shopping list and the plans and recipes you have saved work without a subscription too. One subscription covers the app and the website.",
  "billing.app.perYear": "per year",
  "billing.app.apple.renewal":
    "You pay through your Apple account. The subscription renews by itself for another month or year until you cancel it there.",
  "billing.app.google.renewal":
    "You pay through your Google account. The subscription renews by itself for another month or year until you cancel it in Google Play.",
  "billing.app.allowance":
    "Your household shares one AI allowance per calendar month. If it runs out, new plans, recipes and scans pause until the next month.",
  "billing.app.restore": "Restore purchases",
  "billing.app.unavailable": "The subscription can't be bought in the app right now.",
  "billing.app.apple.nothingFound": "We found no active Mealbot subscription on your Apple account.",
  "billing.app.google.nothingFound": "We found no active Mealbot subscription on your Google account.",
  "billing.app.apple.purchaseFailed": "Apple did not complete the purchase. Please try again.",
  "billing.app.google.purchaseFailed": "Google Play did not complete the purchase. Please try again.",
  "billing.app.apple.storeUnreachable": "We couldn't reach the App Store. Please try again.",
  "billing.app.google.storeUnreachable": "We couldn't reach Google Play. Please try again.",
  // Only when the server gave no reason of its own.
  "billing.app.notSettled": "We couldn't put the purchase on your account just now. Please try again in a moment.",
  "billing.app.apple.unsettledBody": "Apple has your purchase, but it is not on your Mealbot account yet. You won't lose it.",
  // Google gives the money back when our server does not confirm a purchase in three days.
  "billing.app.google.unsettledBody":
    "Google has your purchase, but it is not on your Mealbot account yet. If it doesn't get there within three days, Google refunds you.",
  // Ask to Buy in a family, or a bank that wants the payment confirmed.
  "billing.app.waitingTitle": "Waiting for approval",
  "billing.app.waitingBody":
    "Somebody still has to approve the purchase, or your bank wants it confirmed. The subscription then starts by itself, so you can close this window.",
  // The body is the server's sentence: the other account loses access.
  "billing.app.moveTitle": "Move the subscription to this account?",
  "billing.app.move": "Move it here",
  "billing.app.activeTitle": "Your subscription is active",
  "billing.app.webManaged":
    "You subscribed on the Mealbot website. You manage the subscription, invoices and payment card there.",
  "billing.app.webFailed": "⚠️ The payment for your subscription from the Mealbot website did not go through.",
  "billing.app.compedBilled":
    "⚠️ Your access is free, but your subscription from the Mealbot website is still running and will be charged. You can cancel it there.",

  // ─── Subscription banner ──────────────────────────────────────────────────
  // A WHOLE sentence per state rather than a message plus a shared
  // "— renews {date}" suffix. Czech cannot take that suffix: "obnovuje se"
  // and "končí" govern the date differently, and the emoji-led opening
  // inflects with them. The English original concatenated, which is why the
  // dated and undated forms are separate keys here rather than one with an
  // optional hole.
  "billing.banner.trial": "🎉 Free trial.",
  "billing.banner.trialRenews": "🎉 Free trial, renews {date}.",
  "billing.banner.trialHintLabel": "About the first payment",
  "billing.banner.trialHint":
    "When the trial ends you're charged for your plan, a whole year at once on annual. Cancel under Manage before then to pay nothing.",
  // A trial without a card, or a cancelled one: nobody has to do anything.
  "billing.banner.trialRunsOut": "Your free trial ends by itself, and nothing is charged.",
  "billing.banner.trialRunsOutOn": "Your free trial runs until {date} and then ends by itself. Nothing is charged.",
  "billing.banner.active": "✓ Subscribed.",
  "billing.banner.activeRenews": "✓ Subscribed · renews {date}.",
  // Two members with access of their own: under or after that state's sentence.
  "billing.household.both":
    "One subscription covers the whole household, and {email} has access too. If you both pay, one of you can cancel.",
  "billing.banner.failedCovered":
    "⚠️ Payment failed. You keep your access through {email}, so you can update your card or cancel.",
  "billing.banner.canceled": "🚫 Subscription canceled.",
  "billing.banner.canceledEnds": "🚫 Subscription canceled, ends {date}.",
  "billing.banner.pastDue": "⚠️ Payment failed. Update your card to keep access.",
  // Stripe has given up on the card: nothing renews until the invoice is paid.
  "billing.banner.unpaid":
    "⚠️ Payment failed, so new plans and recipes are paused. Update your card and pay the open invoice.",
  "billing.banner.subscribe": "Subscribe to keep generating meal plans & recipes.",
  // Nobody who never had the trial is "keeping" anything yet.
  "billing.banner.tryFree": "Your first 10 days are free, and you can cancel any time.",
  "billing.banner.tryFreeNoCard": "Your first 10 days are free, no card needed.",
  // The server cancelled this trial, uncharged: the card had one on another account.
  "billing.banner.trialRefused":
    "This card has already been used for a free trial, so no new trial started and nothing was charged. You can subscribe now, without a trial.",
  // Free access was granted, but a subscription of theirs still bills.
  "billing.banner.compedBilled":
    "⚠️ Your access is free, but your subscription is still running and will be charged. You can cancel it on Stripe's page.",
  "billing.banner.manage": "Manage",
  "billing.banner.updatePayment": "Update payment",
  "billing.banner.subscribeAction": "Subscribe",

  // Read with tn("time.minutes", n). English has two categories; Czech has four
  // (Intl.PluralRules picks). Present here from the start so the mechanism has
  // a real user of it rather than being proven only by a test fixture.
  "time.minutes_one": "{count} minute",
  "time.minutes_other": "{count} minutes",
  // Over the cookbook. Counts the recipes the search matches.
  "cookbook.count_one": "{count} saved recipe",
  "cookbook.count_other": "{count} saved recipes",

  // ─── Persistent legal footer (AppFooter) ──────────────────────────────────
  // Separate keys from `auth.acceptTerms.*Link`, not a reuse: those are
  // inflected to sit inside a Czech sentence ("Podmínkami služby"), which reads
  // as a grammatical error standing alone. These are the nominative forms, and
  // match the wording the marketing landing's own footer already uses.
  "footer.privacy": "Privacy Policy",
  "footer.terms": "Terms of Service",
} as const;
