# Mealbot on iPhone and Android

The iPhone app around trymealbot.com. It began as a spike (does a cooked meal arrive in Apple
Health? it does) and is being made ready for the App Store, step by step, as planned in
[docs/mobile-apps.md](../docs/mobile-apps.md). It is not in the store yet. Most of this page is about
the iPhone; what differs on Android is in its own part at the end.

## How it works

- `capacitor.config.json` makes a Capacitor shell that loads `https://trymealbot.com/app`, the
  live site. Signed out, it opens with an intro in place of the landing page nobody saw, and creating
  an account and signing in are screens behind it (`frontend/src/components/AuthBar.tsx`).
- `meal-health/` is a local Capacitor plugin in Swift, `MealHealth.saveMeal`. It asks Health for
  write access to energy, protein, fat and carbohydrate, then saves one food entry (an
  `HKCorrelation` of type food) named after the meal. It reads nothing from Health.
  `saveMeals` does the same for many at once, each at its own time: Settings, Nutrition, "Add meals
  cooked before". The site offers that only to an app that has the method (build 2, Android 4).
- `frontend/src/health/appleHealth.ts` calls it after a meal is marked cooked, from the Cook
  button or from the end of cook mode. In a browser the plugin is missing and the call does
  nothing.
- `meal-store/` is the second local plugin, `MealbotStore`: the subscription through the App Store.
  What each method has to do is in `docs/mobile-apps.md`, "The MealbotStore plugin".
- `meal-timer/` is the third, `MealTimer.setAlarms`: a cooking timer as an alarm of iOS 26 and
  later, which rings on silent and in a Focus mode too and has a button that opens the app. On an
  older iPhone, or without the permission, a timer is a local notification with the sound
  `www/timer.wav`. The site sets both
  (`frontend/src/contexts/timerNotifications.ts`).
- Without a connection the app opens as last loaded, with the shopping list (`frontend/public/sw.js`).
  iOS lets a web view run that worker only on the addresses in `WKAppBoundDomains` in `Info.plist`,
  and only with `ios.limitsNavigationsToAppBoundDomains` on. The two go together: with the list
  alone, iOS cuts the site off from the plugins. The web view then opens no other address, so an app
  pointed at another host (`server.url`) needs that host on the list too.
- Before the site was ever loaded, the app shows `www/offline.html`, which ships inside it
  (`server.errorPath`).
- Only addresses under `/app` open inside the app. Everything else, the privacy policy for
  example, opens in the phone's own browser.
- The icon and the launch screen are drawn from `frontend/public/brand/mark-full.svg` and
  `frontend/public/favicon.svg`. If the mark changes, export them again: the icon as 1024 px
  without transparency, the launch mark as 96, 192 and 288 px.
- `ios/App/App/cs.lproj` holds the Czech texts iOS shows by itself. It also makes the web view
  report Czech, which is how the site picks its language.

What gets written is one serving of the meal, the same figure as the meal's nutrition chip. Only
a complete figure is written: a meal whose chip says "At least" is skipped, because Health would
show it as an exact number and understate the day.

## Checking it without a Mac

`gh workflow run ios.yml --ref <branch>` builds the app on a Mac at GitHub, starts it in the
simulator and saves screenshots as `ios-screenshots`: the launch screen, the site in both
languages, dark mode, and the offline screen. It also buys in Xcode's test App Store, where nobody
pays (`simulator/store`), and runs `simulator/timer.html` in the app: the launch screen leaves after
10 seconds although a picture hangs, the app may send notifications, and of three timers only the
one that ends on the locked phone rings. The job `alarms` presses the buttons of
`simulator/alarm/alarm.html` and waits for the alarm, in the app and on the locked phone,
and opens the app from there
(`alarm-screenshots-iOS-26`); on an iPhone with iOS 18, which has no alarms, the app has to open and say
so. The build for the App Store is made too, unsigned, and has to work without the parts of iOS that
older iPhones lack. None of it can check Health, the camera, the silent switch or a purchase that
reaches our server.

## Running it on your iPhone

The shell shows the live site, so the web half has to be deployed first: the pull request that
added this folder has to be merged (merging deploys it). Before that, Cook on the phone writes
nothing and says nothing, which looks exactly like a failed spike.

You need a Mac with:
- Xcode 26 or later, from the App Store, opened once so it finishes installing;
- Node.js 24 or later (the installer from nodejs.org, or `brew install node`);
- a copy of this repository (`git clone https://github.com/fatheus97/mealbot.git`), on main;
- a cable for the iPhone, and your Apple ID.

1. Get the code and the native parts:
   ```sh
   git pull
   cd mobile
   npm ci
   npx cap sync ios
   npx cap open ios
   ```
   `cap sync` must run before Xcode opens the project: it makes the link from
   `ios/App/CapApp-SPM/symlinks` to Capacitor itself.
2. In Xcode, click **App** in the left column, then the **App** target, then **Signing &
   Capabilities**. Under Team, add your Apple ID and pick it ("Personal Team" if you have no paid
   developer account).
   - If Xcode says the team cannot use HealthKit, a free Apple ID is not enough, and the paid
     Apple Developer Program (99 USD a year) is needed. That is your call; stop here and tell me.
   - If it says the bundle ID `com.trymealbot.app` is taken, change it to something like
     `com.yourname.mealbot` in the same screen.
3. Plug the iPhone in and tap Trust on the phone. Pick the phone at the top of the Xcode window
   and press Run. The first time it stops, because the switch it needs only appears now: on the
   iPhone, Settings, Privacy & Security, Developer Mode, on. The phone restarts.
4. Press Run again. iOS blocks an app from a personal team until you trust it: Settings,
   General, VPN & Device Management, your Apple ID, Trust. Then open Mealbot.

If signing fails with "provisioning profile doesn't include the
com.apple.developer.healthkit.access entitlement", delete the two `healthkit.access` lines from
`ios/App/App/App.entitlements` and press Run again.

A personal team also cannot sign `com.apple.developer.usernotifications.time-sensitive`: delete that
key and the `<true/>` below it, only in your copy. With the paid team Xcode turns the capability on
by itself. If the profile still lacks it, tick "Time Sensitive Notifications" at
https://developer.apple.com/account, Identifiers, `com.trymealbot.app`, and press Run again.

## Trying it

1. Log in. In Settings, turn on "Show nutrition" to see the figures. The app writes them to Health
   with the setting off too.
2. Open a confirmed plan and press Cook on a meal whose chip shows a figure without "At least".
3. The first time, iOS asks which data Mealbot may write to Health. Allow all four.
4. Open the Health app: Browse, Nutrition, Energy (Dietary Energy). The meal is there with this
   time, and Protein, Total Fat and Carbohydrates have it too.

If nothing arrives, read the page's console. Once: on the iPhone, Settings, Apps, Safari,
Advanced, Web Inspector, on; on the Mac, Safari, Settings, Advanced, "Show features for web
developers". Then with the phone plugged in: Safari's Develop menu, your iPhone, the Mealbot
page, and look for "Health: meal not saved". The error says why (DENIED means a type was not
allowed; open Health, your profile, Apps, Mealbot to change it).

## A release for the App Store

Needs the paid developer account and the app record (docs/mobile-apps.md, "Set up in App Store
Connect"). On the Mac, on `main`:

1. `git pull`, then in `mobile`: `npm ci`, `npx cap sync ios`, `npx cap open ios`.
2. The **App** target, **Signing & Capabilities**: pick the paid team, not "Personal Team". The first
   time on a Mac also create the certificate: Xcode, Settings, Apple Accounts, Manage Certificates,
   **+**, **Apple Distribution**, see below.
3. Same target, **General**: raise **Build** by one. App Store Connect tells uploads of one version
   apart by that number.
4. At the top pick **Any iOS Device** in place of a phone. Then Product, Archive.
5. The window with the archive opens by itself (Window, Organizer). **Validate App** first: Apple checks
   the build and says what it would turn down, and no build appears in App Store Connect. Then
   **Distribute App**, App Store Connect.
6. Apple sends an e-mail when the build is processed. It is then in TestFlight, for 90 days, and can
   be picked for the version that goes to review (docs/app-store-page.md).
7. To get it on a phone, the first time only: App Store Connect, the app, TestFlight, **+** next to
   Internal Testing. Name the group, leave automatic distribution on, and add the people. Only users
   of our App Store Connect can be in it. They get an e-mail and install the build from Apple's
   TestFlight app. Purchases there are free, see docs/mobile-apps.md, "Before submission".

**Why the certificate has to be on the Mac.** Without one Xcode signs with a certificate that Apple
keeps in its cloud, and the build comes back with "Invalid Signature ... not properly signed". The
account's name has accents, Xcode writes them into the signature in another Unicode form than the
certificate has, and the two do not match (2026-12-25, Xcode 27.3; the same report:
https://developer.apple.com/forums/thread/843700). With the certificate on the Mac the same archive
passed. Another Mac needs its own, or this one moved over with its key. It is valid until
2027-12-25. To see the fault before Apple does, run `codesign --verify --strict -vvv` on the `App.app`
from the exported `.ipa` (the one in the archive is still signed for development): it has to say
"satisfies its Designated Requirement". Without `-vvv` it finds nothing wrong.

From the command line `xcodebuild -exportArchive` with the method `validation` wants the destination
`upload` in the export options. That is still only the check.

Checked against Apple's pages on 2026-12-24: Xcode 26 is enough for an upload. The app needs no
privacy manifest of its own, because neither it nor its plugins call an API that wants a stated
reason, and Capacitor brings its own. A new native plugin has to be checked for both.
https://developer.apple.com/news/upcoming-requirements/ and
https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api

## Known limits

- Nobody can subscribe in it yet. Inside the app the site hides Stripe, because Apple asks for that,
  and the App Store has nothing of ours to sell until the account there is set up
  (docs/mobile-apps.md, "Set up in App Store Connect").
- Unmarking a meal takes its entry out of Health, but only on the phone that wrote it. Unmarked on a
  computer or on a partner's phone, it stays there.
- A free Apple ID's app stops opening after 7 days; press Run in Xcode again.
- The Ultrahuman app reads no nutrition from Health today (checked 2026-12-15), so the ring will
  not see these meals until Ultrahuman adds that.

## Android

`android/` is the same shell around the same address. Nobody has it yet: it comes after the iPhone
app, and docs/mobile-apps.md, "Android", says what it still needs. What it does by itself:

- `SiteLinks.java` sends the front page, the terms and everything else outside `/app` to the
  browser. iOS does that alone, Android would keep the whole host inside the app.
- Back goes back in the page. On the first page it leaves the app without ending it.
- The launch screen stays until the page is there, for 4 seconds at most.
- `SaveFile.java` saves the file of "Download my data", which an Android web view would not do. The
  person picks the place in Android's own window.
- `MealHealth.java` is the Android half of `meal-health`: one serving of a cooked meal goes to Health
  Connect, on Android 14 and later. The link to our privacy policy in Android's question opens
  `PrivacyPolicy.java`, which hands it to the browser; Health Connect asks no app that has none.
- `TimerAlarm.java` makes the alarm of a cooking timer an alarm clock, so the phone shows it as its next
  alarm. Some phones deliver an ordinary app's exact alarm late, see docs/mobile-apps.md.
- `MealbotStore.java` is the Android half of `meal-store`: the subscription through Google Play. The
  emulator run has no Google Play and only shows that it answers.
- Phone backups leave the app out, because they would carry the sign-in cookies.
- The icon is drawn in `res/drawable/ic_launcher_foreground.xml` and the ground colours are in
  `res/values*/colors.xml`. If the mark or `tokens.json` changes, change them too.
- A web view older than `android.minWebViewVersion` in `capacitor.config.json` is too old for the site.
  Capacitor then shows `www/offline.html`, which asks for an update and opens the right page of
  Google Play. The number is in both files, so change them together.

`gh workflow run android.yml --ref <branch>` builds it at GitHub, tries it in an emulator
(`emulator/check.mjs`: links, back, no connection, Czech, dark, a saved file, the keyboard, the
camera, a cooked meal in Health Connect; `emulator/timer.mjs`: a timer on the locked phone) and saves
screenshots as `android-screenshots`. No Android Studio is needed. To put it on a real phone, open `android/` in
Android Studio after `npm ci` and `npx cap sync android`.

### A release for Google Play

`gh workflow run android-release.yml` builds `main` and signs it. The bundle is the artifact
`mealbot-android` of the run, and Play Console takes it as it is. The number of the run is the version
code.

It needs our upload key once. In PowerShell, in a folder outside the repo (`keytool` comes with Android
Studio, in `jbr\bin`; it asks for a password, which goes into the password manager with the file):

```powershell
keytool -genkeypair -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Mealbot"
```

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\upload.jks")) | gh secret set ANDROID_UPLOAD_KEYSTORE --repo fatheus97/mealbot
```

```powershell
gh secret set ANDROID_UPLOAD_PASSWORD --repo fatheus97/mealbot
```
