# Mealbot in the App Store and Google Play: plan

Status: researched 2026-12-17, not built. The only native code is the Apple Health spike in
`mobile/` (#733). It ran on the owner's iPhone on 2026-12-18 and answered its question (ledger
T42, see "Spike result" below). The owner decides on the build after reading this (ledger Q83).

Store rules move fast: Apple replaced its EU terms on 1 Oct 2026 and Google its fees on 30 Jun
2026. Every rule below names its source; re-read the source before building on it. "Unconfirmed"
marks what no official page was found to state.

## Why an app at all

Three things a store app can do that the website cannot:

- write a cooked meal to Apple Health and Android's Health Connect (the spike does the iPhone half);
- a cooking timer that rings on a locked phone. For the web this was researched and parked on
  2026-07-27 (ROADMAP, inline step timers): the web has no reliable route;
- the native camera for the fridge and receipt scans. The web file picker should already work in
  the shell; the native one is smoother.

These are also what Apple's review needs to see (4.2 below).

## Store rules that shape the plan

### Apple: a website in a frame is turned down (4.2)

- Guideline 4.2 asks for "features, content, and UI that elevate it beyond a repackaged website",
  and Apple lists web clippings among the most common rejections.
  https://developer.apple.com/app-store/review/guidelines/ and
  https://developer.apple.com/distribute/app-review/
- Loading the live site (`server.url`) is not banned as such: section 3.3.1(B) of the Developer
  Program License Agreement allows downloaded interpreted code that does not change the app's
  primary purpose.
  https://developer.apple.com/support/terms/apple-developer-program-license-agreement/
- Apple publishes no threshold. A Capacitor app with location, a Swift plugin, the share sheet and
  the clipboard was turned down twice under 4.2 in January 2026
  (https://developer.apple.com/forums/thread/812889). Native features help; the main flows also
  have to feel like an app.

### Apple: the subscription must be buyable inside the app

- 3.1.3(b) Multiplatform Services: a subscription bought on the web may be used in the app
  "provided those items are also available as in-app purchases within the app". The reader-app
  exception, 3.1.3(a), covers only magazines, newspapers, books, audio, music and video.
- EU since 1 Oct 2026, read verbatim on 2026-12-17: apps under 3.1.3(b) "must offer Apple In-App
  Purchase and/or alternative payment processing within the app".
  https://developer.apple.com/support/apps-using-alternative-payment-providers-in-the-eu/
  A link out to the website alone is therefore not enough, and an app with no way to pay conflicts
  with 3.1.3(b).
- Commission, same page:

  | route | standard | Small Business Program, or a subscription after its first year |
  |---|---|---|
  | Apple In-App Purchase | 26% | 15% |
  | Stripe inside the app ("alternative payment processing") | 20% | 10% |

- Stripe inside the app also brings an entitlement, Apple's disclosure sheet before every payment,
  a monthly sales report to Apple within 15 days of month end, VAT collected by us, the choice kept
  for 12 months, and In-App Purchase shown at least as prominently if it is offered too.
- Small Business Program: 15% below 1M USD of proceeds a year.
  https://developer.apple.com/app-store/small-business-program/

### Apple: accounts, health data, enrolment

- Account deletion must be reachable inside the app (5.1.1(v)); a direct link to a web deletion
  page is accepted. The web app already deletes accounts (`/auth/delete-account`), so the shell
  inherits it. https://developer.apple.com/support/offering-account-deletion-in-your-app/
- Email and password only, so Sign in with Apple is not required (4.8).
- Health data (5.1.3, and 3.3.3(H) of the agreement): no advertising or marketing use, the privacy
  policy says which health data the app writes, nothing stored in iCloud. The spike only writes.
  https://developer.apple.com/documentation/healthkit/protecting-user-privacy
- 99 USD a year. A sole trader enrols as an individual, with the personal name shown as the seller.
  https://developer.apple.com/help/account/membership/program-enrollment/
- EU trader status (Digital Services Act): the seller's address, phone and email are shown on the
  EU product page, and an app without trader status is removed from the EU store. Apple accepts a
  P.O. box with proof.
  https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/
- A free Personal Team can use HealthKit: Xcode made a development profile with the HealthKit
  capability for one, and the spike wrote to Health with it (T42, 2026-12-18). A free profile
  lasts 7 days, after which the app only opens again once it is run from Xcode.
- Review time, per Apple: half of submissions in under 24 hours, 90% in under 48.

### Google Play

- 25 USD once. https://support.google.com/googleplay/android-developer/answer/6112435
- A new personal account must run a closed test with at least 12 testers opted in for 14 days in a
  row before it may publish.
  https://support.google.com/googleplay/android-developer/answer/14151465
- Trader status by 1 Feb 2027; on a personal account the phone and address are public from 1 Mar
  2027. https://support.google.com/googleplay/android-developer/answer/17594752
- Subscriptions need Google Play Billing unless a program allows otherwise: 10% plus a 5% billing
  fee since 30 Jun 2026 (https://support.google.com/googleplay/android-developer/answer/16954621).
  In the EEA the billing choice program lets Stripe sit next to Play Billing at 10%
  (https://support.google.com/googleplay/android-developer/answer/17161464). Google's own pages
  disagree on some figures: read them in Play Console before deciding.
- Health Connect: the `WRITE_NUTRITION` permission, a privacy rationale screen, and the Health apps
  declaration in Play Console, reviewed again per version.
  https://developer.android.com/health-and-fitness/guides/health-connect/publish/declare-access
- A webview app is fine when the site is the developer's own.
  https://support.google.com/googleplay/android-developer/answer/9899034

### No ready-made health plugin fits

Checked on npm 2026-12-17: no Capacitor plugin writes a whole meal (energy, protein, fat,
carbohydrate) on both platforms. `@capgo/capacitor-health` 9.0.1 writes energy and protein only,
and on iOS as loose samples rather than one food entry. Keep the spike's own Swift plugin and add a
Kotlin half that writes a Health Connect `NutritionRecord`.

### Timers on a locked phone

- Android 14 and later: exact alarms need the user to grant `SCHEDULE_EXACT_ALARM`. Play allows
  `USE_EXACT_ALARM` only for alarm and timer apps, which a meal planner is not. So ask at run time
  and fall back to an inexact notification, which Doze can delay by minutes.
  https://developer.android.com/about/versions/14/changes/schedule-exact-alarms and
  https://support.google.com/googleplay/android-developer/answer/13161072
- iOS: a scheduled local notification shows on a locked phone; whether its sound plays through the
  silent switch is unconfirmed. AlarmKit (iOS 26) rings through silent mode but needs a native
  extension, and no Capacitor plugin wraps it. Start with notifications.

## Already clear: the shell keeps loading the live site

A bundled web build would run at `capacitor://localhost` and call `trymealbot.com` cross-site.
Sign-in is cookie based with `SameSite=Lax` (`cookie_samesite` in `backend/app/core/config.py`), so
those cookies would not be sent and the whole cookie and CSRF layer would need a second mode. The
live site keeps one codebase, every merge reaches the app at once (merging is the deploy), and the
agreement allows it (3.3.1(B) above). What it needs is a bundled screen for when the site cannot
load, because review may test without a network.

## Spike result (T42, 2026-12-18)

Yes. A meal marked cooked in Mealbot arrives in Apple Health on a real iPhone.

- Setup: an iPhone 17 Pro on iOS 27.2.1, Xcode 27.3, signed with a free Personal Team, the shell
  loading the live site.
- Cook on a meal whose chip read ≈ 480 kcal called `MealHealth.saveMeal`. iOS asked for write
  access, the plugin returned `{"saved":true}`, and the meal showed in the Health app under
  Dietary Energy.
- With "Show nutrition" off, Cook writes nothing and says nothing, because the page has no figure
  to send. The first try on the phone failed that way. In a real app the write should not depend
  on that setting.
- The site's tab bar ran under the home indicator in the shell, because the site has no
  `viewport-fit=cover`. The shell now stops its web view above the indicator (#771). A real app
  should fix it in the site instead.

## Decisions for the owner

1. Go or no go. T42 is done, see "Spike result" above.
2. Payment on iPhone.
   - A (recommended): Apple In-App Purchase at 15% through the Small Business Program. Apple
     collects the VAT (unconfirmed for every sales country; check before relying on it) and
     handles refunds; our work is server side, App Store Server Notifications
     into the paygate, so a store subscription unlocks the same account as a Stripe one.
   - B: Stripe inside the app, EU only, at 10%. Five points cheaper, but it brings the disclosure
     sheet, the monthly reports to Apple, the 12-month lock, and still a third route for any
     country outside the EU.
   - Price in the app: the same 4.99 EUR (we keep less) or higher in the app.
3. Payment on Android: Play Billing (10% plus 5%), or the billing choice program to keep Stripe at
   10%. Recommended: Play Billing, for the same reason as A.
4. Seller details: both stores show the seller's address and phone on their EU pages. Use the
   registered business address, a P.O. box (Apple accepts one with proof), or a virtual office.
5. Twelve testers for the 14-day Play closed test: who.

## Build order after a go (one PR each)

1. Store subscriptions in the paygate as a second source of entitlement, Apple first. Until this
   lands, the shell must not show the Stripe paywall, or review fails on 3.1.1. The step 2 PR
   enforces that with a test (inside the shell the Stripe paywall is not rendered), not prose.
2. iPhone shell ready for the store: icon and splash from the brand, offline screen, the Health
   write from the spike, privacy policy naming Apple Health and Apple as seller of in-app
   subscriptions.
3. Cooking-timer notifications, iPhone and Android.
4. Native camera for the scans, if the web file picker falls short in the shell.
5. Android: shell, Health Connect in Kotlin, Play Billing.
6. Store listings and screenshots (made-up test accounts only), then submission.

Running cost: 99 USD a year for Apple, 25 USD once for Google, the store's cut of every
subscription bought in the app, and the fee for a P.O. box or virtual office if decision 4 picks
one.
