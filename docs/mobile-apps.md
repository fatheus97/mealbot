# Mealbot in the App Store and Google Play: plan

Status: go. On 2026-12-19 the owner decided to build the iPhone app first and to sell the
subscription in it through Apple In-App Purchase, route A below (ledger Q83). Built are the server
side of that subscription ("Step 1" at the end), the web half of selling it ("Selling in the app")
and the Swift half ("The MealbotStore plugin"). Android has the same three through Google Play.
Nothing is sold until the `APPLE_*` or `GOOGLE_PLAY_*` settings are filled in. There is no App Store
Connect or Play Console account yet. The owner pays Apple when the app is ready to submit.

The research is from 2026-12-17. The only native code is the Apple Health spike in `mobile/`
(#733). It ran on the owner's iPhone on 2026-12-18 and answered its question (ledger T42, see
"Spike result" below).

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
- Email and password only, so Sign in with Apple is not required (4.8). A Google or Facebook login
  on the site would change that: see "Sign in with Google, Apple, Facebook, GitHub" in `ROADMAP.md`.
- Health data (5.1.3, and 3.3.3(H) of the agreement): no advertising or marketing use, the privacy
  policy says which health data the app writes, nothing stored in iCloud. The spike only writes.
  https://developer.apple.com/documentation/healthkit/protecting-user-privacy
- Third-party AI (5.1.2(i), read on 2026-12-20): an app "must clearly disclose where personal data
  will be shared with third parties, including with third-party AI, and obtain explicit permission
  before doing so". 5.1.1(ii) adds an easy way to withdraw consent, and 5.1.1(iv) a way on for
  people who say no. So the app asks every account before it shows any screen
  (`frontend/src/components/AskBeforeAi.tsx`): what Google and OpenAI get, then agree or "Not now".
  After "Not now" the rest of the app works, and the same question comes back before a plan, a
  recipe, a scan or feedback is sent (`frontend/src/aiYes.ts`). Apple does not ask for a record of
  the yes, so it stays on the phone, for one account and one version of the text (`AI_ASK_VERSION` in
  `frontend/src/legal.ts`: bump it when who gets what changes). Logging out takes it back. The
  consent to diets and allergies is another one, kept and checked by the server.
  https://developer.apple.com/app-store/review/guidelines/#data-use-and-sharing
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
- **The account is an organization account** (2026-12-23, ledger T88). Google's page: personal is for "a
  student, hobbyist, or amateur developer", organization for whoever does business, and the health apps
  that must use it are named there too, without saying whether a nutrition app is one of them. It needs
  a D-U-N-S number (free, up to 30 days), the extract from the trade register and an ID card. The number,
  the name, the address, the phone and the email are public on Google Play. Google does not say
  whether a sole trader gets through. This one did: the D-U-N-S number took a day after the request, and
  the account was open and verified on 2026-12-29, a day after the documents were sent. So the 12
  testers below are not needed.
  https://support.google.com/googleplay/android-developer/answer/13634885 and
  https://support.google.com/googleplay/android-developer/answer/13628312. The type cannot be changed
  later (https://support.google.com/googleplay/android-developer/answer/14177239, written for older
  accounts).
- A new personal account must run a closed test with at least 12 testers opted in for 14 days in a
  row before it may publish, and prove that it has a real phone with Android 10 or newer. The page names
  personal accounts only.
  https://support.google.com/googleplay/android-developer/answer/14151465,
  https://support.google.com/googleplay/android-developer/answer/14316361
- Trader status by 1 Feb 2027; on a personal account the phone and address are public from 1 Mar
  2027. https://support.google.com/googleplay/android-developer/answer/17594752
- Subscriptions need Google Play Billing unless a program allows otherwise: 10% plus a 5% billing
  fee since 30 Jun 2026 (https://support.google.com/googleplay/android-developer/answer/16954621).
  In the EEA the billing choice program lets Stripe sit next to Play Billing at 10%
  (https://support.google.com/googleplay/android-developer/answer/17161464). Google's own pages
  disagree on some figures: read them in Play Console before deciding.
- **Who sells changes on 1 March 2027.** Until then Google is the merchant of record in the EU, as our
  agent. From that day "you (the developer) will be the merchant of record and direct seller" in the
  EEA and the UK, read on 2026-12-23.
  https://support.google.com/googleplay/android-developer/answer/7645364
  The tax page still says, without a word about that date, that Google determines, charges and remits
  the VAT of EU customers who pay through Play Billing
  (https://support.google.com/googleplay/android-developer/answer/138000). Not found on any official
  page: whether that stays so, who writes the customer's receipt, who answers for refunds and the 14
  days to withdraw, and what happens to subscriptions sold before. So before the first sale:
  - read both pages again, and only then write the Android part of the Terms and the privacy policy;
  - check the rules in `googlecountryrule` ("Google Play subscriptions on the server" below). From
    1 March 2027 they say: the developer sells, Google still pays the VAT. The second half is an
    assumption. `python -m app.scripts.google_books rule` changes it, on past charges too.
- **On Android we sell in the EU only at first**, also not in Norway and Iceland, where
  the iPhone app sells. Switch on in the Play Console only the countries that have a rule.
- A customer cancels at any time before the period ends, with no 24 hours as at Apple, and
  uninstalling the app cancels nothing. https://support.google.com/googleplay/answer/7018481
- Deleting an account has to be possible in the app and also from a web link, which goes into the Data
  safety form and has to name the app. What is kept, and what has to be done first (cancelling a
  subscription), must be said there. Ours is `https://trymealbot.com/privacy.html#delete-account`: Google
  accepts a privacy policy when the link goes straight to a prominent section. Closed test tracks need it
  too.
  https://support.google.com/googleplay/android-developer/answer/13327111
- Health Connect: the `WRITE_NUTRITION` permission, a privacy rationale screen, and the Health apps
  declaration in Play Console, reviewed again per version.
  https://developer.android.com/health-and-fitness/guides/health-connect/publish/declare-access
- A webview app is fine when the site is the developer's own.
  https://support.google.com/googleplay/android-developer/answer/9899034

### No ready-made health plugin fits

Checked on npm 2026-12-17: no Capacitor plugin writes a whole meal (energy, protein, fat,
carbohydrate) on both platforms. `@capgo/capacitor-health` 9.0.1 writes energy and protein only,
and on iOS as loose samples rather than one food entry. So both halves are our own: the spike's
Swift plugin, and `MealHealth.java`, which writes a Health Connect `NutritionRecord`.

It is on until somebody switches it off in Settings, under Nutrition. That switch is kept on the phone.
Off, nothing is written and the phone does not ask for its permission; a meal unmarked later still
takes its entry away.

### Timers on a locked phone

- Android 14 and later: exact alarms need the user to grant `SCHEDULE_EXACT_ALARM`. Play allows
  `USE_EXACT_ALARM` only for alarm and timer apps, which a meal planner is not. So ask at run time
  and fall back to an inexact notification, up to an hour late:
  https://developer.android.com/develop/background-work/services/alarms
  https://developer.android.com/about/versions/14/changes/schedule-exact-alarms and
  https://support.google.com/googleplay/android-developer/answer/13161072
- iOS: a local notification shows on a locked phone but makes no sound on one that is on silent, and
  a Focus mode holds it back unless it is Time Sensitive. AlarmKit (iOS 26 and later) rings in both,
  so there a timer is an alarm. Older iPhones keep the notification.
  https://developer.apple.com/design/human-interface-guidelines/managing-notifications and
  https://developer.apple.com/documentation/alarmkit

The alarm is our own plugin, `mobile/meal-timer`, called from
`frontend/src/contexts/timerNotifications.ts`:

- One method, `setAlarms`: the page says which alarms there should be, and the plugin makes the
  phone's match. An alarm and its timer share one id, also after a reload.
- A timer that ended is named in `keep` until it is dismissed: the page rounds to the second, so its
  end can come before the alarm rings, and must not take the alarm away.
- `{ allowed: false }` means an older iPhone or a person who said no. Then everything below about
  notifications holds, and only then does the app ask about notifications.
- The page is silent for a timer the phone has an alarm for.
- `NSAlarmKitUsageDescription` in `Info.plist` is the text of iOS's question. Without it no alarm can
  be set. AlarmKit needs no entitlement, so a free Apple ID is enough to try it.
- The alarm has two buttons, and the page sends their texts. The second one opens the app: from the
  locked phone there is no other way in. Its action is `OpenTimer` in `App.swift`. It has to stay in
  the app: from the plugin's package iOS 26 does not find it, also with the `AppIntentsPackage` that
  Apple asks for (tried in the simulator, 2026-12-25). An unlocked phone shows only the first eight
  letters or so of the title next to two buttons, so the time comes before the meal.
- `mobile/simulator/alarm` tries it on GitHub's Mac. The simulator has no silent switch. On the owner's
  iPhone 17 Pro (iOS 27.2.1, 2026-12-24) the alarm rang on the locked phone, on silent, in a Focus mode
  and with the app swiped away.

The notification, `@capacitor/local-notifications` in the same file:

- The page keeps the phone's list of notifications equal to its running timers. A timer
  and its notification share one id, also after a reload, so the phone never has it twice. What a
  closed page left is cleared the next time the app opens.
- With the app open in front only the page rings (`silent: true`). It shows the timer and has the
  button that stops it. The plugin forgets `silent` when iOS ends the app, so every page load hands
  its timers over again.
- It is Time Sensitive, for iPhones before iOS 26 and for a person who said no to alarms: iOS shows
  it at once in a Focus mode too, if that mode has "Time-Sensitive Notifications" switched on. The
  silent switch still wins. It needs the entitlement in `App.entitlements`, which a free Apple ID
  cannot sign. On the owner's iPhone (iOS 27.2.1, 2026-12-25, alarms off, locked) it came within two
  seconds with sound with that switch on, and not at all with it off, which is how both of his modes
  were set. So whoever says no to alarms reads next to the timer that it may stay quiet. Tried on that
  phone with the first TestFlight build (2026-12-26): the note shows with alarms off, goes away once
  they are allowed, and the timer that was already running then rang as an alarm.
  https://developer.apple.com/documentation/usernotifications/unnotificationinterruptionlevel/timesensitive
- The sound is `mobile/www/timer.wav`, 20 seconds of the site's own beep. iOS allows 30.
- iOS can end an app that is in the background. The notification still rings, and the timer is
  there when the app opens again (`frontend/src/contexts/timerStore.ts`), unless it ended more than
  an hour ago or was paused more than 12 hours ago. A tap on the notification counts as heard and
  opens the recipe once the plan has loaded. A Cook Now recipe is gone after a reload, so its timer
  has no way back.
- To try on a real iPhone: the tap that starts the app. Apple wants the notification delegate set
  before the app has finished launching, and Capacitor sets it with the web view, maybe later. If
  the tap gets lost, the page rings until the timer is dismissed.

On Android the same file does it another way:

- Android has no `silent`: a notification would ring next to the page. So the phone has the timers
  only while nobody sees the page. It gets them when the page hides and gives them back when it is
  seen again. The page's own beep is off for that time, unless the handover failed or the phone may
  be late (next point): then the page rings too, for as long as Android lets it run.
- Exact alarms are off after an install (Android 14 and later). Without them the phone may ring up to
  an hour late, so the timer says that and has a button to Android's setting. The app never opens
  that setting by itself, which the plugin would do.
- An exact alarm is not exact on every phone. On a realme (Android 14, realme UI 5) with exact alarms
  allowed, a timer of 2 minutes rang 84 seconds late: `dumpsys alarm` showed our alarm with a window of
  three quarters of its length. So `TimerAlarm.java` turns the plugin's alarm into an alarm clock
  (`setAlarmClock`), with the same PendingIntent, so the plugin still shows and cancels it.
- A phone that lies still falls into deep sleep (Doze), and holds back every alarm, exact ones too,
  that does not have `allowWhileIdle`, and even those once in about nine minutes. With an alarm clock
  ahead it does not fall asleep so deep (the emulator refuses it when told to), so the timer rings on time.
  https://developer.android.com/training/monitoring-device-state/doze-standby
- Once the phone has rung, the page does not start again when the app is opened: it only shows that the
  time is up. It asks the phone which timers it has rung for (`rung` in `timerNotifications.ts`).
- The sound belongs to a notification channel, "timers". Android keeps a channel as it was first
  made: another sound needs another channel id. Gradle copies `www/timer.wav` to `res/raw`.
- `mobile/emulator/timer.mjs` tries it on a locked phone, with exact alarms and without, and
  when deep sleep is asked for. How long a phone really puts off an inexact alarm, only a real one can tell.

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
- The first try failed because "Show nutrition" was off, so the page had no figure to send. Since
  then the app asks for the figures either way; the setting decides only what shows.
- The site's tab bar ran under the home indicator in the shell, because the site has no
  `viewport-fit=cover`. The shell now stops its web view above the indicator (#771). A real app
  should fix it in the site instead.

## Decisions for the owner

1. Go or no go. **Go, iPhone first (2026-12-19).**
2. Payment on iPhone. **Route A (2026-12-19), at the web's price (2026-12-23): 4.99 EUR a month and
   35.99 EUR a year, Apple's nearest step to the web's 35.88.**
   - A (recommended): Apple In-App Purchase at 15% through the Small Business Program. Apple
     collects the VAT (unconfirmed for every sales country; check before relying on it) and
     handles refunds; our work is server side, App Store Server Notifications
     into the paygate, so a store subscription unlocks the same account as a Stripe one.
   - B: Stripe inside the app, EU only, at 10%. Five points cheaper, but it brings the disclosure
     sheet, the monthly reports to Apple, the 12-month lock, and still a third route for any
     country outside the EU.
3. Payment on Android: Play Billing (10% plus 5%), or the billing choice program to keep Stripe at
   10%. Recommended: Play Billing, for the same reason as A.
4. Seller details: both stores show the seller's address and phone on their EU pages. **The address
   from the trade register, the support e-mail and the owner's own phone number (2026-12-23).**
5. Twelve testers for the 14-day Play closed test: who.

## Build order after a go (one PR each)

1. Store subscriptions in the paygate as a second source of entitlement, Apple first. **Server side
   built, see "Step 1" below.**
2. iPhone shell ready for the store. Icon, launch screen and offline screen are in (#813). **The web
   half of the subscription is built, see "Selling in the app" below: inside the app nobody sees
   Stripe, and a test holds that.** **The `MealbotStore` plugin in Swift is built too, and buys in
   Xcode's test App Store on every run of `ios.yml`.** **A purchase, a cancellation and a move to another account went
   through in Apple's sandbox on the owner's iPhone (2026-12-26, "Set up in App Store Connect", point 9).** Left: the Health write from
   the spike, privacy policy naming Apple Health and Apple as seller of in-app subscriptions.
3. Cooking-timer notifications, iPhone and Android.
4. Native camera for the scans, if the web file picker falls short in the shell.
5. Android. **The shell is built, see "Android" below, and writes cooked meals to Health Connect.
   Play Billing is built too, on the server and in the app.** Left: a real purchase on a test track,
   and the small things listed there.
6. Store listings and screenshots (made-up test accounts only), then submission. **The texts and
   every answer App Store Connect asks for are in docs/app-store-page.md, those for Play Console in
   docs/play-store-page.md.**
7. The day an app is out: the list at the end of docs/app-store-page.md.

Running cost: 99 USD a year for Apple, 25 USD once for Google, the store's cut of every
subscription bought in the app, and the fee for a P.O. box or virtual office if decision 4 picks
one.

## Android

The shell is in `mobile/android` (2026-12-23) and works in an emulator: `mobile/README.md` says what
it does and how to run the check. Since 2026-12-29 the signed build is in Google Play's internal test and
runs on a real phone (Android 14, web view 150). There it did not start without a connection, which the
emulator with its older web view had not shown (#1115, fixed). The site hides Stripe in every phone app. The subscription is
Google's there, and until the `GOOGLE_PLAY_*` settings are filled in the dialog says that it cannot be
bought in the app right now.

Left before it can go to Google Play:

- A real purchase through Play Billing. The server ("Google Play subscriptions on the server" below)
  and the app ("The MealbotStore plugin", "On Android") are built and have never met the real Google.
- The declaration in Play Console for writing meals to Health Connect, and the privacy policy naming
  Health Connect. The code is in (`MealHealth.java`). It works from Android 14, where Health Connect is
  a part of the phone; an older phone writes nothing and shows nothing.
- The listing (docs/play-store-page.md), and the steps under "Set up in Play Console" below. The account,
  the upload key and the signed build (`android-release.yml`) are there.
- On the real phone: a cooking timer with the display off, the camera, larger text.

### Google Play subscriptions on the server

Code: `backend/app/services/google_play_service.py` and `backend/app/api/google_play.py`. Everything
is off until the `GOOGLE_PLAY_*` settings are filled in (`.env.example`). It follows the Apple half
below; this is what differs. Written from Google's documentation and tested against a made-up
Google. **No real purchase has gone through it yet.**

- `POST /api/billing/google/purchase` takes the purchase token from the app, after a purchase or a
  restore. `POST /api/billing/google/notifications` takes Google's real-time notifications, pushed
  by Pub/Sub. A token only says which subscription it is, so the server asks Google
  (`purchases.subscriptionsv2.get`) for the state every time. Nothing the app or a notification says
  about the state is used.
- Anybody can post to the notifications address, so it checks the token Pub/Sub sends along: signed
  by Google, for our audience, from our service account.
- An answer asked for earlier than the stored one is thrown away and Google is asked again.
- **A purchase is acknowledged after an account here has it.** Google refunds what nobody
  acknowledges within three days (minutes for a test purchase). So a purchase that finds no account,
  or a second subscription on an account that has one, goes back to the customer by itself.
- A plan change, or buying again before the old one ran out, gives a new token. It names the old one,
  and the account goes over to the new one. If the purchase names another account of ours, it is that
  account's: Google counts by the Google account on the phone, and two people can use one phone.
- Before a second subscription is refused, Google is asked about the first one again. Two plan
  changes in a row look the same until then.
- Access: active, cancelled and grace period yes, each to the end Google gives. On hold, paused and
  expired (also: refunded) no. One set to renew keeps its access two days past its end: after a
  declined card Google tries for at least a day before it says so. One in the grace period keeps it
  until Google says more, 30 days at most: Google can move that end without telling us. To check on
  the first test purchase whose payment fails.
- A payment that takes days (cash, a slow bank) answers 202 and gives nothing. The notification that
  it was paid gives access.
- Whoever has a purchase token can move the subscription to their account, as with Apple. The token
  is on the buyer's phone, in our database and in their data export, and never in a log.
- A 502 means "post it again", also when the access is there already and only the acknowledgement
  failed. The app must not show it as a failed purchase.
- A test purchase is free, so it counts on one account only, `GOOGLE_PLAY_TEST_USER_ID`.
- `google_account_token` (from `GET /api/users`) goes into the purchase as `obfuscatedAccountId`. It
  is random, because Google blocks purchases with personal data in that field.
- Deleting an account cancels its subscription at Google, and so do free access and deactivation in
  the admin (`stop_renewal`, called by `stripe_service.stop_billing`). Google charges nothing more,
  the paid period runs out and nothing is refunded. When Google does not confirm it, the account
  stays as it is and the person is told to try again. The customer can still cancel in Google Play.
- The website shows one from Google Play as it shows one from the App Store: in Settings, the paywall,
  the delete dialog and the admin list (`SHOP` in `subscriptionView.ts`). A phone app names the other
  store's subscription without a link: both stores turn an app down that leads to another way to pay.
- Every charge is a row in `googleorder`, as Apple's are in `appletransaction`: what was paid, the
  tax, the country and what was given back. A notification names the order, and the Orders API is
  asked about each one once, and again when it is refunded. When it gives no answer the notification
  gets a 503 and comes again; access does not wait for it. The monthly VAT reminder counts these rows,
  to check Google's earnings report against them.
- **Who sold it and who pays the VAT** is written on each charge from `googlecountryrule`: a country,
  the day a rule starts (Prague), the seller and who pays. The day of the charge decides, not the day
  the subscription began. A charge from a country without a rule is kept, and the owner's phone
  hears about it (`google-sale-no-rule`). Google's whole answer is kept too, with only the country
  of the address.
- **The books are made from Google's monthly earnings report**, not from `googleorder`
  (`backend/app/services/google_books.py`, commands in `backend/app/scripts/google_books.py`). The
  file is downloaded from the Play Console about the fifth of the next month and imported as it
  comes, zipped or not. It is kept whole in `googlereport`, its lines in `googlereportline`, and
  nothing deletes them. The same file never counts twice; imported again for another month, it
  moves there. A second file for a month adds to the
  first: Google says it holds the adjusted transactions only
  (https://support.google.com/googleplay/android-developer/answer/6135870).
  - For each country: charge less refunds, without the VAT lines, then Google's fee less its
    refunds. Lines of any other type are in no sum and are listed to be looked at.
  - In crowns by the Czech National Bank's rate of the day of the charge (Prague), for the fee and
    a refund of it too. The rate and its day are stored with the line. A charge that is not in
    `googleorder` when the file is imported takes the day in the file, and keeps it.
  - Listed as `CHECK`: a charge missing on either side, one charged twice, another price or
    country than ours, a fee that is not the stated percentage of the charge. The last one also shows
    whether Google's "Charge" includes VAT, which its page does not say. Nothing is corrected by itself.
  - The VAT reminder mail carries the month's figures, or says that the file is missing. In March
    2027 one more mail asks to check the rules above.
  - **No real report has been read yet.** The first one may need changes here. It has the buyer's
    postcode next to an order id, so the Google part of the privacy page has to name it.

| log line | meaning |
|---|---|
| `google_purchase_not_settled`, `google_notification_not_settled` | Google did not answer, or the key, its permissions or the product id are wrong. The reason is in the traceback. The app and Pub/Sub both try again. |
| `google_unknown_product` | somebody bought a product that is missing from the settings |
| `google_charge_without_rule` | Google charged somebody in a country that has no rule in `googlecountryrule` |
| `google_purchase_refused` | Google does not know the purchase, or it is a test purchase on an ordinary account |
| `google_purchase_of_other_account` | the subscription is on another Mealbot account; Restore in the app moves it |
| `google_charge_not_recorded` | the Orders API gave no answer for a charge, so it has no row yet. If it goes on, the service account lacks the permission to view financial data |
| `google_test_order_not_recorded` | the same for a free test purchase. Google does not say whether those have an order |
| `google_sync_no_account` | nobody here has the subscription. With `acknowledged=False` Google refunds it. With `acknowledged=True renews=True` it charges somebody whose account was deleted |
| `google_two_subscriptions` | a second subscription at Google. With `kept=had` and a purchase that was never acknowledged, Google refunds it. Otherwise the customer has to cancel one |
| `billing_in_two_shops` | one person pays at Google and at Stripe or Apple, and has to cancel one of them |
| `google_notification_refused` | somebody else posted to the address, or the audience or the e-mail in the settings is wrong |
| `google_sync_inactive_user_renewing` | Google still charges a deactivated account |

#### Set up in Play Console

1. A subscription with two base plans that renew by themselves, monthly and yearly, at the web's
   prices. The ids go into `GOOGLE_PLAY_PRODUCT_ID` and `GOOGLE_PLAY_BASE_PLAN_*`. Leave the grace
   period on, and switch pausing off: the site has no words for a paused subscription.
2. In Google Cloud a project with the Google Play Developer API and Pub/Sub switched on, and two
   service accounts. The first reads purchases: invite its e-mail in Play Console under Users and
   permissions, with "View financial data" and "Manage orders and subscriptions". Its key file is
   `GOOGLE_PLAY_SERVICE_ACCOUNT`. The second only signs the notifications and needs no key; its
   e-mail is `GOOGLE_PLAY_PUSH_EMAIL`.
3. A Pub/Sub topic. Give `google-play-developer-notifications@system.gserviceaccount.com` the role
   Pub/Sub Publisher on it, and enter the topic in Play Console under Monetization setup, with the
   notification content "Subscriptions and voided purchases only".
4. A push subscription on that topic to `https://trymealbot.com/api/billing/google/notifications`,
   with authentication on, the second service account, and a long random text as the audience
   (`GOOGLE_PLAY_PUSH_AUDIENCE`). Google Cloud offers the address itself, which anybody can guess, and
   every made-up message that names the right audience costs a request to Google. Set the retry
   policy to exponential backoff.
5. "Send test notification" in Play Console. The log then has no `google_notification_refused`.

## Step 1: Apple subscriptions on the server

Code: `backend/app/services/apple_service.py` and `backend/app/api/apple.py`. Everything is off
until the `APPLE_*` settings are filled in (`.env.example`). Tests run without Apple: they sign
their own transactions with their own certificates, and Apple's library checks them.

### How it works

- `POST /api/billing/apple/transaction` takes the signed transaction from the app, after a purchase
  or a restore. `POST /api/billing/apple/notifications` takes App Store Server Notifications V2.
- Apple's own Python library checks the signature, the certificates up to Apple's root, the bundle
  id and the environment. A transaction from the app only says which subscription it is. Its current
  state is then read from Apple, so an old transaction cannot bring back a refunded subscription.
- The state sits on the account (`user.apple_*`) next to the Stripe fields, with the time Apple
  signed it. Anything signed earlier is ignored.
- Access: active and grace period yes. Billing retry, expired and refunded no. Cancelled means
  access to the end of the paid period. A subscription set to renew keeps its access one day past
  its end, because the notification about the renewal can be late.
- Without access, a subscription that Apple may still collect for (a failed payment, or a renewal
  we have heard nothing about) still blocks a second one, for up to 60 days.
- An account with a live Apple subscription cannot open Stripe Checkout (409), and an account with
  access gets no purchase token for the app. A Stripe payment page opened earlier that day is closed
  when the app posts its purchase.
- Every charge is one row of `appletransaction`: what it was for, when, the price with tax, the
  country of the App Store and the text Apple signed. A renewal is a new row, a refund or its
  reversal is written on the row it is about, and no row is ever deleted. When an account is
  deleted, the row stays without it. The rows are not `salerecord`s and never count in Revenue &
  VAT, because Apple is the seller. The books are kept from Apple's monthly financial report. This
  ledger is there to check the report and to say whose a charge was. Leave out `environment`
  "Sandbox", those purchases are free.
- Nothing we do cancels at Apple. Deleting or deactivating an account, or giving it free access,
  goes ahead, and the delete dialog, the admin dialogs and the audit log say that Apple keeps
  charging until the customer cancels there.

### One Apple subscription, one Mealbot account

This is about whose purchase it is. Whom it covers is the household of that account (docs/household-design.md).

The app passes `apple_purchase_token` (from `GET /api/users`) to Apple as `appAccountToken`, and
the purchase comes back with it. E-mail addresses are never compared.

When the same Apple subscription turns up on another Mealbot account, it stays where it is and the
app gets a 409. If the person confirms that the other account loses access, the app posts it again
with `move: true` and the subscription goes to the signed-in account. The token Apple knows it by
goes along, so renewals, a failed payment and a new start on Apple's own page stay there too. The
other account gets a new token. After a subscription has ended, a new purchase belongs to the
account that made it.

An account with a running Apple subscription does not take a second one from another Apple ID. The
answer is a 409 with its own text, also with `move: true`. One whose payment failed gives way to one
that runs.

Known limit: the monthly AI budget belongs to a household, so a subscription moved around has one in
each household. Nothing stops that, it only shows in the log (`apple_moved`).

### "I paid and have no access": what the backend log says

| log line | meaning |
|---|---|
| `apple_transaction_not_settled`, `apple_notification_not_settled` | Apple did not answer, or the key or a product id is wrong. The reason is in the traceback. The app and Apple both try again. |
| `apple_unknown_product` | somebody bought a product that is missing from the settings |
| `apple_transaction_refused` | not signed by Apple for this app, or a sandbox purchase on the live server |
| `apple_transaction_of_other_account` | the subscription is on another Mealbot account; Restore in the app moves it |
| `apple_sync_no_account` | Apple charges somebody who has no account here, usually after a deletion. With `environment=Sandbox` it is a test purchase and nobody pays |
| `apple_two_subscriptions`, `billing_in_two_shops` | one person pays twice and has to cancel one of them |
| `billing_two_payers_in_household` | two members of one household both pay, and one subscription would cover them. Settings tells them; nothing is cancelled by itself |
| `open_checkouts_not_closed` | Stripe did not close a payment page after a purchase in the app, or after somebody else's subscription began to cover that person, so they could still pay there |
| `apple_sync_inactive_user_renewing` | Apple still charges a deactivated account |

### Selling in the app: the web half

The app loads the live site, so this is ordinary frontend code that asks `inApp()` in
`frontend/src/appstore/mealbotStore.ts`. The screen is `AppStorePaywall`, its logic `useAppStore`.

**Stripe is closed in every version of the app, with or without the store plugin.** `useBilling`
starts no Checkout and no Portal there, `App` renders `AppStorePaywall` in place of the Stripe
paywall, and the banner and Settings lose the buttons that lead to Stripe's page. The EUR 1 reward
for feedback is not mentioned either, it comes off a Stripe invoice.
`frontend/src/test/noStripeInApp.test.tsx` renders the app in every state of a subscription, presses
what there is and fails on a sight of Stripe. It does the same walk as a browser, where Stripe has
to turn up.

| the account | what the app shows |
|---|---|
| `apple_purchase_token` and at least one product from the App Store | the plans with Apple's prices, Subscribe, Restore |
| no token, no product, no plugin or no answer from the App Store | "can't be bought in the app right now", with Restore if there is a plugin. Today that is everybody without access |
| subscribed on the web | that it is active or its payment failed, and that it is managed on the website. Words only: Apple allows no link or call to pay elsewhere (3.1.1, 3.1.3) |
| subscribed through Apple | Apple's own subscription sheet |

How a purchase reaches the account:

1. `GET /api/users` carries `apple_purchase_token` and, only with it, `apple_product_ids` (monthly
   first). The app reads both again right before the sale, because the token can change.
2. The transaction goes to `POST /api/billing/apple/transaction` without `move`. After a 204 the app
   finishes it at Apple and reads the profile again.
3. After a 502, a 429 or no answer it stays unfinished and the dialog offers "Try again", which
   posts it again and sells nothing.
4. After a 409 the dialog shows the server's question and posts with `move: true` only after a yes.
   A second 409 shows its text and stops. An account with a running App Store subscription of its
   own gets no question, because moving cannot help it.
5. At every launch, and on the plugin's event, everything Apple has goes to the server without
   `move`. Nothing shows on the screen.

A double tap buys once. Closing the dialog does not stop what is under way.

### The MealbotStore plugin

Both apps have one under this name, with the same methods, so the page needs to know the store only
for its ids, its token and its texts. This is the iPhone's; what Android does differently is at the
end. `mobile/meal-store` is a local Capacitor plugin on StoreKit 2, set up like `mobile/meal-health`, with
`jsName` `MealbotStore`. The app also needs the In-App Purchase capability. The same contract for the compiler
is in `frontend/src/appstore/mealbotStore.ts`. It was written from Apple's documentation on
2026-12-19 and has run in the simulator only, not on a phone. If StoreKit asks for something else,
change both.

Six methods, all `CAPPluginReturnPromise`:

| method | argument | resolves with |
|---|---|---|
| `getProducts` | `{ ids: string[] }` | `{ products: Product[] }` |
| `purchase` | `{ productId: string, appAccountToken: string }` | `{ status: "purchased", transaction: Transaction }`, `{ status: "cancelled" }` or `{ status: "pending" }` |
| `currentTransactions` | none | `{ transactions: Transaction[] }` |
| `restore` | none | `{ transactions: Transaction[] }` |
| `finish` | `{ transactionId: string }` | nothing |
| `manageSubscriptions` | none | nothing |

```ts
Product     = { id: string, price: string, period: { unit: "day" | "week" | "month" | "year", value: number } }
Transaction = { id: string, proof: string }
```

- `price` is `Product.displayPrice`, untouched. The page shows it as it comes.
- `period` is `Product.subscription.subscriptionPeriod`. The page offers one month and one year and
  leaves out anything else.
- `Transaction.id` is `transaction.id` as a string, because a UInt64 does not fit a JavaScript number.
- `proof` is `VerificationResult.jwsRepresentation`. Pass it on for `.verified` and `.unverified`
  alike: our server checks the signature itself and asks Apple about the subscription. The app
  decides nothing from it.

**getProducts** calls `Product.products(for:)`. Ids the App Store does not know are simply missing
from the answer. Resolve with an empty list when `AppStore.canMakePayments` is false (a phone where
purchases are not allowed). The page keeps its own order.

**purchase** loads the product, then calls `purchase(confirmIn:options:)` with the window scene on
iOS 17 and later, `purchase(options:)` before that, on the main actor, with
`.appAccountToken(UUID)`. Never leave the token out: it is how the server knows whose purchase it
is. Results:

- `.success`: `purchased`. Do NOT finish the transaction here.
- `.userCancelled`, and the error `StoreKitError.userCancelled`: `cancelled`.
- `.pending` (Ask to Buy, or the bank wants a confirmation): `pending`. The transaction comes later
  through `Transaction.updates`.

**currentTransactions** gives `Transaction.currentEntitlements` together with
`Transaction.unfinished`, each id once. It must not ask for a password, the page calls it at every
launch.

**restore** calls `AppStore.sync()`, which may ask for the Apple account password, then answers like
`currentTransactions`. The page calls it only after a tap.

**finish** finds the transaction among `Transaction.unfinished` and calls `finish()` on it. Resolve
also when it is not there. It means "the Mealbot server has this purchase", nothing else may finish a
transaction, and the plugin never does on its own. An unfinished one comes back at the next launch
and is posted again, so somebody who paid while our server was down gets their access.

**manageSubscriptions** calls `AppStore.showManageSubscriptions(in:)` with the window scene, on the
main actor. When it rejects, the page opens apps.apple.com/account/subscriptions instead. Apple does
not say whether the call ends as the sheet opens or as it closes, and no event reports a cancellation.
So the page has the server ask Apple at once and again after 5, 20 and 60 seconds. Without that,
Settings still said "renews" after a cancellation (seen on the owner's iPhone, 2026-12-26). On iOS
27.2.1 the call ends as the sheet closes: the text was right 1 to 2 seconds after "Done". The later
reads are for older iPhones, where nobody has measured it.

**Errors**: `call.reject(message, code)`. The page reads only `CANCELLED`, the rest is for us in the
log. The message is never shown.

| code | when |
|---|---|
| `CANCELLED` | the person dismissed Apple's sign-in in `restore` |
| `BAD_INPUT` | an argument is missing, or `appAccountToken` is not a UUID |
| `NOT_FOUND` | `purchase` with a product the App Store does not know |
| `FAILED` | anything else StoreKit throws, and no window scene to show a sheet in |

**The event** is `transactionsChanged`, without data. In `load()` start one `Task` that iterates
`Transaction.updates` for as long as the app runs, and call
`notifyListeners("transactionsChanged", data: [:])` for every element, from whatever thread it
arrives on. The page answers with `currentTransactions()`. Apple asks for the listener right at
launch, or a renewal, an approved Ask to Buy or a purchase on another device can be missed. An event
nobody listens to yet is no loss: the page asks at launch anyway. `addListener` and `removeListener`
come with `CAPPlugin`, do not list them.

**Threads**: Capacitor calls the methods on its own background queue, so start a `Task` and return.
Everything that shows a sheet has to run on the main actor. `resolve`, `reject` and
`notifyListeners` may be called from any thread. The page runs one purchase or restore at a time,
but `currentTransactions` and `finish` can come in between.

`mobile/simulator/store` tests it without an App Store account, on GitHub's Mac (`ios.yml`, step
"Purchases"): `StoreTests.swift` runs inside the app and calls the plugin from its web page, against
Xcode's test App Store with two products in one group. It covers the prices and lengths, a purchase
that stays unfinished until `finish`, Ask to Buy approved later with its event, and a cancelled, a
refused and an impossible purchase. `add-tests.rb` adds the test target for that run only.

Not covered: Apple's own purchase sheet, `restore`, `manageSubscriptions`, and our server. The server
refuses what such a local purchase signs, because Apple's library checks no signature in the Xcode
environment and our settings therefore do not allow it. A purchase to the end needs Apple's
sandbox. It went through there by hand ("Set up in App Store Connect", point 9); do that again after a change to any of these.

#### On Android

`MealbotStore.java` in the app itself, on Play Billing 9 (new apps may use version 9 until
31 August 2028). From Google's documentation on 2026-12-23.

- An id is `product:base-plan`, because Google has one product with a base plan per length. The page
  puts it together from `google_product_id` and `google_base_plan_ids`. A plan with an offer id is a
  discount and is left out: we have none.
- `proof` and `id` are both the purchase token. The page posts it to `/api/billing/google/purchase`.
- `appAccountToken` is `google_account_token` and goes to Google as `obfuscatedAccountId`.
- `purchase` answers `purchased` also when this Google account has the subscription already. Our
  server then says whose it is, and the page offers to move it. `pending` is a payment that is still
  on its way (cash, a slow bank). It comes later with `transactionsChanged`.
- `currentTransactions` gives only what is paid for and running. One on hold or paused is not in it,
  as it gives no access.
- `restore` is the same thing, because Google Play asks for no password. `finish` does nothing: our
  server confirms the purchase at Google, and one it does not confirm in three days Google refunds.
- There is no `manageSubscriptions`. The page's link to Google Play opens the Play Store.
- Codes: `BAD_INPUT`, `NOT_FOUND` and `FAILED`. The number in the message is Google's own.

The emulator run (`android.yml`) has no Google Play, so it only shows that every method answers and
that nothing breaks without it. A real purchase needs the app in Play Console on a test track, a
license tester's account and a phone or an emulator with the Play Store.

### Set up in App Store Connect

1. Agreements, Tax and Banking: the Paid Apps agreement, tax forms and bank account. Products
   cannot be sold before it is active. Then apply for the Small Business Program (15%).
2. The app record, with the bundle id. Its numeric Apple ID goes into `APPLE_APP_ID`.
3. One subscription group with two products, monthly and annual, on the same level, so switching
   between them happens at the next renewal. The product ids are `mealbot.monthly` and
   `mealbot.annual`. Apple never lets us change one, or use it again after deleting the product, so
   check the spelling before Save. They go into the settings. The owner sets the prices.
4. No free trial or other introductory offer for now. The one-trial-per-card rule and the lower AI
   budget during a trial do not know about Apple's trials.
5. Family Sharing off. One subscription covers the Mealbot household of the account it is on, up to
   six accounts, so Apple's own sharing would add nothing. **Multiseat Purchases off** for the same
   reason, on each product under Purchase Options, sold only in the App Store. Apple switches it on
   by itself. Each seat is paid for and covers one person, and our server does not read how many there
   are. Do it before the approval: later only the Account Holder can take Apple Business away.
   https://developer.apple.com/help/app-store-connect/manage-subscriptions/manage-purchase-options-for-auto-renewable-subscriptions/
   Streamlined Purchasing (buying in the App Store itself) stays on: it is about win-back offers and
   contingent pricing, which we do not have, and can be switched off only after the first approval. A
   purchase made there carries no account token. It is logged as `apple_sync_no_account` and goes to
   whoever signs in to the app on that phone.
6. Billing Grace Period: 3 days, all renewals, production and sandbox (one setting for both). On
   since 2026-12-28. The app needs nothing for it: the end comes from Apple's
   `gracePeriodExpiresDate`. A failed payment was never tried in the sandbox.
7. The key: Users and Access, Integrations, In-App Purchase. The `.p8` file can be downloaded once.
   It goes straight into the production `.env`, never into a chat or the repo. Done on 2026-12-25:
   the sandbox accepts it, production answers 401. Other developers saw the same until their app was
   published (https://developer.apple.com/forums/thread/796073). We found nothing from Apple that says
   it, so ask production again on the release day, before the first real purchase.
8. App Store Server Notifications, version 2. Production URL:
   `https://trymealbot.com/api/billing/apple/notifications`. Put the same address in as the sandbox
   URL once `APPLE_ACCEPT_SANDBOX=true` is set. Before that the live server refuses what the sandbox
   sends, so leave it empty or point it at a test server with `APPLE_ENVIRONMENT=Sandbox`. Then use
   "Request a Test Notification". Both set on 2026-12-25, and the sandbox's test notification reached
   the live server the next morning: Apple reported SUCCESS, we answered 200.
9. Checked in Apple's sandbox on 2026-12-26, against the live server, with the TestFlight build on
   the owner's iPhone (iOS 27.2.1) and two new accounts:
   - **Buy.** Apple's notification came 2 seconds after the purchase and gave the access. The app's own
     post followed 6 seconds later and answered 204. One row in the ledger.
   - **Cancel** and **turn on again** in Apple's sheet. The access stays until the paid day ends.
   - **Move.** On the second account the app's silent posts answered 409 and moved nothing. "Restore
     purchases" asked first, "Move it here" answered 204, and the first account lost the access at once.
   - `signedDate` changes: Apple signs the transaction anew every time it is read through the API.
   - **Delete the account that has it** (2026-12-27). The subscription was cancelled before, so the app
     gave no App Store warning. After that nobody had it. 2 seconds after the first account signed in
     again, the app's own post attached it there, without a question: Apple's token named that account.
     (A real purchase takes the token along when it moves. There it goes to whoever's app posts it next.)
   - The ledger row belongs to whoever paid. It stayed with the first account through the move and lost
     its `user_id` only when that account was deleted too. The amount and the country stay.
   - **The end** (2026-12-27), with nobody having it. Apple's notification came 3 seconds after the paid day
     was over. The server logged `apple_sync_no_account` with `status=EXPIRED` and `environment=Sandbox`,
     changed no account and answered 200, so Apple does not send it again. The ledger row stays.

### Before submission: purchases in the sandbox, and the account for App Review

App Review and TestFlight make sandbox purchases. They are free, so the live server refuses them
until `APPLE_ACCEPT_SANDBOX=true`. Then they count on every account, because a reviewer may register
one of their own instead of taking ours. Real purchases go on as before. If both turn up on one
account, the real one wins, and a sandbox one never replaces it.

Who can buy there: App Review, people we invite to TestFlight, and builds signed for our own phones.
An app from the App Store always buys for real. A sandbox subscription brings one household's monthly
AI budget at most, and it runs out by itself. How fast depends on who buys (checked 2026-12-25):

- In TestFlight with an ordinary Apple Account, any subscription renews once a day, up to six times,
  so it lasts about a week.
- With a Sandbox Apple Account a month lasts 5 minutes and renews up to 12 times. The speed can be
  changed there, and the purchases erased. Use this one to see a subscription end the same day: make
  it in App Store Connect, Users and Access, Sandbox, then on the iPhone sign out under Media &
  Purchases and sign in with it in the Developer settings.

https://developer.apple.com/help/app-store-connect/test-a-beta-version/testing-subscriptions-and-in-app-purchases-in-testflight/
and https://developer.apple.com/help/app-store-connect/test-in-app-purchases/manage-sandbox-apple-account-settings/

1. Put `APPLE_ACCEPT_SANDBOX=true` into the production `.env` and restart the backend.
2. Register a new account for the reviewer, with a password used nowhere else, and confirm its
   address. Fill it, because planning is blocked without a subscription: give it free access in the
   admin panel (Comp), make and confirm a plan of 7 days with it on the website, and put the shopping into
   the fridge. Then **take the free access away again** (Un-comp), or the app has nothing to sell the reviewer.
   No admin rights.
3. Set the sandbox URL for notifications, see point 8 above. Otherwise the server does not hear that
   a test subscription has ended.
4. Before every submission, sign in with it and check two things. Settings shows no App Store
   subscription, so the reviewer can buy one. And the plan still runs for the next days, or Today
   only says that it has ended. If not, make a new one as in point 2. Then follow our own directions in
   docs/app-store-page.md, "Notes for the reviewer", from the first to the last, deletion included.
5. A reviewer may try out deleting the account. Then register a new one.

Take the setting away and restart the backend, and all sandbox access is over at once.

### What the privacy policy must say before this is switched on

- Apple sells and charges for the subscription bought in the app, under its own privacy policy. We
  never see the payment card or the Apple account.
- We send Apple a random identifier of the Mealbot account with the purchase.
- Apple sends us, and we keep on the account: that identifier, the number of the subscription
  (original transaction id), the product, the environment, its state, the end of the paid period,
  whether it renews, and the time of Apple's last message.
- Why: to give access to what was paid for (performance of the contract).
- How long: until the account is deleted, or until the subscription is moved to another account.
- Deleting the account does not cancel an Apple subscription. Only the customer can, at Apple.
- Refunds of App Store purchases are decided by Apple.

The terms need the same three points (who sells, who cancels, who refunds), in English and Czech.
They also have to say that their price table is the website's and that the price in the app is
Apple's: the paywall in the app links to them.

Both pages are written on the branch `docs/legal-iphone-app`, as a draft pull request. Merge it
right before the app is submitted, because Apple reads the policy during the review, with that day's
date on all four pages and in `TERMS_VERSION`. The date stays when the app comes out some days later. No
in-app notice: nothing changes for somebody who does not buy in the app, and who does reads the
terms on the purchase screen and gets the iPhone's own question before anything goes to Health. A
notice would also push out the one about the age limit of 18, which people have to see before
9 January 2027.

### Questions for the accountant

Apple purchases are not written to `SaleRecord`, the ledger behind our VAT figures. Nothing is
reported yet.

1. Apple sells the subscription to the customer and handles the VAT. Is our revenue then what Apple
   pays out, or the customer price with Apple's commission as a cost?
2. Who is our customer for VAT, Apple Distribution International in Ireland? Is it a service to a
   business in another member state, to be reported in the recapitulative statement (souhrnné
   hlášení)?
3. Does Apple's commission bring reverse-charge VAT here, as Stripe's fees already do?
4. Does this income count towards the Czech registration threshold and the EU OSS threshold?
5. Which document goes into the books: Apple's monthly financial report, its payment, or both? At
   which exchange rate, if Apple pays in another currency?
