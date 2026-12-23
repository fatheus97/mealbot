// Drives the app in the emulator for .github/workflows/android.yml: talks to its page over
// the web view's debugging port and to the phone over adb. Node 24, no packages.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const APP = "com.trymealbot.app";
const SITE = "https://trymealbot.com/app";
const adb = (...args) => execFileSync("adb", args, { maxBuffer: 1 << 28 });
const shell = (command) => adb("shell", command).toString().trim();

let failed = 0;
function check(what, ok, got) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `, got ${JSON.stringify(got)}`}`);
  if (!ok) failed++;
}

mkdirSync("shots", { recursive: true });
const shot = (name) => writeFileSync(`shots/${name}.png`, adb("exec-out", "screencap", "-p"));

/** Runs an expression in the app's page, as if after a tap. */
async function inPage(expression) {
  const pid = shell(`pidof ${APP}`);
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
  const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
  const page = targets.find((t) => t.type === "page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const answer = new Promise((resolve) => { socket.onmessage = (m) => resolve(JSON.parse(m.data)); });
  socket.send(JSON.stringify({
    id: 1, method: "Runtime.evaluate",
    params: { expression, returnByValue: true, awaitPromise: true, userGesture: true },
  }));
  const { result } = await answer;
  socket.close();
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

/** Asks until the answer is right, at most 30 seconds. Returns the last answer. */
async function until(expression, right) {
  let got;
  for (let i = 0; i < 30; i++) {
    try { got = await inPage(expression); } catch (e) { got = String(e); }
    if (right(got)) return got;
    await sleep(1000);
  }
  return got;
}
const address = "location.origin + location.pathname + location.search";
const text = "document.body.innerText";
const inFront = () => shell("dumpsys activity activities | grep -m1 ResumedActivity").includes(APP);
const stop = () => shell(`am force-stop ${APP}`);
const start = () => shell(`am start -W -n ${APP}/.MainActivity`);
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

// The icon, in the list of all apps.
shell("input keyevent KEYCODE_HOME");
await sleep(3000);
shell("input swipe 540 1900 540 400 200");
await sleep(3000);
shot("all-apps");
console.log(failed ? `${failed} failed` : "All ok");
process.exit(failed ? 1 : 0);
