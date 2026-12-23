// Drives the app in the emulator for .github/workflows/android.yml: the site inside the shell.
import { setTimeout as sleep } from "node:timers/promises";
import { APP, check, finish, inFront, inPage, onScreen, shell, shot, start, stop, tap, until } from "./phone.mjs";

const SITE = "https://trymealbot.com/app";
const address = "location.origin + location.pathname + location.search";
const text = "document.body.innerText";
const network = (state) => shell(`svc wifi ${state}; svc data ${state}`);

shell("settings put global window_animation_scale 0");
console.log(shell("dumpsys webviewupdate | grep -m1 'Current WebView package'"));

// Never opened and no connection: the screen the app carries.
network("disable");
await sleep(3000);
start();
let got = await until(address, (a) => a === "https://localhost/offline.html");
check("no connection, first start: the app's own screen", got === "https://localhost/offline.html", got);
await sleep(3000);
shot("offline-en");
// It comes back by itself.
network("enable");
got = await until(address, (a) => a.startsWith(SITE));
check("the connection is back: the site", got.startsWith(SITE), got);

got = await until("document.querySelectorAll('a').length", (n) => n > 0);
check("the page has drawn", got > 0, got);
got = await inPage("[Capacitor.getPlatform(), 'PluginHeaders' in Capacitor, Capacitor.isPluginAvailable('LocalNotifications')].join()");
check("the page knows it runs in the app", got === "android,true,true", got);
await sleep(2000);
shot("site-en");

// Back: first in the page, then out of the app, which stays alive.
stop();
start();
await until("document.querySelectorAll('a').length", (n) => n > 0);
await inPage("history.pushState({}, '', '?second'), 0");
shell("input keyevent KEYCODE_BACK");
got = await until(address, (a) => a === SITE);
check("back goes back in the page", got === SITE && inFront(), got);
const pid = shell(`pidof ${APP}`);
shell("input keyevent KEYCODE_BACK");
await sleep(2000);
check("back on the first page leaves the app", !inFront(), "still in front");
check("and does not end it", shell(`pidof ${APP} || true`) === pid, "another process or none");
start();

// Links out of /app.
got = await until("document.querySelector('a[href*=privacy]')?.pathname", (p) => Boolean(p));
await inPage("document.querySelector('a[href*=privacy]').click(), 0");
await sleep(5000);
check(`${got} opens in the browser`, !inFront(), "still in the app");
shot("privacy");
start();
got = await until(address, (a) => a === SITE);
check("and the app is where it was", got === SITE, got);
await inPage("location.assign('/'), 0");
await sleep(5000);
check("so does the front page", !inFront(), "still in the app");
start();
await inPage("location.assign('/app?inside'), 0");
got = await until(address, (a) => a === `${SITE}?inside`);
check("an address under /app stays inside", got === `${SITE}?inside` && inFront(), got);

// Opened once, the site starts without a connection too, from its worker (frontend/public/sw.js).
got = await until("navigator.serviceWorker.getRegistration().then((r) => Boolean(r?.active))", (a) => a === true);
check("the site's worker runs", got === true, got);
await sleep(5000);
stop();
network("disable");
await sleep(3000);
start();
got = await until(address, (a) => a.startsWith(SITE));
check("no connection, later start: the site", got.startsWith(SITE), got);
await sleep(3000);
shot("no-connection");
network("enable");
await sleep(5000);

// Czech and dark.
shell(`cmd locale set-app-locales ${APP} --user 0 --locales cs-CZ`);
shell("cmd uimode night yes");
stop();
shell("input keyevent KEYCODE_HOME");
await sleep(3000);
shell(`am start -n ${APP}/.MainActivity`);
await sleep(700);
shot("launch-dark");
got = await until(text, (t) => /přihlásit/i.test(t));
check("a Czech phone gets the site in Czech", /přihlásit/i.test(got), got);
got = await inPage("matchMedia('(prefers-color-scheme: dark)').matches");
check("a dark phone gets it dark", got === true, got);
await sleep(2000);
shot("site-cs-dark");
// Switched while the app is open.
shell("cmd uimode night no");
got = await until("matchMedia('(prefers-color-scheme: dark)').matches", (d) => d === false);
check("and light again without a restart", got === false, got);
await sleep(2000);
shot("site-cs");

// A file the page made, as "Download my data" does. Over a megabyte, which Android's own
// memory of an app in the background would not take.
const saved = "'ř'.repeat(700_000)";
await inPage(`Capacitor.nativePromise('SaveFile', 'save', { name: 'mealbot-check.json', type: 'application/json', text: ${saved} })
  .then(() => { window.saved = 'yes'; }, (e) => { window.saved = String(e.message); }), 0`);
await sleep(5000);
shot("save-file");
tap("SAVE");
got = await until("window.saved", (s) => Boolean(s));
check("the phone saves a file the page made", got === "yes", got);
got = shell("wc -c < /sdcard/Download/mealbot-check.json");
check("and all of it", got === "1400000", got);

// The camera of the receipt scan, asked for as frontend/src/components/ReceiptScanner.tsx does.
const answer = () => until("window.answer", (a) => Boolean(a));
const camera = async () => {
  await inPage(`window.answer = undefined; navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then((s) => {
    window.answer = s.getVideoTracks()[0].readyState; s.getTracks().forEach((t) => t.stop());
  }, (e) => { window.answer = e.name; }), 0`);
  await sleep(4000);
};
await camera();
shot("camera-question");
tap("Don’t allow");
got = await answer();
check("no camera, and the page hears it", got === "NotAllowedError", got);
await camera();
tap("While using the app");
got = await answer();
check("the page gets the camera", got === "live", got);

// PROBE
shell("settings put secure show_ime_with_hard_keyboard 1");
console.log("share", await inPage("typeof navigator.share + ' ' + typeof navigator.wakeLock + ' ' + ('Notification' in window)"));
await inPage("window.answer = undefined; navigator.clipboard.writeText('Mléko 1 l').then(() => { window.answer = 'copied'; }, (e) => { window.answer = e.name + ' ' + e.message; }), 0");
console.log("copy", await answer());
const box = "[innerHeight, Math.round(visualViewport.height), Math.round(visualViewport.offsetTop), scrollY, Math.round(document.activeElement.getBoundingClientRect().top), Math.round(document.activeElement.getBoundingClientRect().bottom), getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-bottom')].join()";
console.log("before", await inPage(box));
const spot = JSON.parse(await inPage("(() => { const f = [...document.querySelectorAll('input, select, textarea')].at(-1); f.scrollIntoView({ block: 'end' }); const r = f.getBoundingClientRect(); return JSON.stringify([f.tagName, f.type, (r.left + r.width / 2) * devicePixelRatio, (r.top + r.height / 2) * devicePixelRatio, screen.height * devicePixelRatio, innerHeight * devicePixelRatio, document.querySelectorAll('input').length]); })()"));
console.log("last field", spot.join());
await inPage("(() => { const s = document.createElement('div'); s.style.height = '900px'; const i = document.createElement('input'); i.id = 'low'; i.style.cssText = 'position:fixed;bottom:0;left:0;width:100%;height:48px;background:#fff'; document.body.append(i); return 0; })()");
const at = JSON.parse(await inPage("(() => { const r = document.getElementById('low').getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height / 2, devicePixelRatio, innerHeight]); })()"));
const size = shell("wm size").match(/(\d+)x(\d+)/).slice(1).map(Number);
const top = size[1] - at[3] * at[2];
shell(`input tap ${Math.round(at[0] * at[2])} ${Math.round(at[1] * at[2] + top / 2)}`);
await sleep(4000);
console.log("typing", await inPage(box), size.join(), top, shell("dumpsys input_method | grep -m1 mInputShown || true"));
shot("keyboard");
shell("input keyevent KEYCODE_BACK");
await sleep(2000);
await inPage("document.getElementById('low').remove(), 0");
// END PROBE

// A cooked meal goes to Health Connect, once the phone has asked.
const health = async (method, meal) => {
  await inPage(`window.answer = undefined; Capacitor.nativePromise('MealHealth', '${method}', ${JSON.stringify(meal)})
    .then(() => { window.answer = 'done'; }, (e) => { window.answer = e.message; }), 0`);
  await sleep(5000);
};
const cooked = (kcal) => ({ id: "7", name: "Rajská polévka", kcal, protein: 12.5, fat: 9, carbohydrate: 41 });
const stored = () => shell(`su 0 sh -c 'sqlite3 $(find /data -name healthconnect.db | head -1) "select meal_name, energy, protein, total_fat, total_carbohydrate from nutrition_record_table"'`);
await health("saveMeal", cooked(480));
tap("Get started"); // Health Connect introduces itself once per phone
await sleep(3000);
tap("Don't allow");
got = await answer();
check("a no is a no, and the page hears it", got.includes("may not write"), got);
await health("saveMeal", cooked(480));
shot("health-question");
tap("Allow all");
await sleep(1000);
tap("Allow");
got = await answer();
check("a cooked meal goes to Health Connect", got === "done", got);
got = stored();
check("with its numbers", got === "Rajská polévka|480000.0|12.5|9.0|41.0", got);
await health("saveMeal", cooked(600));
got = `${await answer()} ${stored()}`;
check("cooked again, it replaces the first", got === "done Rajská polévka|600000.0|12.5|9.0|41.0", got);
shell("am start -a android.health.connect.action.HEALTH_HOME_SETTINGS");
await sleep(3000);
tap("Data and access");
await sleep(3000);
tap("Nutrition");
await sleep(3000);
got = onScreen().match(/ text="[^"]+"/g)?.join();
check("and the phone shows it", /600/.test(got), got);
shot("health-meal");
start();
await health("removeMeal", { id: "7" });
got = `${await answer()} ${stored()}`;
check("no longer cooked, it is gone", got === "done ", got);

// The icon, in the list of all apps.
shell("input keyevent KEYCODE_HOME");
await sleep(3000);
shell("input swipe 540 1900 540 400 200");
await sleep(3000);
shot("all-apps");
finish();
