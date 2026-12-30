// A cooking timer on a locked phone, for .github/workflows/android.yml. The app has timer.html in
// place of the site.
import { setTimeout as sleep } from "node:timers/promises";
import { APP, api, check, finish, inPage, shell, shot, start, stop, until } from "./phone.mjs";

const lock = () => shell("input keyevent KEYCODE_SLEEP");
const unlock = () => shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard");
const alarms = () => shell(`dumpsys alarm | grep -A3 'Alarm{.*${APP}' || true`);
// The end of the timer that the phone holds as an alarm clock, which no phone moves.
const clock = () => shell(`dumpsys alarm | grep -A14 'Alarm{.*${APP}' | grep triggerTime || true`);
const shown = () => shell(`dumpsys notification --noredact | grep 'NotificationRecord(.*${APP}' || true`);
const exact = "Capacitor.nativePromise('LocalNotifications', 'checkExactNotificationSetting', {}).then((r) => r.exact_alarm)";

async function run(kind) {
  stop();
  start();
  let got = await until("document.readyState", (s) => s === "complete");
  check(`${kind}: the page is there`, got === "complete", got);
  got = await inPage(exact);
  check(`${kind}: the phone says so`, got === (kind === "exact" ? "granted" : "denied"), got);
  check(`${kind}: nothing waits while the page is in front`, alarms() === "", alarms());
  lock();
  await sleep(4000);
  got = await inPage("[document.hidden, window.handedOver, window.failure].join()");
  check(`${kind}: the page handed the timer over when the phone locked`, got === "true,true,", got);
  got = alarms();
  // "window=0" is an alarm to the second.
  check(`${kind}: the phone has the alarm`, got.includes(APP) && got.includes("window=0") === (kind === "exact"), got);
  check(`${kind}: as an alarm clock only when it may`, (clock() !== "") === (kind === "exact"), clock());
}

if (api >= 33) shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
shell("locksettings set-disabled false || true");

let got;
// As after an install: Android 14 and later gives exact alarms to nobody by itself.
if (api >= 34) {
  await run("late");
  check("late: Android's settings did not open by themselves", !shell("dumpsys activity activities | grep -m1 ResumedActivity || true").includes("settings"), "settings");
  unlock();
  got = await until("window.cleared", (c) => c === true);
  check("late: seen again, the page took the timer back", got === true && alarms() === "", alarms());
  shell(`appops set ${APP} SCHEDULE_EXACT_ALARM allow`);
}
await run("exact");
// A phone that lies still on the counter falls into deep sleep (Doze) after a while, and Android
// then holds back every alarm, exact ones too. Not with an alarm clock ahead: it does not fall
// asleep so deep before one, even when told to.
const endsAt = await inPage("endsAt");
shell("dumpsys battery unplug; dumpsys deviceidle enable all");
shell("dumpsys deviceidle force-idle || true");
got = shell("dumpsys deviceidle get deep");
check("no deep sleep with an alarm clock ahead", got !== "IDLE", got);
for (let i = 0; i < 60 && !shown(); i++) await sleep(1000);
got = shown();
const late = Math.round((Date.now() - endsAt) / 1000);
check("the locked phone shows the timer", got.includes("channel=timers"), got);
check("on time", late >= -1 && late <= 4, `${late} seconds late`);
shell("dumpsys deviceidle unforce; dumpsys battery reset");
got = shell("dumpsys notification --noredact | grep -m1 \"mId='timers'\" || true");
check("with our sound", got.includes(`android.resource://${APP}/raw/timer`), got);
shell("input keyevent KEYCODE_WAKEUP");
await sleep(2000);
shot("timer-locked-phone");
unlock();
got = await until("window.cleared", (c) => c === true);
await sleep(1000);
check("seen in the app, it leaves the phone's list", got === true && shown() === "", shown());
finish();
